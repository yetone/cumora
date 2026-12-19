/**
 * How avatar <img>s load: a bounded retry that revives on wake, and the
 * `loading` attribute that suits the platform.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { isNativePlatform } from './native'

const AVATAR_MAX_RETRIES = 3

/** Bounded-but-revivable retry for an avatar `<img>` load.
 *
 *  iOS makes one-shot loading hopeless: the WebView resumes before the radio on cold start, and WKWebView
 *  kills in-flight image loads when the app backgrounds. A single
 *  `onError` used to latch the initial-letter fallback PERMANENTLY —
 *  the URL rarely changes, so the reset-on-src-change never fired and
 *  every avatar in the session stayed a letter. That's the "iOS never
 *  fetches the real avatar" bug.
 *
 *  Strategy: retry the SAME url a few times with a short backoff by
 *  remounting the `<img>` (key bump). If all attempts fail, give up —
 *  but re-open a fresh retry epoch whenever the app returns to the
 *  foreground or the network comes back, instead of staying broken
 *  for the rest of the session. Resets cleanly whenever the resolved
 *  src changes (regenerated avatar / workspace switch). */
export function useAvatarImg(src: string | null): {
  showImg: boolean
  imgKey: string
  onError: () => void
} {
  const [key, setKey] = useState(0)
  const [broke, setBroke] = useState(false)
  const attemptsRef = useRef(0)
  useEffect(() => {
    attemptsRef.current = 0
    setBroke(false)
    setKey(0)
  }, [src])
  const reopen = useCallback(() => {
    attemptsRef.current = 0
    setBroke(false)
    setKey((k) => k + 1)
  }, [])
  // Only latched-broken avatars listen for a wake signal, so a long
  // virtualized list doesn't pay for listeners it doesn't need.
  useEffect(() => {
    if (!broke) return
    const onVisible = () => { if (document.visibilityState === 'visible') reopen() }
    window.addEventListener('online', reopen)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      window.removeEventListener('online', reopen)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [broke, reopen])
  const onError = useCallback(() => {
    if (attemptsRef.current >= AVATAR_MAX_RETRIES) { setBroke(true); return }
    attemptsRef.current += 1
    // Backoff (500ms, 1s, 1.5s) gives a cold-start radio a beat to come
    // up before we remount the <img> and re-request the same URL.
    window.setTimeout(() => setKey((k) => k + 1), 500 * attemptsRef.current)
  }, [])
  return { showImg: Boolean(src) && !broke, imgKey: `${src ?? ''}#${key}`, onError }
}

/** `loading` attribute for avatar <img>s. WKWebView's lazy loader can
 *  silently never fire inside transformed/virtualized scroll containers
 *  (the row count is already bounded by virtualization, so eager is
 *  cheap there); browsers keep the lazy win. */
export const AVATAR_IMG_LOADING: 'eager' | 'lazy' = isNativePlatform() ? 'eager' : 'lazy'
