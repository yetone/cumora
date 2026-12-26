import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ws } from '@/api/client'
import { copyText } from '@/lib/clipboard'
import { useT } from '@/lib/i18n'
import { useAuth } from '@/stores/auth'
import { haptic } from './haptics'
import { bindSwipe } from './swipe'

/* One shared 1 Hz clock for every elapsed-time label, instead of an
   interval per component. Subscribers only exist while something live
   is on screen, so an idle app runs no timer at all. */
let now = Date.now()
const listeners = new Set<() => void>()
let timer: number | null = null

function subscribeNow(cb: () => void): () => void {
  listeners.add(cb)
  if (timer === null) {
    // The clock was idle, so the value the first render read is stale:
    // refresh it and repaint the new subscriber at once, not a second later.
    now = Date.now()
    queueMicrotask(cb)
    timer = window.setInterval(() => {
      now = Date.now()
      for (const l of listeners) l()
    }, 1000)
  }
  return () => {
    listeners.delete(cb)
    if (listeners.size === 0 && timer !== null) {
      window.clearInterval(timer)
      timer = null
    }
  }
}

const noopSubscribe = () => () => {}

export function useNow(enabled = true): number {
  return useSyncExternalStore(enabled ? subscribeNow : noopSubscribe, () => (enabled ? now : 0))
}

/** A number worked out from the time. With `enabled`, that clock renders the
 *  component again when the number changes, not every second. */
export function useAtNow(read: (now: number) => number, enabled: boolean): number {
  const value = () => read(Date.now())
  return useSyncExternalStore(enabled ? subscribeNow : noopSubscribe, value, value)
}

/** A copy button's state: `copy(text)` copies, and `done` and `label` say how
 *  it went for 1.5 s, so the button can show a check, or a failure, which
 *  plays the error haptic. */
export function useCopy(): { done: 'copied' | 'failed' | null; label: string; copy: (text: string) => void } {
  const t = useT()
  const [done, setDone] = useState<'copied' | 'failed' | null>(null)
  useEffect(() => {
    if (!done) return
    const timeout = window.setTimeout(() => setDone(null), 1500)
    return () => window.clearTimeout(timeout)
  }, [done])
  const copy = useCallback((text: string) => {
    copyText(text).then(() => setDone('copied'), () => { haptic('error'); setDone('failed') })
  }, [])
  const label = done === 'copied' ? t('msg.copied') : done === 'failed' ? t('msg.copyFailed') : t('msg.copy')
  return { done, label, copy }
}

/** How long a finger rests before a press becomes a hold. */
export const HOLD_MS = 420
/** A finger that travels further than this is scrolling or swiping, not tapping. */
export const SLOP = 10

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

/** Swipe a row left to act on it (swipe.ts bindSwipe), on touch. Spread the
 *  ref on the row; `stopRowHold` is the row's own useHold cancel, since a
 *  finger that swipes is not holding. Null `onSwipe` binds nothing. */
export function useSwipe(onSwipe: (() => void) | null, stopRowHold?: () => void) {
  // A ref object, not element state: a state update on mount would render
  // every row twice while a list mounts rows during a scroll.
  const ref = useRef<HTMLDivElement>(null)
  const latest = useRef({ onSwipe, stopRowHold })
  latest.current = { onSwipe, stopRowHold }
  const enabled = onSwipe !== null
  useEffect(() => {
    const row = ref.current
    if (!row || !enabled) return
    return bindSwipe(row, {
      swipe: () => latest.current.onSwipe?.(),
      take: () => latest.current.stopRowHold?.(),
      threshold: () => haptic('threshold'),
    }, HOLD_MS)
  }, [enabled])
  return ref
}

/** Runs `work` once the browser has taken the next frame. A slide that starts
 *  now is then on its way, and work that holds the page does not hold it. */
export function afterFrame(work: () => void): void {
  requestAnimationFrame(() => setTimeout(work))
}

/** The last value that was not null. A dialog keeps showing what it was
 *  about while it closes, after the room or category it named is gone. */
export function useLastPresent<T>(value: T | null | undefined): T | null {
  const last = useRef<T | null>(null)
  if (value !== null && value !== undefined) last.current = value
  return last.current
}

/** Whether the app's socket to the server is open, read once a second. */
export function useSocketOpen(): boolean {
  const [open, setOpen] = useState(() => ws.isOpen())
  useEffect(() => {
    const id = window.setInterval(() => setOpen(ws.isOpen()), 1000)
    return () => window.clearInterval(id)
  }, [])
  return open
}

/** Whether the viewer owns or administers the active workspace. */
export function useAdmin(): boolean {
  return useAuth((s) => {
    const role = s.companies.find((c) => c.id === s.activeCompanyId)?.role
    return role === 'owner' || role === 'admin'
  })
}

/** Whether the viewer can create, edit, fire, and re-hire agents in the active
 *  workspace: owners and admins always, and regular members when the workspace
 *  enables `membersCanManageAgents`. */
export function useCanManageAgents(): boolean {
  return useAuth((s) => {
    const active = s.companies.find((c) => c.id === s.activeCompanyId)
    if (!active) return false
    return active.role === 'owner' || active.role === 'admin' || active.membersCanManageAgents === true
  })
}

/** Open the ⌘K palette (chat/Palette.tsx). */
export function openPalette(): void {
  window.dispatchEvent(new CustomEvent('nx:palette'))
}

export interface ListLoad {
  status: 'loading' | 'ready' | 'error'
  error: string
  retry: () => void
}

/** Runs `load` on mount and on a workspace switch, and again on `retry`;
 *  what is on screen stays while it reloads. `load` must keep its identity. */
export function useListLoad(load: () => Promise<unknown>): ListLoad {
  const epoch = useAuth((s) => s.contextEpoch)
  const [state, setState] = useState<{ status: ListLoad['status']; error: string }>({ status: 'loading', error: '' })
  const seq = useRef(0)
  const retry = useCallback(() => {
    const n = ++seq.current
    setState({ status: 'loading', error: '' })
    load().then(
      () => { if (seq.current === n) setState({ status: 'ready', error: '' }) },
      (e) => { if (seq.current === n) setState({ status: 'error', error: e instanceof Error ? e.message : String(e) }) },
    )
  }, [load])
  useEffect(retry, [retry, epoch])
  return { ...state, retry }
}
