/**
 * The room's own settings (`?room=1`), opened from the header pill: name
 * (groups) and topic, pinned and muted, its project, who is in it (a click
 * opens their info), a live session and leaving. A desktop shows them in the
 * right column beside the chat (RoomPanel), a phone as a bottom sheet
 * (RoomDialog).
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { api } from '@/api/client'
import { isMuted } from '@/lib/conversationRow'
import { useLocale, useT } from '@/lib/i18n'
import { useMe } from '@/stores/auth'
import { useConversations } from '@/stores/conversations'
import { useParticipants } from '@/stores/participants'
import type { Conversation, Participant } from '@/types'
import { dateTime } from '../format'
import { haptic } from '../haptics'
import { getRoute, goBack, href, navigate, useRoute, withRoute, type Route } from '../router'
import { Avatar } from '../ui/Avatar'
import { Dialog, IconButton, Spinner, Switch } from '../ui/primitives'
import { ICheck, IConvene, IExit, IHash, IUsers, IX } from '../ui/icons'
import { ConfirmDialog } from './RoomDialogs'
import { MAX_GROUP_TITLE } from './Sidebar'

const ROOM_PARAM = 'room'
const MAX_TOPIC = 200

/** Opens the settings of the room on screen, in place of a thread or peek on
 *  a desktop. A push, so Back closes them. */
export function openRoomSettings(): void {
  navigate(withRoute(getRoute(), { params: { [ROOM_PARAM]: '1' }, threadId: null, peek: null }))
}

/** A thread or peek opened later takes the desktop's right column; the panel
 *  comes back when it closes. */
export function roomPanelShown(r: Route): boolean {
  return r.search.has(ROOM_PARAM) && !r.threadId && !r.peek
}

/** The pill and the panel's close button on a desktop. Closing replaces the
 *  entry: Back could land on a thread or peek that was opened over the panel. */
export function toggleRoomPanel(): void {
  const r = getRoute()
  if (roomPanelShown(r)) navigate(withRoute(r, { params: { [ROOM_PARAM]: null } }), { replace: true })
  else openRoomSettings()
}

/** Writes `patch` into the room at once and puts it back if the server says no. */
async function optimistic(id: string, patch: Partial<Conversation>, call: () => Promise<unknown>): Promise<void> {
  const before = useConversations.getState().list.find((x) => x.id === id)
  const set = (p: Partial<Conversation>) => useConversations.setState((s) => ({ list: s.list.map((x) => (x.id === id ? { ...x, ...p } : x)) }))
  set(patch)
  try {
    await call()
  } catch (e) {
    if (before) set(Object.fromEntries(Object.keys(patch).map((k) => [k, before[k as keyof Conversation]])))
    throw e
  }
}

/** A field that saves on blur or Enter and shows its own pending state, so an
 *  edit never blocks the rest of the dialog. Esc puts the saved value back. */
function EditableField({ label, value, multiline, placeholder, maxLength, onSave }: {
  label: string
  value: string
  multiline?: boolean
  placeholder?: string
  maxLength: number
  onSave: (v: string) => Promise<unknown>
}) {
  const t = useT()
  const [draft, setDraft] = useState(value)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => setDraft(value), [value])
  // "Saved" stays for a moment after the server answers, then the label is plain again.
  useEffect(() => {
    if (!saved) return
    const timer = window.setTimeout(() => setSaved(false), 2000)
    return () => window.clearTimeout(timer)
  }, [saved])
  const commit = async () => {
    if (draft.trim() === value.trim()) return
    setSaving(true)
    setSaved(false)
    setError(null)
    try {
      await onSave(draft.trim())
      setSaved(true)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
      setDraft(value)
    } finally {
      setSaving(false)
    }
  }
  const common = {
    className: 'nx-input',
    value: draft,
    placeholder,
    maxLength,
    'aria-label': label,
    'aria-invalid': error ? true : undefined,
    'aria-busy': saving || undefined,
    onBlur: () => void commit(),
    onKeyDown: (e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      if (e.key === 'Escape') {
        // Leaves the dialog open: Esc here only drops the edit.
        e.stopPropagation()
        setDraft(value)
        requestAnimationFrame(() => (e.target as HTMLElement).blur())
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault()
        ;(e.target as HTMLElement).blur()
      }
    },
  }
  return (
    <label className="nx-field">
      <span className="nx-field__label">
        {label}
        {saving && <Spinner />}
        {saved && <span className="nx-field__saved" role="status"><ICheck aria-hidden />{t('room.saved')}</span>}
      </span>
      {multiline
        ? <textarea {...common} rows={2} onChange={(e) => setDraft(e.target.value)} />
        : <input {...common} onChange={(e) => setDraft(e.target.value)} />}
      {error && <span className="nx-field__error" role="alert">{error}</span>}
    </label>
  )
}

