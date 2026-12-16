/** Android's Back key reaches the page as this event (lib/native.ts). The
 *  shell (`useRouteBridge` in router.ts) answers it by leaving the room or
 *  the section, so anything on top of the screen has to answer it first. */
export const HARDWARE_BACK = 'cumora:hardware-back'

// What claimed Back, the newest last. The newest answers first, so a dialog
// opened over a screen that claims Back closes before that screen leaves,
// whichever claimed first.
const claims: Array<() => boolean> = []
let shell: ((e: Event) => void) | null = null

// Chromium runs a window's listeners in the order they were added, capture or
// not, so the shell answers through this one listener after every claim
// instead of listening on its own.
function onBack(e: Event): void {
  for (let i = claims.length - 1; i >= 0; i--) {
    if (!claims[i]()) continue
    e.preventDefault()
    e.stopImmediatePropagation()
    return
  }
  shell?.(e)
}

if (typeof window !== 'undefined') window.addEventListener(HARDWARE_BACK, onBack)

/**
 * Lets something on top of the screen answer Back before the shell does.
 * `handle` returns true when it used the press; the event is then marked
 * handled and goes no further, and false leaves it to the claim under it.
 * Returns the cleanup. The classic image viewer imports this too, so it
 * stays free of React.
 */
export function claimHardwareBack(handle: () => boolean): () => void {
  claims.push(handle)
  return () => {
    const i = claims.lastIndexOf(handle)
    if (i >= 0) claims.splice(i, 1)
  }
}

export function bindShellBack(handle: (e: Event) => void): () => void {
  shell = handle
  return () => { if (shell === handle) shell = null }
}
