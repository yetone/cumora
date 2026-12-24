/**
 * How avatar <img>s load: a picture that fails gives way to what the avatar
 * shows without one and is tried again out of sight, and the `loading`
 * attribute that suits the platform.
 */
import { useCallback, useSyncExternalStore } from 'react'
import { isNativePlatform } from './native'

const AVATAR_MAX_RETRIES = 3

/** A picture that failed to load: how often it was tried again since the app
 *  last woke, and whether a retry is under way. */
interface Failure { retries: number; waiting: boolean }

/** The pictures that failed, by URL, until a retry loads them. One record for
 *  every avatar of a picture: a row that scrolls into view, a second chip or
 *  the next screen starts without it, and does not try it in sight again. */
const failures = new Map<string, Failure>()
/** The avatars on screen, by the picture they show. */
const shown = new Map<string, Set<() => void>>()

const tell = (src: string) => { for (const notify of shown.get(src) ?? []) notify() }

/** Tries `src` again after a backoff (500ms, 1s, 1.5s), which gives a radio
 *  that is still coming up a moment. Nothing on screen changes unless it loads. */
function retry(src: string) {
  const failure = failures.get(src)
  if (!failure || failure.waiting || failure.retries >= AVATAR_MAX_RETRIES) return
  failure.retries += 1
  failure.waiting = true
  setTimeout(() => {
    const probe = new Image()
    // A picture can come from another host, and a retry must not tell that
    // host where the app runs when the <img> itself does not.
    probe.referrerPolicy = 'no-referrer'
    probe.onload = () => {
      failures.delete(src)
      tell(src)
    }
    probe.onerror = () => {
      failure.waiting = false
      retry(src)
    }
    probe.src = src
  }, 500 * failure.retries)
}

/** Gives every failed picture its retries again. Those on screen use them
 *  now, the others once an avatar shows them (`watchAvatarImg`). The app calls
 *  this when it is back in front or back online, and the roster when the
 *  server answers again (stores/participants.ts): a server that restarts is
 *  away for longer than three retries last. */
export function wakeAvatarImgs(): void {
  for (const [src, failure] of failures) {
    failure.retries = 0
    if (shown.has(src)) retry(src)
  }
}

let listening = false

/** Whether `src` failed to load and no retry has loaded it since. */
export const avatarImgFailed = (src: string): boolean => failures.has(src)

/** Records that `src` failed to load, and starts its retries.
 *
 *  iOS makes one-shot loading hopeless: the WebView resumes before the radio
 *  on cold start, and WKWebView kills in-flight image loads when the app
 *  backgrounds. So a failure is never final: it is retried now, and again
 *  whenever the app returns to the foreground, the network comes back or the
 *  server does. */
export function failAvatarImg(src: string): void {
  if (failures.has(src)) return
  if (!listening) {
    listening = true
    window.addEventListener('online', wakeAvatarImgs)
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') wakeAvatarImgs() })
  }
  failures.set(src, { retries: 0, waiting: false })
  tell(src)
  retry(src)
}

/** An avatar shows `src` until the returned function runs: `notify` is called
 *  when the picture fails or loads again, and a failed one uses the retries it
 *  has left. */
export function watchAvatarImg(src: string, notify: () => void): () => void {
  const watchers = shown.get(src) ?? new Set()
  shown.set(src, watchers.add(notify))
  retry(src)
  return () => {
    watchers.delete(notify)
    if (watchers.size === 0) shown.delete(src)
  }
}

const unwatched = () => {}

/** Whether an avatar shows `src` as its `<img>`, and what that `<img>` calls
 *  when it fails. A failed `<img>` never stays on screen. */
export function useAvatarImg(src: string | null): { showImg: boolean; onError: () => void } {
  const watch = useCallback((notify: () => void) => (src === null ? unwatched : watchAvatarImg(src, notify)), [src])
  const hasFailed = () => src !== null && avatarImgFailed(src)
  const failed = useSyncExternalStore(watch, hasFailed, hasFailed)
  const onError = useCallback(() => { if (src !== null) failAvatarImg(src) }, [src])
  return { showImg: src !== null && !failed, onError }
}

/** `loading` attribute for avatar <img>s. WKWebView's lazy loader can
 *  silently never fire inside transformed/virtualized scroll containers
 *  (the row count is already bounded by virtualization, so eager is
 *  cheap there); browsers keep the lazy win. */
export const AVATAR_IMG_LOADING: 'eager' | 'lazy' = isNativePlatform() ? 'eager' : 'lazy'
