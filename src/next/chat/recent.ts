/**
 * The recent rooms panel's logic (chat/RecentRooms.tsx), apart from React and
 * the app's stores, so tests/recent-rooms.test.ts drives it with plain values
 * and objects: the order of the rooms the person opened, and the swipe that
 * slides the panel over the chat list.
 */
import { COMMIT_FRACTION, COMMIT_VELOCITY, DIRECTION_THRESHOLD } from '@/mobile/useSwipeBack'
import { mayTake } from '../swipe'

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v))

/** How many rooms the panel remembers. The list stays short, so it renders
 *  as plain DOM like the chat list. */
export const RECENT_MAX = 12

/** The ids after opening `id`: it moves to the front, and the oldest falls
 *  off past RECENT_MAX. */
export function visit(ids: readonly string[], id: string): string[] {
  return [id, ...ids.filter((x) => x !== id)].slice(0, RECENT_MAX)
}

/** The rooms the panel lists: the most recently opened first, without the
 *  room on screen (`current`) and without ids that are no longer among
 *  `rooms` (a room left or deleted, or one the caller does not list). */
export function recentOrder<T extends { id: string }>(ids: readonly string[], rooms: readonly T[], current: string | null): T[] {
  const byId = new Map(rooms.map((c) => [c.id, c]))
  return ids.flatMap((id) => {
    const c = id === current ? undefined : byId.get(id)
    return c ? [c] : []
  })
}

/** `rooms` with the ones opened last first (`recentOrder`), then the rest in
 *  their own order, all without `current`: the ⌘K palette's Recent group, and
 *  the room a wide window opens when the URL names none (the first). */
export function recentFirst<T extends { id: string }>(ids: readonly string[], rooms: readonly T[], current: string | null): T[] {
  const recent = recentOrder(ids, rooms, current)
  const taken = new Set<T>(recent)
  return [...recent, ...rooms.filter((c) => c.id !== current && !taken.has(c))]
}

/** A swipe that starts this close to the window's left or right edge is left
 *  to Android's back gesture, which starts at either edge. */
const EDGE = 32
/** A finger that rests this long (ms) before it lifts lets go without a flick. */
const REST_MS = 100

/** Whether the panel ends open when the finger lets go, by the pushed
 *  screen's own rule (useSwipeBack): a closed panel opens once it is past
 *  COMMIT_FRACTION of its width or flicked left faster than COMMIT_VELOCITY,
 *  and an open one closes the same way to the right. `progress` runs from 0
 *  (closed) to 1, and `velocity` is px/s, right positive. */
export function settlesOpen(wasOpen: boolean, progress: number, velocity: number): boolean {
  if (wasOpen) return !(1 - progress > COMMIT_FRACTION || velocity > COMMIT_VELOCITY)
  return progress > COMMIT_FRACTION || -velocity > COMMIT_VELOCITY
}

/** What the bound chat list asks of the panel and tells it. */
export interface RecentSwipe {
  /** Whether the panel is open, or springing open, as a finger lands. */
  isOpen(): boolean
  /** How far open the panel is now, from 0 (closed) to 1. A finger that
   *  lands while it springs takes it from there. */
  progress(): number
  /** The panel's width in px, kept by a ResizeObserver. */
  width(): number
  /** The swipe took the finger: the panel stops any spring and shows, and
   *  the row under the finger stops waiting for a hold. */
  take(): void
  /** The panel follows the finger: how far open, from 0 to 1. */
  follow(progress: number): void
  /** The swipe ended: the panel springs open or closed. */
  settle(open: boolean): void
}

/**
 * Binds the panel's swipe to `host`, the element that holds the chat list and
 * the panel over it. Closed, a swipe to the left that starts anywhere on the
 * list but the window's edges and the room rows opens it (a phone row swiped
 * left shows its own actions, SwipeableRow, and is marked `data-swipes`);
 * open, a swipe to the right on the panel or beside it closes it. The panel follows the finger, and letting go
 * settles it by `settlesOpen`. Up or down stays a scroll, and a finger that
 * rests for `holdMs` before it moves is holding a row for its menu. A second
 * finger, or the system taking the touch (Android's back gesture), puts the
 * panel back where it was. Touch only: a mouse reaches the same rooms in the
 * ⌘K palette. Returns the unbinding.
 *
 * Native listeners, like the row swipe (swipe.ts): the moves it takes must be
 * claimed before the browser starts a scroll. It does not stop their
 * propagation, since no pushed screen sits around the chat list.
 */
