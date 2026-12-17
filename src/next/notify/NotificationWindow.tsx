/**
 * The desktop app's notification window (`#notifications`): a frameless,
 * transparent window at the top right of the screen that stacks the toasts
 * the app window pushes over IPC, oldest on top, one per message. A click
 * brings the app forward on that room.
 */
import { useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import type { NotificationPushPayload } from '@/lib/runtime'
import { useT } from '@/lib/i18n'
import { Avatar } from '../ui/Avatar'
import { MAX_TOASTS, ToastView } from './Toasts'

// Slide 12px in and fade, leave 16px out a little faster, and let the stack
// settle a little slower than either, so the motion reads as one feed.
const ENTRY = { duration: 0.18, ease: [0.2, 0, 0, 1] as const }
const EXIT = { duration: 0.16, ease: [0.4, 0, 1, 1] as const }
const SETTLE = { duration: 0.22, ease: [0.2, 0, 0, 1] as const }
// The window is destroyed when the stack empties: after the exit, not during it.
const EXIT_HOLD_MS = 220

export function NotificationWindow() {
  const t = useT()
  const [toasts, setToasts] = useState<NotificationPushPayload[]>([])
  const stack = useRef<HTMLDivElement>(null)

  // The window is transparent; the page under the toasts must be too.
  useEffect(() => {
    const els = [document.documentElement, document.body, document.getElementById('root')].filter((el): el is HTMLElement => !!el)
    const prev = els.map((el) => el.style.background)
    for (const el of els) el.style.background = 'transparent'
    return () => els.forEach((el, i) => { el.style.background = prev[i] })
  }, [])

  // Listen first, then say ready: main flushes what arrived while this
  // window loaded. A message the bus delivers twice shows once.
  useEffect(() => {
    const bridge = window.cumora?.notify
    if (!bridge) return
    const off = bridge.onPush((p) => setToasts((prev) => (
      p.messageId && prev.some((x) => x.messageId === p.messageId) ? prev : [...prev, p].slice(-MAX_TOASTS)
    )))
    bridge.ready()
    return off
  }, [])

  // Main keeps the window hidden until the first toast has painted, sized to
  // the stack (height first, then painted, or it shows at its first size),
  // and destroys it once the last toast has left.
  const count = useRef(0)
  useEffect(() => {
    const prev = count.current
    const next = toasts.length
    count.current = next
    const notify = window.cumora?.notify
    if (prev === 0 && next > 0) {
      notify?.setInteractive(true)
      requestAnimationFrame(() => requestAnimationFrame(() => {
        const h = stack.current?.getBoundingClientRect().height ?? 0
        if (h > 0) notify?.setHeight(Math.ceil(h) + 12)
        notify?.painted()
      }))
    } else if (prev > 0 && next === 0) {
      const timer = window.setTimeout(() => notify?.setInteractive(false), EXIT_HOLD_MS)
      return () => window.clearTimeout(timer)
    } else if (next > prev) {
      requestAnimationFrame(() => notify?.painted())
    }
  }, [toasts.length])

  useEffect(() => {
    const el = stack.current
    if (!el) return
    const send = () => {
      const h = el.getBoundingClientRect().height
      if (h > 0) window.cumora?.notify?.setHeight(Math.ceil(h) + 12)
    }
    const ro = new ResizeObserver(send)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const dismiss = (id: string) => setToasts((prev) => prev.filter((x) => x.id !== id))
  return (
    <div ref={stack} className="nx-toasts nx-toasts--window">
      <AnimatePresence initial={false} mode="popLayout">
        {toasts.map((p) => (
          <motion.div
            key={p.id}
            layout
            initial={{ opacity: 0, x: 12 }}
            animate={{ opacity: 1, x: 0 }}
            exit={{ opacity: 0, x: 16, transition: EXIT }}
            transition={{ opacity: ENTRY, x: ENTRY, layout: SETTLE }}
          >
            <ToastView
              at={p.at}
              focusable={false}
              face={<Avatar p={{ id: p.authorId, kind: 'human', status: 'resting', name: p.authorName, initial: p.authorInitial ?? p.authorName.charAt(0).toUpperCase(), avatarBg: p.authorAvatarBg ?? 'var(--muted-foreground)', avatarUrl: p.authorAvatarUrl ?? undefined }} size={32} />}
              name={p.authorName}
              place={p.conversationTitle}
              body={p.body}
              badge={p.unreadCount !== undefined && p.unreadCount > 1 ? { text: String(p.unreadCount), title: t('notif.unreadTitle', { n: p.unreadCount }) } : null}
              onOpen={() => { window.cumora?.notify?.focusConvo(p.conversationId); dismiss(p.id) }}
              onDismiss={() => dismiss(p.id)}
            />
          </motion.div>
        ))}
      </AnimatePresence>
    </div>
  )
}
