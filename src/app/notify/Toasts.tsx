/**
 * Notifications in the app: a new message while the window is in the
 * background, a document mention and a calendar reminder. The desktop app
 * hands messages to its own notification window (NotificationWindow.tsx);
 * a browser stacks them at the top right. A toast closes after 12 s, waits
 * while the pointer is on it, and a click opens what it is about.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { ws, type ApiMessage } from '@/api/client'
import { isMuted } from '@/lib/conversationRow'
import { playNotificationChime } from '@/lib/chime'
import { translate, useLocale, useLocaleStore, useT } from '@/lib/i18n'
import { isElectron } from '@/lib/runtime'
import { isWindowAttentive, setNativeAppFocused } from '@/lib/windowAttention'
import { useMe } from '@/stores/auth'
import { useConversations } from '@/stores/conversations'
import { useParticipants } from '@/stores/participants'
import { pictureUrlOf } from '../avatar/picture'
import { hiddenFromTranscript } from '../chat/model'
import { relative } from '../format'
import { href, navigate } from '../router'
import { roomSection } from '../shellState'
import { Avatar } from '../ui/Avatar'
import { ICalendar, IX } from '../ui/icons'
import '../styles/notify.css'

export const AUTO_DISMISS_MS = 12_000
export const MAX_TOASTS = 5

interface Toast {
  id: string
  kind: 'message' | 'doc.mention' | 'calendar.reminder'
  conversationId?: string
  documentId?: string
  eventId?: string
  occurrenceAt?: string
  leadMinutes?: number
  /** The latest author; none for a reminder. */
  authorId: string
  /** The message, or the mention line; a reminder writes its own. */
  body: string
  /** The room, the document or the event. */
  title: string
  at: number
  /** Messages folded into this toast. */
  count: number
}

const openConversation = (id: string) => navigate(href({ section: roomSection(id), id }))

/** A live message notifies the viewer when someone else wrote it and people see it. */
export function notifies(m: ApiMessage, meId: string | null): boolean {
  return m.authorId !== meId && m.kind !== 'system' && !hiddenFromTranscript(m)
}

/** Adds a toast, or folds it into the toast about the same thing. */
function push(prev: Toast[], same: (t: Toast) => boolean, fresh: Toast, fold: (t: Toast) => Toast): Toast[] {
  const idx = prev.findIndex(same)
  if (idx >= 0) {
    const next = prev.slice()
    next[idx] = fold(next[idx])
    return next
  }
  queueMicrotask(playNotificationChime)
  return [fresh, ...prev].slice(0, MAX_TOASTS)
}

export function NotificationToasts() {
  const [toasts, setToasts] = useState<Toast[]>([])
  const meId = useMe()
  const meRef = useRef(meId)
  meRef.current = meId

  // The main process knows whether the app window is in front; the shared
  // attention cache (which also gates marking messages read) follows it.
  useEffect(() => {
    const bridge = isElectron ? window.cumora?.app : undefined
    if (!bridge) return
    void bridge.isFocused().then(setNativeAppFocused).catch(() => {})
    return bridge.onFocusChange(setNativeAppFocused)
  }, [])

  useEffect(() => {
    const empty = () => translate(useLocaleStore.getState().locale, 'notif.empty')
    const offMessage = ws.on((e) => {
      if (e.type !== 'message.new') return
      const m = e.message
      if (!notifies(m, meRef.current)) return
      if (isWindowAttentive()) return
      // The socket carries every message of the workspace, agents' private
      // rooms too: only rooms the person is in, and not muted, notify.
      const convo = useConversations.getState().list.find((c) => c.id === e.conversationId)
      if (!convo || isMuted(convo)) return
      const at = Date.now()
      const bridge = isElectron ? window.cumora?.notify : undefined
      if (bridge) {
        const author = useParticipants.getState().byId[m.authorId]
        bridge.push({
          id: `toast-${m.id}-${at}`,
          messageId: m.id,
          conversationId: e.conversationId,
          authorId: m.authorId,
          authorName: author?.name ?? m.authorId,
          authorAvatarUrl: author ? pictureUrlOf(author) : null,
          authorInitial: author?.initial ?? (author?.name ?? m.authorId).charAt(0).toUpperCase(),
          authorAvatarBg: author?.avatarBg,
          conversationTitle: convo.title,
          body: m.body || empty(),
          at,
          unreadCount: (convo.unread ?? 0) + 1,
        })
        return
      }
      setToasts((prev) => push(
        prev,
        (t) => t.kind === 'message' && t.conversationId === e.conversationId,
        { id: `toast-${m.id}-${at}`, kind: 'message', conversationId: e.conversationId, authorId: m.authorId, body: m.body || empty(), title: convo.title, at, count: 1 },
        (t) => ({ ...t, authorId: m.authorId, body: m.body || empty(), title: convo.title, at, count: t.count + 1 }),
      ))
    })

    const offMention = ws.on((e) => {
      if (e.type !== 'doc.mention') return
      if (e.mentionerId === meRef.current || !e.mentionedIds.includes(meRef.current ?? '')) return
      const at = Date.now()
      const body = translate(useLocaleStore.getState().locale, 'notif.mentioned', { name: e.mentionerName, doc: e.documentTitle })
      setToasts((prev) => push(
        prev,
        (t) => t.kind === 'doc.mention' && t.documentId === e.documentId,
        { id: `toast-mention-${e.documentId}-${at}`, kind: 'doc.mention', documentId: e.documentId, authorId: e.mentionerId, body, title: e.documentTitle, at, count: 1 },
        (t) => ({ ...t, authorId: e.mentionerId, body, title: e.documentTitle, at, count: t.count + 1 }),
      ))
    })

    const offReminder = ws.on((e) => {
      if (e.type !== 'calendar.reminder') return
      if (!meRef.current || !e.recipientUserIds.includes(meRef.current)) return
      const at = Date.now()
      setToasts((prev) => push(
        prev,
        (t) => t.kind === 'calendar.reminder' && t.eventId === e.eventId,
        { id: `toast-reminder-${e.eventId}-${at}`, kind: 'calendar.reminder', eventId: e.eventId, occurrenceAt: e.occurrenceAt, leadMinutes: e.leadMinutes, authorId: '', body: '', title: e.title, at, count: 1 },
        (t) => ({ ...t, at, count: t.count + 1 }),
      ))
    })

    // The desktop app chimes from this window the moment the notification
    // window is on screen, and opens the room its toast was clicked for.
    const offVisible = window.cumora?.notify?.onVisible(() => playNotificationChime())
    const offFocus = window.cumora?.notify?.onFocusConvo(openConversation)

    return () => {
      offMessage()
      offMention()
      offReminder()
      offVisible?.()
      offFocus?.()
    }
  }, [])

  const dismiss = (id: string) => setToasts((prev) => prev.filter((t) => t.id !== id))
  const open = (t: Toast) => {
    try { window.focus() } catch { /* the browser keeps focus where it is */ }
    if (t.kind === 'doc.mention' && t.documentId) navigate(href({ section: 'docs', id: t.documentId }))
    else if (t.kind === 'calendar.reminder') navigate(href({ section: 'calendar', params: { event: t.eventId } }))
    else if (t.conversationId) openConversation(t.conversationId)
    dismiss(t.id)
  }

  if (toasts.length === 0) return null
  return (
    <div className="nx-toasts" aria-live="polite" aria-atomic="false">
      {toasts.map((t) => <AppToast key={t.id} toast={t} onOpen={() => open(t)} onDismiss={() => dismiss(t.id)} />)}
    </div>
  )
}

