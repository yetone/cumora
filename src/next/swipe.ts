/**
 * Touch rules for the chat's swipes, without React or the app's stores, so
 * tests drive them with plain objects: the recent rooms panel
 * (chat/recent.ts) and swipe-left-to-reply on a message
 * (chat/MessageList.tsx), which `useSwipe` in hooks.ts binds.
 */
import { DIRECTION_THRESHOLD } from '@/mobile/useSwipeBack'

/** Whether a touch began inside something that scrolls sideways by itself,
 *  such as a wide code block, which keeps its own swipe. Reads layout once,
 *  when a swipe would start, never in a frame. */
function scrollsSideways(from: EventTarget | null, row: Element): boolean {
  for (let n = from instanceof Element ? from : null; n && n !== row; n = n.parentElement) {
    if (n.scrollWidth > n.clientWidth && /auto|scroll/.test(getComputedStyle(n).overflowX)) return true
  }
  return false
}

/** Whether a sideways move may become a swipe of `within`, the element that
 *  listens: a move the browser can no longer cancel belongs to a scroll that
 *  already began, a finger that rested `holdMs` before it moved is holding,
 *  not swiping, and a touch that began inside something that scrolls
 *  sideways keeps its own swipe. A touch event keeps the target its touch
 *  began on. */
export function mayTake(e: TouchEvent, startedAt: number, holdMs: number, within: Element): boolean {
  return e.cancelable && e.timeStamp - startedAt < holdMs && !scrollsSideways(e.target, within)
}

/** Letting go of a row swiped this far left acts on it. */
const SWIPE_AT = 64
/** How far a finger moves before its direction counts: the pushed screen's
 *  own threshold (useSwipeBack). With a larger one, the screen would take a
 *  leftward swipe first and wobble when it ends. */
const SWIPE_SLOP = DIRECTION_THRESHOLD

/** What a bound row tells its owner, at the moment it happens. */
export interface SwipeEvents {
  /** The finger let go past SWIPE_AT. */
  swipe(): void
  /** The row took the finger, so a hold timer on it stops. */
  take(): void
  /** The swipe reached SWIPE_AT, where letting go acts. */
  threshold(): void
}

/**
 * A finger swipes the row left, and letting go past SWIPE_AT calls `swipe`.
 * The row's children (a message's avatar column and the message) follow it
 * through `translate`, not `transform`, which a message's entrance keyframes
 * own and keep filled, and its `.nx-swipe` arrow grows in behind them. A
 * finger that rests for `holdMs` before it moves is holding, not swiping, and
 * a second finger anywhere on the screen ends the swipe without acting.
 * Returns the unbinding.
 *
 * Native listeners, not React props: a pushed screen's swipe-back
 * (useSwipeBack) listens on an ancestor, and React runs its handlers at the
 * root, after it. A swipe this row takes stops its moves here, so the
 * swipe-back never sees them, and neither does a message's useHold, whose
 * timer `take` stops instead.
 */
export function bindSwipe(row: HTMLElement, on: SwipeEvents, holdMs: number): () => void {
  let start: { id: number; x: number; y: number; at: number } | null = null
  // Set once the row takes the finger at `start`. Its moves stay here until
  // it lifts, even after a second finger ends the swipe, so the swipe-back
  // never picks them up halfway and bounces the screen.
  let taken = false
  let parts: HTMLElement[] = []
  let arrow: HTMLElement | null = null
  let ready = false
  // Without data-swipe the CSS transitions glide everything back. The arrow
  // keeps data-ready while it fades, so its colour does not flip on the way out.
  const release = (act: boolean) => {
    row.removeAttribute('data-swipe')
    for (const p of parts) p.style.translate = ''
    arrow?.style.removeProperty('opacity')
    arrow?.style.removeProperty('transform')
    parts = []
    if (act && ready) on.swipe()
  }
  // A finger that lands outside the row sends its touchstart only where it
  // landed, and once it lifts before this finger moves again, nothing on the
  // row tells of it. So while a finger is on the row, the window tells of
  // every finger that lands, in the capture phase, before anything under it
  // can stop the event, and the second one ends the swipe without acting.
  const onOther = (e: TouchEvent) => {
    if (e.touches.length < 2) return
    if (taken) release(false)
    else start = null
  }
  const onStart = (e: TouchEvent) => {
    // A second finger, which onOther has handled already.
    if (e.touches.length > 1) return
    // The only finger on the screen begins a new touch, whatever came before.
    if (parts.length > 0) release(false)
    taken = false
    const t = e.touches[0]
    start = t ? { id: t.identifier, x: t.clientX, y: t.clientY, at: e.timeStamp } : null
    window.addEventListener('touchstart', onOther, { capture: true, passive: true })
  }
  const onMove = (e: TouchEvent) => {
    const t = e.touches[0]
    if (!start || !t) return
    const dx = t.clientX - start.x
    if (!taken) {
      const dy = t.clientY - start.y
      if (Math.abs(dx) < SWIPE_SLOP && Math.abs(dy) < SWIPE_SLOP) return
      // Right is the swipe back and up or down a scroll.
      if (-dx <= Math.abs(dy) || !mayTake(e, start.at, holdMs, row)) {
        start = null
        return
      }
      taken = true
      arrow = row.querySelector<HTMLElement>(':scope > .nx-swipe')
      parts = [...row.children].filter((c): c is HTMLElement => c !== arrow)
      ready = false
      arrow?.removeAttribute('data-ready')
      row.setAttribute('data-swipe', '')
      on.take()
    }
    e.stopPropagation()
    if (e.cancelable) e.preventDefault()
    if (parts.length === 0) return
    const d = Math.max(0, -dx)
    // Past SWIPE_AT the row follows at a third of the finger's pace.
    const x = d <= SWIPE_AT ? d : SWIPE_AT + (d - SWIPE_AT) / 3
    for (const p of parts) p.style.translate = `${-x}px 0`
    const k = Math.min(1, d / SWIPE_AT)
    if (arrow) {
      arrow.style.opacity = String(k)
      arrow.style.transform = `scale(${0.6 + 0.4 * k})`
    }
    if (d >= SWIPE_AT !== ready) {
      ready = !ready
      arrow?.toggleAttribute('data-ready', ready)
      if (ready) on.threshold()
    }
  }
  const onEnd = (e: TouchEvent) => {
    // A finger that began on the row lifted: the swipe ends with it, or a
    // second finger has ended it already, so no other finger matters now.
    window.removeEventListener('touchstart', onOther, true)
    const s = start
    // Only the finger that began here ends the touch.
    if (!s || ![...e.changedTouches].some((c) => c.identifier === s.id)) return
    start = null
    taken = false
    if (parts.length > 0) release(e.type === 'touchend')
  }
  row.addEventListener('touchstart', onStart, { passive: true })
  row.addEventListener('touchmove', onMove, { passive: false })
  row.addEventListener('touchend', onEnd, { passive: true })
  row.addEventListener('touchcancel', onEnd, { passive: true })
  return () => {
    row.removeEventListener('touchstart', onStart)
    row.removeEventListener('touchmove', onMove)
    row.removeEventListener('touchend', onEnd)
    row.removeEventListener('touchcancel', onEnd)
    window.removeEventListener('touchstart', onOther, true)
    if (parts.length > 0) release(false)
  }
}
