/**
 * The swipe to the right that leaves a pushed screen (PushStack.tsx), as on
 * iOS: the screen follows the finger, and letting go either leaves it or
 * brings it back.
 *
 * It listens to the touches themselves, not through framer-motion's `drag`,
 * whose pointer events and activation machinery put the screen a few frames
 * behind the finger on iOS.
 */
export const COMMIT_FRACTION = 1 / 3
export const COMMIT_VELOCITY = 500 // px/s
export const DIRECTION_THRESHOLD = 8 // px before direction commits

export interface SwipeBack {
  /** The finger has taken the screen and is `dx` px right of where it landed. */
  follow(dx: number): void
  /** The finger is up. The screen leaves once it is past COMMIT_FRACTION of
   *  the width or flicked faster than COMMIT_VELOCITY. */
  letGo(leaves: boolean): void
}

/** Binds the swipe to `el`. Returns the unbinding. */
export function bindSwipeBack(el: HTMLElement, on: SwipeBack): () => void {
  let start: { x: number; y: number } | null = null
  let taken = false
  let offset = 0
  let lastX = 0
  let lastAt = 0
  let velocity = 0

  const onStart = (e: TouchEvent) => {
    const t = e.touches[0]
    if (!t) return
    start = { x: t.clientX, y: t.clientY }
    taken = false
    velocity = 0
    lastX = t.clientX
    lastAt = e.timeStamp
  }

  const onMove = (e: TouchEvent) => {
    const t = e.touches[0]
    if (!start || !t) return
    const dx = t.clientX - start.x
    const dy = t.clientY - start.y
    if (!taken) {
      if (Math.abs(dx) < DIRECTION_THRESHOLD && Math.abs(dy) < DIRECTION_THRESHOLD) return
      // Up or down is a scroll, which stays the browser's.
      if (Math.abs(dx) <= Math.abs(dy)) {
        start = null
        return
      }
      taken = true
    }
    // Claimed, so the browser neither scrolls sideways nor clicks on the lift.
    e.preventDefault()
    offset = Math.max(0, dx)
    on.follow(offset)
    if (e.timeStamp > lastAt) velocity = ((t.clientX - lastX) / (e.timeStamp - lastAt)) * 1000
    lastX = t.clientX
    lastAt = e.timeStamp
  }

  const onEnd = () => {
    if (start && taken) on.letGo(offset > (window.innerWidth || 390) * COMMIT_FRACTION || velocity > COMMIT_VELOCITY)
    start = null
  }

  el.addEventListener('touchstart', onStart, { passive: true })
  el.addEventListener('touchmove', onMove, { passive: false })
  el.addEventListener('touchend', onEnd, { passive: true })
  el.addEventListener('touchcancel', onEnd, { passive: true })
  return () => {
    el.removeEventListener('touchstart', onStart)
    el.removeEventListener('touchmove', onMove)
    el.removeEventListener('touchend', onEnd)
    el.removeEventListener('touchcancel', onEnd)
  }
}