function ToggleRow({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => Promise<unknown> }) {
  const [busy, setBusy] = useState(false)
  return (
    <div className="nx-row">
      <span className="nx-row__text"><span>{label}</span>{hint && <span className="nx-row__hint">{hint}</span>}</span>
      {busy && <Spinner />}
      <Switch
        label={label}
        checked={checked}
        disabled={busy}
        onChange={async (v) => {
          setBusy(true)
          try {
            await onChange(v)
          } catch (e) {
            haptic('error')
            console.warn('[room] toggle failed', e)
          } finally {
            setBusy(false)
          }
        }}
      />
    </div>
  )
}

const STATUS_KEY = {
  avail: 'info.statusAvail',
  working: 'info.statusWorking',
  thinking: 'info.statusThinking',
  waiting: 'info.statusWaiting',
  resting: 'info.statusResting',
} as const

/** The room's members, people first, each with what they are doing and who
 *  they are; a click opens their info, in place of these settings. */
function Members({ c }: { c: Conversation }) {
  const t = useT()
  const me = useMe()
  const members = useParticipants(useShallow((s) => c.members.map((id) => s.byId[id]).filter((p): p is Participant => !!p)))
  const sorted = [...members].sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'human' ? -1 : 1))
  const open = (id: string) => navigate(withRoute(getRoute(), { params: { [ROOM_PARAM]: null }, peek: { kind: 'agent', id }, threadId: null }), { replace: true })
  return (
    <section className="nx-edit__group" aria-label={t('room.members', { n: members.length })}>
      <h3 className="nx-edit__head"><IUsers aria-hidden />{t('room.members', { n: members.length })}</h3>
      <div className="nx-people">
        {sorted.map((p) => {
          const you = p.id === me
          const working = p.status === 'working' || p.status === 'thinking'
          const who = p.role ?? (p.kind === 'human' && !you ? t('convo.roleHuman') : null)
          const status = STATUS_KEY[p.status as keyof typeof STATUS_KEY]
          return (
            <button key={p.id} type="button" className="nx-person" disabled={you} onClick={() => open(p.id)}>
              <Avatar p={p} size={32} presence />
              <span className="nx-person__text">
                <b>{p.name}</b>
                <span>{[status ? t(status) : null, who].filter(Boolean).join(' · ')}</span>
              </span>
              {you
                ? <span className="nx-person__tag">{t('msg.you')}</span>
                : working && <span className="nx-person__tag" data-tone="live">{t('info.statusWorking')}</span>}
            </button>
          )
        })}
      </div>
    </section>
  )
}

