/** Android's Back key reaches the page as this event (lib/native.ts). The
 *  shell (`useHardwareBack` in NextApp.tsx) answers it by leaving the room or
 *  the section, so anything on top of the screen has to answer it first. */
export const HARDWARE_BACK = 'cumora:hardware-back'

// What claimed Back, the newest last. The newest answers first, so a dialog
// opened over a screen that claims Back closes before that screen leaves,
// whichever claimed first.
const claims: Array<() => boolean> = []

function onBack(e: Event): void {
  for (let i = claims.length - 1; i >= 0; i--) {
    if (!claims[i]()) continue
    e.preventDefault()
    e.stopImmediatePropagation()
    return
  }
}

/**
 * Lets something on top of the screen answer Back before the shell does.
 * `handle` returns true when it used the press; the event is then marked
 * handled and goes no further, and false leaves it to the claim under it.
 * One listener in the capture phase serves every claim, which runs before
 * the shell's listener on the same window. Returns the cleanup.
 * The classic image viewer imports this too, so it stays free of React.
 */
export function claimHardwareBack(handle: () => boolean): () => void {
  if (claims.length === 0) window.addEventListener(HARDWARE_BACK, onBack, { capture: true })
  claims.push(handle)
  return () => {
    const i = claims.lastIndexOf(handle)
    if (i >= 0) claims.splice(i, 1)
    if (claims.length === 0) window.removeEventListener(HARDWARE_BACK, onBack, { capture: true })
  }
}
