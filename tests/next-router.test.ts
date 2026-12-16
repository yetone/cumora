/**
 * The app shell keeps `useApp` as a projection of the URL. Classic screens
 * still navigate by writing `useApp`, and App.tsx marks a room read from
 * `view` + `selectedConversationId` + `mobileStack`, so a write that never
 * reaches the URL, or a projection that says the chat is on top while the
 * phone shows the list, marks messages read that nobody saw.
 *
 * The panel beside a room keeps its whole stack in the URL and walks back
 * through the history entries it pushed, so Back after closing it goes where
 * it went before the panel opened.
 *
 * Documents and boards have their own sections on a desktop and live in the
 * Library on a phone, so a link made on either layout must open the same
 * document, board and card on the other.
 */
import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'

const calls: string[] = []
const loc = { pathname: '/', search: '' }
let entries: Array<{ url: string; state: unknown }> = [{ url: '/', state: null }]
let index = 0
const listeners: Record<string, Array<() => void>> = {}
const setUrl = (url: string) => {
  const [p, q] = url.split('?')
  loc.pathname = p
  loc.search = q ? `?${q}` : ''
}
const move = (n: number) => {
  index = Math.max(0, Math.min(entries.length - 1, index + n))
  setUrl(entries[index].url)
  for (const cb of listeners.popstate ?? []) cb()
}
/** A history whose entries are `list` (url and state), standing on the last. */
const reset = (...list: Array<[string, unknown]>) => {
  entries = list.map(([url, state]) => ({ url, state }))
  index = entries.length - 1
  setUrl(entries[index].url)
  calls.length = 0
}
const g = globalThis as Record<string, unknown>
g.window = {
  addEventListener(type: string, cb: () => void) { (listeners[type] ??= []).push(cb) },
  removeEventListener(type: string, cb: () => void) { listeners[type] = (listeners[type] ?? []).filter((x) => x !== cb) },
  dispatchEvent() { return true },
}
g.document = { addEventListener() {}, visibilityState: 'visible' }
g.location = loc
g.history = {
  get state() { return entries[index].state },
  pushState(s: unknown, _t: string, url: string) {
    calls.push(`push ${url}`)
    entries = [...entries.slice(0, index + 1), { url, state: s }]
    index += 1
    setUrl(url)
  },
  replaceState(s: unknown, _t: string, url: string) {
    calls.push(`replace ${url}`)
    entries[index] = { url, state: s }
    setUrl(url)
  },
  back() { calls.push('back'); move(-1) },
  go(n: number) { calls.push(`go ${n}`); move(n) },
}
g.Event = class { constructor(public type: string) {} }

const {
  href, parseRoute, withRoute, navigate, projectRoute, bindLegacyWrites, getRoute,
  openPeek, popPeek, closePanel, markPanelClick, handleHardwareBack, fullHref, layoutHref,
  CONVENE_ROOM, SHIP_NEW,
} = await import('../src/next/router')
const { observabilityParams, observabilityQuery } = await import('../src/next/sections/observability/params')
const { useApp } = await import('../src/stores/app')

const url = () => loc.pathname + loc.search
const kinds = () => getRoute().stack.map((p) => (p.kind === 'board' ? `board:${p.id}:${p.cardId}` : `${p.kind}:${p.id}`))
/** A click anywhere: the window's capture listener clears the panel's mark. */
const click = () => { for (const cb of listeners.click ?? []) cb() }
/** A click inside the panel. */
async function inPanel(open: () => void): Promise<void> {
  click()
  markPanelClick()
  open()
}
/** A click outside the panel. */
function outside(open: () => void): void {
  click()
  open()
}
/** thread m1, then profile a1 and board b1 from inside the panel, each a push. */
async function threeLevels(): Promise<void> {
  reset(['/c/r1', { nxDepth: 0 }])
  outside(() => openPeek({ kind: 'thread', id: 'm1' }))
  await inPanel(() => openPeek({ kind: 'agent', id: 'a1' }))
  await inPanel(() => openPeek({ kind: 'board', id: 'b1', cardId: null }))
  calls.length = 0
}

