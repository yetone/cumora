/**
 * A split screen: the phone shell on an unfolded foldable or a tablet, where
 * the chat list stays beside the room (PhoneShell.tsx).
 */
import { useSyncExternalStore } from 'react'
import { isMobileWidth } from '@/lib/utils'
import { TABLET_MIN } from './tabBarLayout'

/** `shortSide` is the screen's shorter side, not the window's: a phone on its
 *  side is wide and stays one column, and a keyboard that shortens the window
 *  does not end the split. */
export const fitsSplit = (width: number, shortSide: number): boolean => width >= TABLET_MIN && shortSide >= TABLET_MIN

// Measured at the first read after each `resize`, and kept: every row asks at
// every render, and reading `innerWidth` can lay the page out. Never at import,
// which can run before the native shell has said that it is one.
let split: boolean | null = null
if (typeof window !== 'undefined') window.addEventListener('resize', () => { split = null })

function subscribe(cb: () => void): () => void {
  window.addEventListener('resize', cb)
  return () => window.removeEventListener('resize', cb)
}

export function splitScreen(): boolean {
  if (split === null) {
    const width = window.innerWidth
    split = isMobileWidth(width) && fitsSplit(width, Math.min(window.screen.width, window.screen.height))
  }
  return split
}

export function useSplitScreen(): boolean {
  return useSyncExternalStore(subscribe, splitScreen)
}
