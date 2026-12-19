import { useEffect, useRef, useState } from 'react'

/** Why a request to the server got no usable answer. */
export type Failure = 'offline' | 'unreachable' | 'ratelimit'

export interface Wait {
  failure: Failure
  /** When the next try starts on its own (ms since the epoch). */
  at: number
}

export const DEADLINE_MS = 10_000

export const backoff = (attempt: number): number => Math.min(1000 * 2 ** attempt, 15_000)

/** A server that asked to slow down gets the longest pause at once. */
const RATE_LIMIT_PAUSE_MS = 15_000

class DeadlineError extends Error {}

export function withDeadline<T>(request: Promise<T>, ms = DEADLINE_MS): Promise<T> {
  let timer = 0
  const late = new Promise<never>((_, reject) => { timer = window.setTimeout(() => reject(new DeadlineError('deadline')), ms) })
  return Promise.race([request, late]).finally(() => window.clearTimeout(timer))
}

/** A failure to wait out, or null when the server answered and refused
 *  (a 4xx other than 408 and 429): the caller acts on that refusal. An
 *  answer carries its HTTP status (ApiError); a dropped connection, a
 *  deadline or an unreadable body does not. */
export function failureOf(e: unknown, online = navigator.onLine): Failure | null {
  const status = (e as { status?: unknown } | null)?.status
  if (typeof status === 'number') {
    if (status === 429) return 'ratelimit'
    if (status === 408 || status >= 500) return 'unreachable'
    return null
  }
  return online ? 'unreachable' : 'offline'
}

/**
 * Runs `request` for `key` (null skips) and retries every failure to wait out,
 * with a deadline per try and a growing pause between tries; coming back
 * online or `retry()` tries again at once. A refusal ends the loop.
 */
export function useProbe<T>(
  key: unknown,
  request: () => Promise<T>,
  onValue: (value: T) => void,
  onRefused: (e: unknown) => void,
): { wait: Wait | null; trying: boolean; retry: () => void } {
  const [wait, setWait] = useState<Wait | null>(null)
  const [trying, setTrying] = useState(false)
  const run = useRef<() => void>(() => {})
  const handlers = useRef({ request, onValue, onRefused })
  handlers.current = { request, onValue, onRefused }
  useEffect(() => {
    setWait(null)
    if (key === null) return
    let alive = true
    let timer = 0
    let attempt = 0
    let busy = false
    const once = async () => {
      if (busy) return
      busy = true
      window.clearTimeout(timer)
      setTrying(true)
      try {
        const value = await withDeadline(handlers.current.request())
        if (!alive) return
        setWait(null)
        handlers.current.onValue(value)
      } catch (e) {
        if (!alive) return
        const failure = failureOf(e)
        if (!failure) { setWait(null); handlers.current.onRefused(e); return }
        const delay = failure === 'ratelimit' ? RATE_LIMIT_PAUSE_MS : backoff(attempt++)
        setWait({ failure, at: Date.now() + delay })
        timer = window.setTimeout(() => void once(), delay)
      } finally {
        busy = false
        if (alive) setTrying(false)
      }
    }
    run.current = () => void once()
    window.addEventListener('online', run.current)
    void once()
    return () => {
      alive = false
      window.clearTimeout(timer)
      window.removeEventListener('online', run.current)
      run.current = () => {}
    }
  }, [key])
  return { wait, trying, retry: () => run.current() }
}