describe('routes', () => {
  it('round-trips a room, its panel stack and a section with params', () => {
    assert.equal(href({ section: 'chats' }), '/')
    assert.equal(
      href({ section: 'chats', id: 'a b', stack: [{ kind: 'thread', id: 'm1' }, { kind: 'board', id: 'b1', cardId: 'c1' }] }),
      '/c/a%20b?peek=thread%3Am1&peek=board%3Ab1%3Ac1',
    )
    assert.equal(href({ section: 'library', params: { tab: 'boards' } }), '/library?tab=boards')
    const r = parseRoute('/c/a%20b', '?peek=thread%3Am1&peek=board:b1:c1')
    assert.deepEqual([r.section, r.id, r.stack], ['chats', 'a b', [{ kind: 'thread', id: 'm1' }, { kind: 'board', id: 'b1', cardId: 'c1' }]])
  })

  it('keeps threads to a room and skips what it cannot read', () => {
    assert.deepEqual(parseRoute('/library', '?peek=thread:m1&peek=doc:d1&peek=nope:x&peek=agent').stack, [{ kind: 'doc', id: 'd1' }])
  })

  it('keeps the newest eight levels of a deeper link', () => {
    const q = Array.from({ length: 10 }, (_, i) => `peek=doc:d${i}`).join('&')
    const stack = parseRoute('/c/r1', `?${q}`).stack
    assert.equal(stack.length, 8)
    assert.deepEqual(stack[0], { kind: 'doc', id: 'd2' })
  })

  it('drops the stack with the room it belongs to', () => {
    const r = parseRoute('/c/r1', '?peek=agent:a1&tab=x')
    assert.equal(withRoute(r, { id: 'r2' }), '/c/r2?tab=x')
    assert.equal(withRoute(r, { params: { tab: 'y' } }), '/c/r1?peek=agent%3Aa1&tab=y')
  })
})

describe('documents and boards', () => {
  const at = (url: string) => {
    const [p, q] = url.split('?')
    return parseRoute(p, q ? `?${q}` : '')
  }
  const desktop = (url: string) => layoutHref(at(url), false)
  const phone = (url: string) => layoutHref(at(url), true)

  it('opens a document, a board card or an event whole from the panel', () => {
    assert.equal(fullHref({ kind: 'doc', id: 'doc_a' }), '/docs/doc_a')
    assert.equal(fullHref({ kind: 'board', id: 'b1', cardId: 'card-x' }), '/boards/b1?card=card-x')
    assert.equal(fullHref({ kind: 'board', id: 'b1', cardId: null }), '/boards/b1')
    assert.equal(fullHref({ kind: 'event', id: 'ce-1' }), '/calendar?event=ce-1')
    assert.equal(fullHref({ kind: 'agent', id: 'a1' }), null)
  })

  it('keeps each layout on its own URLs, so a link opens the same thing on both', () => {
    assert.equal(desktop('/docs/doc_a'), null)
    assert.equal(desktop('/boards/b1?card=card-x'), null)
    assert.equal(desktop('/library?tab=boards'), '/boards')
    assert.equal(desktop('/library?tab=documents'), '/docs')
    assert.equal(desktop('/library'), '/docs')
    assert.equal(desktop('/library?tab=documents&peek=doc:doc_a'), '/docs/doc_a')
    assert.equal(desktop('/library?tab=boards&peek=board:b1:card-x'), '/boards/b1?card=card-x')
    assert.equal(phone('/library?tab=boards&peek=board:b1:card-x'), '/boards/b1?card=card-x')
    assert.equal(phone('/docs'), '/library?tab=documents')
    assert.equal(phone('/boards'), '/library?tab=boards')
    assert.equal(phone('/docs/doc_a'), '/library?peek=doc%3Adoc_a&tab=documents')
    assert.equal(phone('/boards/b1?card=card-x'), null)
    for (const narrow of [false, true]) assert.equal(layoutHref(at('/library?tab=calendar'), narrow), '/calendar')
    assert.equal(phone('/c/r1?peek=doc:doc_a'), null)
  })

  it('lands where the phone redirect leaves it after one round trip', () => {
    const there = phone('/docs/doc_a')!
    assert.equal(desktop(there), '/docs/doc_a')
  })
})

