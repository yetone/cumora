/**
 * The room panel's Details tab: conversation-scoped settings (group name,
 * topic, pinned, muted, project), Start a live session (hidden for email and
 * human-only 1:1 DMs), and Leave room (groups and email).
 */
import { useEffect, useRef, useState, type RefObject } from 'react'
import { api } from '@/api/client'
import { isMuted } from '@/lib/conversationRow'
import { useLocale, useT } from '@/lib/i18n'
import { useConversations } from '@/stores/conversations'
import { useParticipants } from '@/stores/participants'
import type { Conversation } from '@/types'
import { dateTime } from '../format'
import { haptic } from '../haptics'
import { CONVENE_ROOM, ROOM_SHEET, getRoute, href, navigate } from '../router'
import { Spinner, Switch } from '../ui/primitives'
import { ICheck, IConvene, IExit } from '../ui/icons'
import { ConfirmDialog } from '../chat/RoomDialogs'
import { MAX_GROUP_TITLE } from '../chat/Sidebar'
import { isHumanDirect } from './tabs'

const MAX_TOPIC = 200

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
 *  edit never blocks the rest of the panel. Esc puts the saved value back
 *  without closing a floating popup or phone sheet. */
function EditableField({ label, value, multiline, placeholder, maxLength, inputRef, onSave }: {
  label: string
  value: string
  multiline?: boolean
  placeholder?: string
  maxLength: number
  inputRef?: RefObject<HTMLTextAreaElement>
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
        // Leaves the floating panel or phone sheet open: Esc here only drops the edit.
        e.preventDefault()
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
        ? <textarea ref={inputRef} {...common} rows={2} onChange={(e) => setDraft(e.target.value)} />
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

export function DetailsTab({ c, focusTopic = 0 }: { c: Conversation; focusTopic?: number }) {
  const t = useT()
  const locale = useLocale()
  const [convening, setConvening] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const topicRef = useRef<HTMLTextAreaElement>(null)
  const muted = isMuted(c)
  const humanDirect = useParticipants((s) => isHumanDirect(c, s.byId))
  const canConvene = c.kind !== 'email' && !humanDirect
  const canLeave = c.kind === 'group' || c.kind === 'email'

  useEffect(() => {
    if (focusTopic > 0) topicRef.current?.focus()
  }, [focusTopic])

  return (
    <div className="nx-details">
      <section className="nx-details__group" aria-label={t('room.thisRoom')}>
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
          inputRef={topicRef}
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
      {(canConvene || canLeave) && (
        <div className="nx-details__actions">
          {canConvene && (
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
                  // Replace the phone's ?room sheet entry so Back returns to the room.
                  const r = getRoute()
                  if (r.section === 'chats' && r.id === c.id) {
                    navigate(href({ section: 'convene', params: { [CONVENE_ROOM]: c.id } }), { replace: r.search.has(ROOM_SHEET) })
                  }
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
          {canLeave && (
            <button type="button" className="nx-btn nx-btn--danger nx-btn--block" onClick={() => setLeaving(true)}>
              <IExit />
              {t('room.leave')}
            </button>
          )}
        </div>
      )}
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