function RoomSettings({ c }: { c: Conversation }) {
  const t = useT()
  const locale = useLocale()
  const [convening, setConvening] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const muted = isMuted(c)
  return (
    <div className="nx-edit">
      <section className="nx-edit__group" aria-label={t('room.thisRoom')}>
        <h3 className="nx-edit__head"><IHash aria-hidden />{t('room.thisRoom')}</h3>
        {c.kind === 'group' && (
          <EditableField
            label={t('room.name')}
            value={c.title}
            maxLength={MAX_GROUP_TITLE}
            onSave={(v) => (v ? optimistic(c.id, { title: v }, () => api.setTitle(c.id, v)) : Promise.reject(new Error(t('room.nameRequired'))))}
          />
        )}
        <EditableField
          label={t('room.topic')}
          value={c.topic ?? ''}
          placeholder={t('chat.topicPlaceholder')}
          multiline
          maxLength={MAX_TOPIC}
          onSave={(v) => optimistic(c.id, { topic: v || null }, () => api.setTopic(c.id, v || null))}
        />
        <div className="nx-rows">
          <ToggleRow
            label={t('room.pinned')}
            checked={!!c.pinned}
            onChange={async (v) => {
              await optimistic(c.id, { pinned: v }, () => api.togglePin(c.id, v))
              // The chat list orders pinned rooms by what the server says.
              await useConversations.getState().reload()
            }}
          />
          <ToggleRow
            label={t('room.muted')}
            hint={muted && c.mutedUntil ? t('convo.mutedUntil', { when: dateTime(c.mutedUntil, locale) }) : undefined}
            checked={muted}
            onChange={async (v) => {
              await api.setMute(c.id, v, null)
              await useConversations.getState().reload()
            }}
          />
          {c.projectName && (
            <div className="nx-row">
              <span className="nx-row__text"><span>{t('room.project')}</span></span>
              <span className="nx-chip" style={c.projectColor ? { background: c.projectColor, color: 'white' } : undefined}>{c.projectName}</span>
            </div>
          )}
        </div>
      </section>
      <Members c={c} />
      <div className="nx-edit__actions">
        {c.kind !== 'email' && (
          <button
            type="button"
            className="nx-btn nx-btn--outline nx-btn--block"
            disabled={convening}
            aria-busy={convening || undefined}
            onClick={async () => {
              setConvening(true)
              try {
                await api.startConvene(c.id, c.title || t('convene.sessionTitleFallback'))
                haptic('success')
                // In place of these settings, so Back returns to the room.
                navigate(href({ section: 'convene' }), { replace: true })
              } catch (e) {
                haptic('error')
                console.warn('[room] convene failed', e)
              } finally {
                setConvening(false)
              }
            }}
          >
            {convening ? <Spinner /> : <IConvene />}
            {convening ? t('mobchat.starting') : t('room.convene')}
          </button>
        )}
        {c.kind !== 'whisper' && (
          <button type="button" className="nx-btn nx-btn--danger nx-btn--block" onClick={() => setLeaving(true)}>
            <IExit />
            {t('room.leave')}
          </button>
        )}
      </div>
      <ConfirmDialog
        open={leaving}
        title={t('convo.leaveTitle', { title: c.title })}
        body={t('convo.leaveWarning')}
        action={t('room.leave')}
        busyLabel={t('convo.leaving')}
        onClose={() => setLeaving(false)}
        onConfirm={async () => {
          await api.leaveConversation(c.id)
          await useConversations.getState().reload()
          navigate(href({ section: 'chats' }), { replace: true })
        }}
      />
    </div>
  )
}

export function RoomDialog({ c }: { c: Conversation }) {
  const t = useT()
  const open = useRoute().search.has(ROOM_PARAM)
  // A second goBack before the first lands (a double click on the scrim)
  // would also leave the room.
  const closing = useRef(false)
  useEffect(() => { closing.current = false }, [open])
  const close = useCallback(() => {
    const r = getRoute()
    if (closing.current || !r.search.has(ROOM_PARAM)) return
    closing.current = true
    goBack(withRoute(r, { params: { [ROOM_PARAM]: null } }))
  }, [])
  return (
    <Dialog open={open} onClose={close} title={t('room.title', { room: c.title })}>
      <RoomSettings c={c} />
    </Dialog>
  )
}

export function RoomPanel({ convoId }: { convoId: string }) {
  const t = useT()
  const c = useConversations((s) => s.list.find((x) => x.id === convoId))
  if (!c) return null
  const title = t('room.title', { room: c.title })
  return (
    <aside className="nx-panel" aria-label={title}>
      <div className="nx-panel__bar">
        <h2>{title}</h2>
        <IconButton small label={t('common.close')} onClick={toggleRoomPanel}><IX /></IconButton>
      </div>
      <div className="nx-panel__body">
        <RoomSettings c={c} />
      </div>
    </aside>
  )
}