describe('whispers, live sessions, Ship and observability', () => {
  const at = (url: string) => {
    const [p, q] = url.split('?')
    return parseRoute(p, q ? `?${q}` : '')
  }

  it('names the open whisper, the live session’s room and the open feature', () => {
    const w = at(href({ section: 'whispers', id: 'w 1' }))
    assert.deepEqual([w.section, w.id], ['whispers', 'w 1'])
    const c = at(href({ section: 'convene', params: { [CONVENE_ROOM]: 'r1' } }))
    assert.deepEqual([c.section, c.search.get(CONVENE_ROOM)], ['convene', 'r1'])
    const s = at(href({ section: 'shipping', id: 'f1' }))
    assert.deepEqual([s.section, s.id], ['shipping', 'f1'])
  })

  it('keeps the new-feature form out of the feature it creates', () => {
    const form = at(withRoute(at('/shipping/f1'), { params: { [SHIP_NEW]: '1' } }))
    assert.equal(form.search.get(SHIP_NEW), '1')
    assert.equal(form.id, 'f1')
    assert.equal(withRoute(form, { id: 'f2', params: { [SHIP_NEW]: null } }), '/shipping/f2')
  })

  it('reads observability’s query, and an unknown value as its default', () => {
    assert.deepEqual(observabilityParams(new URLSearchParams('')), {
      tab: 'traces', agent: null, status: 'all', hours: 24, run: null, workspaceAgent: null, file: null, autoRefresh: true,
    })
    const odd = observabilityParams(new URLSearchParams('tab=nope&status=weird&hours=5'))
    assert.deepEqual([odd.tab, odd.status, odd.hours], ['traces', 'all', 24])
  })

  it('writes observability’s state into the URL and reads it back, defaults left out', () => {
    const to = href({ section: 'observability', params: observabilityQuery({ tab: 'workspace', status: 'failed', hours: 72, workspaceAgent: 'a1', file: 'notes/a.md', autoRefresh: false }) })
    assert.equal(to, '/observability?tab=workspace&status=failed&hours=72&workspaceAgent=a1&file=notes%2Fa.md&auto=0')
    const back = observabilityParams(at(to).search)
    assert.deepEqual([back.tab, back.status, back.hours, back.workspaceAgent, back.file, back.autoRefresh], ['workspace', 'failed', 72, 'a1', 'notes/a.md', false])
    const cleared = withRoute(at('/observability?tab=wakes&hours=72&run=r1&auto=0'), { params: observabilityQuery({ tab: 'traces', hours: 24, autoRefresh: true }) })
    assert.equal(cleared, '/observability?run=r1')
  })

  it('steps a phone back from an open whisper or feature to its list', () => {
    const back = () => {
      const e = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true } } as unknown as Event
      handleHardwareBack(e, getRoute(), true)
      return e.defaultPrevented
    }
    for (const section of ['whispers', 'shipping'] as const) {
      reset([href({ section }), { nxDepth: 0 }])
      navigate(href({ section, id: 'x1' }))
      assert.equal(back(), true)
      assert.equal(url(), href({ section }))
    }
  })
})

describe('panel stack', () => {
  it('stacks what the panel opens, and steps and closes back through its own entries', async () => {
    await threeLevels()
    assert.deepEqual(kinds(), ['thread:m1', 'agent:a1', 'board:b1:null'])
    popPeek()
    assert.deepEqual(kinds(), ['thread:m1', 'agent:a1'])
    closePanel()
    assert.deepEqual(calls, ['go -1', 'go -2'])
    assert.equal(url(), '/c/r1')
  })

  it('brings the panel back to an item it already holds', async () => {
    await threeLevels()
    outside(() => openPeek({ kind: 'thread', id: 'm1' }))
    assert.deepEqual(calls, ['go -2'])
    assert.deepEqual(kinds(), ['thread:m1'])
  })

  it('replaces the board on top when another of its cards opens', async () => {
    reset(['/c/r1', { nxDepth: 0 }])
    outside(() => openPeek({ kind: 'thread', id: 'm1' }))
    await inPanel(() => openPeek({ kind: 'board', id: 'b1', cardId: 'c1' }))
    await inPanel(() => openPeek({ kind: 'board', id: 'b1', cardId: 'c2' }))
    assert.deepEqual(kinds(), ['thread:m1', 'board:b1:c2'])
    assert.equal(calls.at(-1), 'replace /c/r1?peek=thread%3Am1&peek=board%3Ab1%3Ac2')
  })

  it('keeps a stack opened from the room behind the next one, and still closes to the room', async () => {
    await threeLevels()
    outside(() => openPeek({ kind: 'doc', id: 'd1' }))
    assert.deepEqual(kinds(), ['doc:d1'])
    history.back()
    assert.deepEqual(kinds(), ['thread:m1', 'agent:a1', 'board:b1:null'])
    move(1)
    closePanel()
    assert.equal(calls.at(-1), 'go -4')
    assert.equal(url(), '/c/r1')
  })

  it('closes to the room after a reload in the middle of the stack', async () => {
    reset(
      ['/c/r1', { nxDepth: 0 }],
      ['/c/r1?peek=thread:m1', { nxDepth: 1, nxFrom: 0 }],
      ['/c/r1?peek=thread:m1&peek=agent:a1', { nxDepth: 2, nxFrom: 0 }],
    )
    await inPanel(() => openPeek({ kind: 'doc', id: 'd1' }))
    closePanel()
    assert.equal(calls.at(-1), 'go -3')
    assert.equal(url(), '/c/r1')
  })

  it('closes to the room after Settings opened over the panel and closed again', () => {
    reset(['/c/r1', { nxDepth: 0 }])
    outside(() => openPeek({ kind: 'thread', id: 'm1' }))
    navigate(withRoute(getRoute(), { params: { me: 'profile' } }))
    assert.deepEqual(kinds(), ['thread:m1'])
    move(-1)
    closePanel()
    assert.equal(calls.at(-1), 'go -1')
    assert.equal(url(), '/c/r1')
  })

  it('shortens a stack that a link opened whole in place', () => {
    reset(['/c/r1?peek=thread:m1&peek=agent:a1', null])
    popPeek()
    closePanel()
    assert.deepEqual(calls, ['replace /c/r1?peek=thread%3Am1', 'replace /c/r1'])
  })

  it('pops one level on Android Back', async () => {
    await threeLevels()
    const e = { defaultPrevented: false, preventDefault() { this.defaultPrevented = true } } as unknown as Event
    handleHardwareBack(e, getRoute(), true)
    assert.equal(e.defaultPrevented, true)
    assert.deepEqual(kinds(), ['thread:m1', 'agent:a1'])
  })
})

