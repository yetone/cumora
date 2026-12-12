/**
 * Touch rules that the chat list's swipes share, without React or the app's
 * stores, so tests drive them with plain objects. The recent rooms panel
 * (chat/recent.ts) uses them today.
 */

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