function AppToast({ toast, onOpen, onDismiss }: { toast: Toast; onOpen: () => void; onDismiss: () => void }) {
  const t = useT()
  const locale = useLocale()
  const author = useParticipants((s) => s.byId[toast.authorId])
  const reminder = toast.kind === 'calendar.reminder'
  const lead = toast.leadMinutes ?? 0
  return (
    <ToastView
      at={toast.at}
      face={reminder ? <span className="nx-toast__icon"><ICalendar /></span> : author ? <Avatar p={author} size={32} /> : <span className="nx-toast__icon" />}
      name={reminder ? toast.title : (author?.name ?? toast.authorId)}
      place={reminder ? t('notif.calendarReminder') : toast.title}
      body={reminder ? (lead <= 1 ? t('notif.startingNow') : t('notif.comingUp', { when: relative(new Date(toast.at + lead * 60_000), locale) })) : toast.body}
      badge={toast.count > 1 ? { text: `+${toast.count - 1}`, title: t('notif.moreTitle', { n: toast.count - 1 }) } : null}
      onOpen={onOpen}
      onDismiss={onDismiss}
    />
  )
}

/** One toast: who, where, the first two lines, and a count. */
export function ToastView({ at, face, name, place, body, badge, onOpen, onDismiss, focusable = true }: {
  at: number
  face: ReactNode
  name: string
  place: string
  body: string
  badge: { text: string; title: string } | null
  onOpen: () => void
  onDismiss: () => void
  focusable?: boolean
}) {
  const t = useT()
  const [hovered, setHovered] = useState(false)
  const close = useRef(onDismiss)
  close.current = onDismiss
  useEffect(() => {
    if (hovered) return
    const id = window.setTimeout(() => close.current(), Math.max(800, AUTO_DISMISS_MS - (Date.now() - at)))
    return () => window.clearTimeout(id)
  }, [hovered, at])
  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return
    e.preventDefault()
    onOpen()
  }
  return (
    <div
      role="button"
      tabIndex={focusable ? 0 : -1}
      className="nx-toast"
      onClick={onOpen}
      onKeyDown={onKey}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {face}
      <span className="nx-toast__text">
        <span className="nx-toast__head">
          <b>{name}</b>
          <small>{place}</small>
          {badge && <span className="nx-toast__count nx-mono" title={badge.title}>{badge.text}</span>}
        </span>
        <span className="nx-toast__body">{body}</span>
      </span>
      <button type="button" className="nx-icon-btn nx-icon-btn--sm nx-toast__close" aria-label={t('notif.dismissAria')} onClick={(e) => { e.stopPropagation(); onDismiss() }}>
        <IX />
      </button>
      <span className="nx-toast__drain" aria-hidden style={{ animation: hovered ? 'none' : `nx-drain ${AUTO_DISMISS_MS}ms linear forwards` }} />
    </div>
  )
}