describe('phone projection', () => {
  beforeEach(() => reset(['/', null]))

  it('puts the chat on top only while the URL names a room and no sheet covers it', () => {
    projectRoute(parseRoute('/', ''), true)
    assert.equal(useApp.getState().mobileStack, 'list')
    projectRoute(parseRoute('/c/r1', ''), true)
    assert.equal(useApp.getState().mobileStack, 'chat')
    assert.equal(useApp.getState().selectedConversationId, 'r1')
    projectRoute(parseRoute('/c/r1', '?room=1'), true)
    assert.equal(useApp.getState().mobileStack, 'sheet')
    projectRoute(parseRoute('/c/r1', '?settings=1'), true)
    assert.equal(useApp.getState().mobileStack, 'sheet')
    projectRoute(parseRoute('/c/r1', '?peek=thread:m1'), true)
    assert.equal(useApp.getState().mobileStack, 'sheet')
  })

  it('turns the classic stack moves into navigations', () => {
    reset(['/c/r1', null])
    projectRoute(getRoute(), true)
    const off = bindLegacyWrites()
    useApp.getState().pushMobileStack('list')
    assert.deepEqual(calls, ['replace /'])
    off()
  })

  it('keeps the room selected on the way back to the list, and a tap on it reopens it', () => {
    reset(['/c/r1', null])
    projectRoute(getRoute(), true)
    setUrl('/')
    projectRoute(getRoute(), true)
    assert.equal(useApp.getState().selectedConversationId, 'r1')
    assert.equal(useApp.getState().mobileStack, 'list')
    const off = bindLegacyWrites()
    useApp.getState().selectConversation('r1')
    assert.deepEqual(calls, ['push /c/r1'])
    off()
  })

  it('stacks what a panel click opens even when the opener writes after an await', async () => {
    reset(['/c/r1', { nxDepth: 0 }], ['/c/r1?peek=thread:m1', { nxDepth: 1, nxFrom: 0 }])
    await inPanel(() => {})
    await new Promise((r) => setTimeout(r, 20))
    openPeek({ kind: 'board', id: 'b1', cardId: 'c1' })
    assert.deepEqual(kinds(), ['thread:m1', 'board:b1:c1'])
  })

  it('opens what a classic card opens as a new stack, or on top of the stack from inside the panel', async () => {
    reset(['/c/r1', { nxDepth: 0 }], ['/c/r1?peek=thread:m1', { nxDepth: 1, nxFrom: 0 }])
    projectRoute(getRoute(), false)
    const off = bindLegacyWrites()
    await inPanel(() => useApp.getState().openDocumentPeek('d1'))
    assert.deepEqual(kinds(), ['thread:m1', 'doc:d1'])
    projectRoute(getRoute(), false)
    outside(() => useApp.getState().openBoardPeek('b1', 'c1'))
    assert.deepEqual(kinds(), ['board:b1:c1'])
    off()
  })

  it('keeps the desktop chat on top, so a room opened by its URL is marked read', () => {
    useApp.setState({ mobileStack: 'list' })
    projectRoute(parseRoute('/c/r1', ''), false)
    assert.equal(useApp.getState().mobileStack, 'chat')
    assert.equal(useApp.getState().selectedConversationId, 'r1')
  })

  it('replaces the empty chat list when a room gets picked for it', () => {
    reset(['/', null])
    projectRoute(getRoute(), false)
    const off = bindLegacyWrites()
    useApp.getState().setSelectedIfNone('r2')
    assert.deepEqual(calls, ['replace /c/r2'])
    off()
  })
})
