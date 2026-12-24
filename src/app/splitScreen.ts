/**
 * A split screen: the phone shell on an unfolded foldable or a tablet, where
 * the chat list stays beside the room (PhoneShell.tsx).
 */
import { useSyncExternalStore } from 'react'
import { isMobileWidth } from '@/lib/utils'

/** Android calls a screen a tablet from this shortest side on (`sw600dp`). */
const SPLIT_MIN = 600

/** `shortSide` is the screen's shorter side, not the window's: a phone on its
 *  side is wide and stays one column, and a keyboard that shortens the window
 *  does not end the split. */
export const fitsSplit = (width: number, shortSide: number): boolean => width >= SPLIT_MIN && shortSide >= SPLIT_MIN

// Kept from the last `resize`: every render of a row asks, and reading `innerWidth` can lay the page out.
let split = false
function measure(): void {
  const width = window.innerWidth
  split = isMobileWidth(width) && fitsSplit(width, Math.min(window.screen.width, window.screen.height))
}
if (typeof window !== 'undefined') {
  measure()
  window.addEventListener('resize', measure)
}

function subscribe(cb: () => void): () => void {
  window.addEventListener('resize', cb)
  return () => window.removeEventListener('resize', cb)
}

export const splitScreen = (): boolean => split

export function useSplitScreen(): boolean {
  return useSyncExternalStore(subscribe, splitScreen)
}
