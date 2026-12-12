import { useCallback, useRef } from 'react'
import { haptic } from './haptics'

/** How long a finger rests before a press becomes a hold. */
export const HOLD_MS = 420
/** A finger that travels further than this is scrolling or swiping, not tapping. */
const SLOP = 10

// The hold the last finger to land started; one finger holds one thing.
let waitingHold: (() => void) | null = null

/** Stops the hold the finger on screen waits on, for a gesture that takes the
 *  finger over rows it does not own (the recent rooms swipe, chat/RecentRooms.tsx). */
export function cancelHold(): void {
  waitingHold?.()
}

/**
 * Press-and-hold on touch, right-click with a mouse: both open the same menu.
 * The click that a finger lift produces after a hold, or after a swipe, is
 * swallowed so the row underneath does not also open.
 */
export function useHold(onHold: (x: number, y: number) => void) {
  const timer = useRef<number | null>(null)
  const start = useRef({ x: 0, y: 0 })
  const fired = useRef(false)
  const moved = useRef(false)
  // One function for the life of the row, so `waitingHold` can tell it is this row's.
  const clear = useCallback(() => {
    if (timer.current !== null) window.clearTimeout(timer.current)
    timer.current = null
    if (waitingHold === clear) waitingHold = null
  }, [])
  return {
    onTouchStart: (e: React.TouchEvent) => {
      const t = e.touches[0]
      if (!t) return
      fired.current = false
      moved.current = false
      start.current = { x: t.clientX, y: t.clientY }
      clear()
      waitingHold = clear
      timer.current = window.setTimeout(() => {
        clear()
        fired.current = true
        haptic('hold')
        onHold(start.current.x, start.current.y)
      }, HOLD_MS)
    },
    onTouchMove: (e: React.TouchEvent) => {
      const t = e.touches[0]
      if (t && Math.hypot(t.clientX - start.current.x, t.clientY - start.current.y) > SLOP) {
        moved.current = true
        clear()
      }
    },
    onTouchEnd: clear,
    onTouchCancel: clear,
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault()
      if (fired.current) return
      onHold(e.clientX, e.clientY)
    },
    onClickCapture: (e: React.MouseEvent) => {
      if (!fired.current && !moved.current) return
      fired.current = false
      moved.current = false
      e.preventDefault()
      e.stopPropagation()
    },
  }
}

/** The last value that was not null. A dialog keeps showing what it was
 *  about while it closes, after the room or category it named is gone. */
export function useLastPresent<T>(value: T | null | undefined): T | null {
  const last = useRef<T | null>(null)
  if (value !== null && value !== undefined) last.current = value
  return last.current
}

/** Open the ⌘K palette (chat/Palette.tsx), on everything or on people only. */
export function openPalette(mode: 'all' | 'people' = 'all'): void {
  window.dispatchEvent(new CustomEvent('nx:palette', { detail: mode }))
}