export function bindRecentSwipe(host: HTMLElement, on: RecentSwipe, holdMs: number): () => void {
  let start: { id: number; x: number; y: number; at: number; open: boolean } | null = null
  let taken: { from: number; width: number } | null = null
  let progress = 0
  let lastX = 0
  let lastAt = 0
  let velocity = 0
  // Where the touch began. Its moves and lift reach the list only while that
  // element is in it, and a row the list redraws under the finger (its
  // skeleton giving way to the rooms) leaves, so they are heard there too.
  // An event heard there and again on the list counts once.
  let began: EventTarget | null = null
  let heard: Event | null = null
  const once = (e: Event) => {
    if (e === heard) return false
    heard = e
    return true
  }
  const hearBegan = (listen: boolean) => {
    if (listen) {
      began?.addEventListener('touchmove', onMove as EventListener, { passive: false })
      began?.addEventListener('touchend', onEnd as EventListener)
      began?.addEventListener('touchcancel', onEnd as EventListener)
      return
    }
    began?.removeEventListener('touchmove', onMove as EventListener)
    began?.removeEventListener('touchend', onEnd as EventListener)
    began?.removeEventListener('touchcancel', onEnd as EventListener)
    began = null
  }

  const drop = () => {
    const s = start
    start = null
    hearBegan(false)
    if (s && taken) on.settle(s.open)
    taken = null
  }
  const onStart = (e: TouchEvent) => {
    if (e.touches.length > 1) {
      drop()
      return
    }
    const t = e.touches[0]
    if (!t) return
    taken = null
    const open = on.isOpen()
    const onRow = e.target instanceof Element && e.target.closest('[data-swipes]') !== null
    if (!open && (onRow || t.clientX < EDGE || t.clientX > window.innerWidth - EDGE)) {
      start = null
      return
    }
    start = { id: t.identifier, x: t.clientX, y: t.clientY, at: e.timeStamp, open }
    hearBegan(false)
    began = e.target
    lastX = t.clientX
    lastAt = e.timeStamp
    velocity = 0
  }
  const onMove = (e: TouchEvent) => {
    const s = start
    const t = e.touches[0]
    if (!s || !t || !once(e)) return
    // A finger that lands outside the list never reaches onStart, but it
    // shows up here among the fingers on the screen.
    if (e.touches.length > 1) {
      drop()
      return
    }
    const dx = t.clientX - s.x
    const dy = t.clientY - s.y
    if (e.timeStamp > lastAt) velocity = ((t.clientX - lastX) / (e.timeStamp - lastAt)) * 1000
    lastX = t.clientX
    lastAt = e.timeStamp
    if (!taken) {
      if (Math.abs(dx) < DIRECTION_THRESHOLD && Math.abs(dy) < DIRECTION_THRESHOLD) return
      // Closed, only a swipe to the left opens it; open, only one to the
      // right closes it. Up or down is a scroll.
      const toward = s.open ? dx : -dx
      const width = on.width()
      if (toward <= Math.abs(dy) || width <= 0 || !mayTake(e, s.at, holdMs, host)) {
        start = null
        return
      }
      taken = { from: on.progress(), width }
      if (began !== host) hearBegan(true)
      on.take()
    }
    if (e.cancelable) e.preventDefault()
    progress = clamp(taken.from - dx / taken.width, 0, 1)
    on.follow(progress)
  }
  const onEnd = (e: TouchEvent) => {
    const s = start
    // Only the finger that began the swipe ends it.
    if (!s || ![...e.changedTouches].some((c) => c.identifier === s.id) || !once(e)) return
    start = null
    hearBegan(false)
    if (!taken) return
    taken = null
    if (e.type === 'touchcancel') {
      on.settle(s.open)
      return
    }
    on.settle(settlesOpen(s.open, progress, e.timeStamp - lastAt > REST_MS ? 0 : velocity))
  }
  host.addEventListener('touchstart', onStart, { passive: true })
  host.addEventListener('touchmove', onMove, { passive: false })
  host.addEventListener('touchend', onEnd, { passive: true })
  host.addEventListener('touchcancel', onEnd, { passive: true })
  return () => {
    hearBegan(false)
    host.removeEventListener('touchstart', onStart)
    host.removeEventListener('touchmove', onMove)
    host.removeEventListener('touchend', onEnd)
    host.removeEventListener('touchcancel', onEnd)
  }
}
