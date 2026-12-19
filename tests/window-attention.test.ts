/**
 * "Is the user actually looking?" — the question that decides both whether a
 * desktop toast fires and whether an arriving message is marked read.
 *
 * It used to be a private helper in NotificationToasts with no tests at all,
 * even though every notification in the product goes through it. The read path
 * asked a different and weaker question — "is this conversation selected?" — so
 * a window sitting behind a browser marked every arriving message read: no
 * badge, and `POST /conversations/:id/read` moved the server cursor to NOW(),
 * which no reload undoes. There is no unread divider in the thread to fall back
 * on, so the user came back to no sign at all that anything had happened.
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'
import { evaluateAttention, type AttentionEnv } from '../src/lib/windowAttention'

function env(over: Partial<AttentionEnv> = {}): AttentionEnv {
  return { visibility: 'visible', electron: false, nativeFocused: true, hasFocus: true, ...over }
}

describe('evaluateAttention', () => {
  it('a hidden window is never attentive, whatever else claims otherwise', () => {
    // Minimized, on another desktop, or a background browser tab. Electron can
    // still report native focus here, and hasFocus() can still say true.
    assert.equal(evaluateAttention(env({ visibility: 'hidden' })), false)
    assert.equal(evaluateAttention(env({ visibility: 'hidden', electron: true, nativeFocused: true })), false)
    assert.equal(evaluateAttention(env({ visibility: 'hidden', hasFocus: true })), false)
  })

  it('a visible Electron window behind another app is not attentive', () => {
    // The everyday case: cumora is on screen, the user is in their browser.
    // visibilityState is 'visible' and nothing is throttled — only native focus
    // knows the user is elsewhere.
    assert.equal(evaluateAttention(env({ electron: true, nativeFocused: false })), false)
  })

  it('in Electron the main process wins over a stale hasFocus', () => {
    // document.hasFocus() can return a stale true on macOS. Believing it would
    // suppress the toast and clear the badge for a window the user cannot see.
    assert.equal(evaluateAttention(env({ electron: true, nativeFocused: false, hasFocus: true })), false)
    assert.equal(evaluateAttention(env({ electron: true, nativeFocused: true, hasFocus: false })), true)
  })

  it('on the web an unfocused window is not attentive', () => {
    assert.equal(evaluateAttention(env({ electron: false, hasFocus: false })), false)
  })

  it('assumes the user is present when there is nothing to ask', () => {
    // No hasFocus() to consult: the alternative is a badge that never clears.
    assert.equal(evaluateAttention(env({ hasFocus: undefined })), true)
    assert.equal(evaluateAttention(env({ visibility: undefined, hasFocus: undefined })), true)
  })

  it('a focused, visible window is attentive on both platforms', () => {
    assert.equal(evaluateAttention(env()), true)
    assert.equal(evaluateAttention(env({ electron: true })), true)
  })
})

describe('subscribeWindowAttention', () => {
  /** Minimal DOM stand-ins: record which events were wired and let us fire them. */
  function stubDom(hasFocus: () => boolean) {
    const handlers = new Map<string, Set<() => void>>()
    const target = {
      addEventListener(type: string, fn: () => void) {
        if (!handlers.has(type)) handlers.set(type, new Set())
        handlers.get(type)!.add(fn)
      },
      removeEventListener(type: string, fn: () => void) { handlers.get(type)?.delete(fn) },
    }
    const g = globalThis as Record<string, unknown>
    const prevDoc = g.document
    const prevWin = g.window
    g.document = { ...target, visibilityState: 'visible', hasFocus }
    g.window = target
    return {
      handlers,
      fire(type: string) { for (const fn of handlers.get(type) ?? []) fn() },
      restore() { g.document = prevDoc; g.window = prevWin },
    }
  }

  it('listens for both edges of focus, not just the return', async () => {
    // Only listening for `focus` would leave a subscriber that never saw
    // attention drop — so it would never see it come back, and a badge earned
    // while the window was away would never clear.
    let focused = true
    const dom = stubDom(() => focused)
    try {
      const mod = await import('../src/lib/windowAttention')
      const seen: boolean[] = []
      const off = mod.subscribeWindowAttention((a) => seen.push(a))

      assert.ok(dom.handlers.has('focus'), 'no focus listener')
      assert.ok(dom.handlers.has('blur'), 'no blur listener — attention can never be observed dropping')
      assert.ok(dom.handlers.has('visibilitychange'), 'no visibilitychange listener')

      focused = false
      dom.fire('blur')
      focused = true
      dom.fire('focus')
      assert.deepEqual(seen, [false, true], 'both edges must reach the subscriber')

      off()
      dom.fire('focus')
      assert.deepEqual(seen, [false, true], 'unsubscribe did not detach the listeners')
    } finally {
      dom.restore()
    }
  })
})

describe('the callers that depend on it', () => {
  // The predicate above is pure: every test so far passes just as well
  // against a build where the read path never calls it. These read the
  // source, because the defect was never in the predicate — it was in who asked.

  it('an arriving message is only read when the user is watching', async () => {
    const source = await readFile(new URL('../src/stores/conversations.ts', import.meta.url), 'utf8')
    const handler = source.slice(source.indexOf("e.type === 'message.new'"))
    const block = handler.slice(0, handler.indexOf("e.type === 'group.pulled'"))

    assert.match(block, /roomInView\(\) === e\.conversationId/,
      'incoming messages are marked read on selection alone again — an off-screen or backgrounded thread will silently clear its own badge')
    assert.match(block, /isWindowAttentive\(\)/,
      'the read decision no longer consults window attention')
    assert.doesNotMatch(block, /read: isActive/,
      'read is being decided by selection rather than by whether the user is watching')
  })

  it('the badge still clears the moment the user starts watching', async () => {
    // The other half. Without it a badge earned off screen would sit there
    // while the user stared straight at the messages.
    const source = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8')
    assert.match(source, /subscribeWindowAttention\(/,
      'App no longer tracks attention, so a badge earned off screen can never clear')
    assert.match(source, /\[inView, inViewExists, attentive\]/,
      'the read effect is keyed on selection again — returning to a thread you were already on, or opening one in Mail, would not clear its badge')
  })

  it('desktop toasts still ask the same question', async () => {
    const source = await readFile(new URL('../src/app/notify/Toasts.tsx', import.meta.url), 'utf8')
    assert.match(source, /isWindowAttentive\(\)/)
    assert.match(source, /setNativeAppFocused/,
      'the Electron focus bridge no longer feeds the shared cache, so attention is stuck at its default')
  })
})
