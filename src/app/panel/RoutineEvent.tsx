/**
 * One routine event opened in place of the Routines list (`?event=`): a
 * one-off, a series with no week to read, a finished routine, or one time of
 * a job. It shows when it fires (in the viewer's time zone), who it wakes and
 * where, and its controls: pause/resume, Run now, Delete, and its run
 * history. Its title and fields edit in place (`TitleEdit`, `EventRows`),
 * as they do in the Schedule's event detail.
 */
import { useContext, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode, type SVGProps } from 'react'
import { api } from '@/api/client'
import { useApp } from '@/stores/app'
import { useMe } from '@/stores/auth'
import { useCalendar } from '@/stores/calendar'
import { useConversations } from '@/stores/conversations'
import { useParticipants } from '@/stores/participants'
import { useLocale, useT, type Locale } from '@/lib/i18n'
import { nextOccurrenceOnOrAfter } from '@/lib/recurrence'
import { useIsMobile } from '@/lib/utils'
import type { CalendarDispatch, CalendarEvent } from '@/types'
import { dateFormatter, zoneName } from '../format'
import { haptic } from '../haptics'
import { href, linkClick, openPeek, useSelectedRoom } from '../router'
import { directRoomWith } from '../sections/agents/model'
import { draftOf, patchOf, type Draft } from '../sections/calendar/draft'
import {
  Field, KindField, NOTES_MAX, PeopleField, PrivacyField, PROMPT_MAX, ReminderFields, RepeatFields, RoomField, TITLE_MAX, WhenFields, type GroupProps,
} from '../sections/calendar/fields'
import { Avatar } from '../ui/Avatar'
import { IconButton, Spinner, Switch } from '../ui/primitives'
import { IChat, ICheck, IHash, IMail, IPencil, IX } from '../ui/icons'
import { ConfirmDialog } from '../chat/RoomDialogs'
import { closeJob, JobBar } from './JobBar'
import { describeRepeat } from './routines'
import { InPanel } from './state'

type T = ReturnType<typeof useT>

/** Dispatch rows shown; the server keeps up to 200 per event. */
const RUNS_SHOWN = 10
const DATE: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric' }
const STAMP: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }
const RUN_STATES = ['dispatched', 'skipped', 'failed', 'duplicate', 'pending'] as const
type RunState = (typeof RUN_STATES)[number]

const IPlay = (p: SVGProps<SVGSVGElement>) => (
  <svg fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24" aria-hidden {...p}>
    <path d="M8 5.5v13l10.5-6.5Z" />
  </svg>
)

export function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

const sameDay = (a: Date, b: Date): boolean => a.toDateString() === b.toDateString()

/** "Sat, Oct 17, 2026, 9:00 – 10:30 AM" for the series' own start and end. */
export function whenLabel(ev: CalendarEvent, locale: Locale): string {
  const start = new Date(ev.startAt)
  const end = ev.endAt ? new Date(ev.endAt) : null
  if (ev.allDay) {
    const f = dateFormatter(locale, { weekday: 'short', ...DATE })
    const last = end && end.getTime() > start.getTime() ? new Date(end.getTime() - 1) : start
    return sameDay(start, last) ? f.format(start) : f.formatRange(start, last)
  }
  const f = dateFormatter(locale, { ...STAMP, year: 'numeric' })
  return end && end.getTime() > start.getTime() ? f.formatRange(start, end) : f.format(start)
}

/** "10 minutes before · in the app", with the largest whole unit Intl can name. */
export function describeReminder(ev: CalendarEvent, t: T, locale: Locale): string {
  const m = ev.reminderMinutesBefore
  if (m == null || !ev.reminderChannel) return t('routines.reminder.none')
  const [n, unit] = m % 1440 === 0 ? [m / 1440, 'day'] as const : m % 60 === 0 ? [m / 60, 'hour'] as const : [m, 'minute'] as const
  const lead = m === 0
    ? t('routines.reminder.atStart')
    : t('routines.reminder.before', { dur: new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' }).format(n) })
  return `${lead} · ${t(`routines.channel.${ev.reminderChannel}`)}`
}

/** Dispatch status in words; a status the server adds later shows raw. */
function runLabel(status: string, t: T): string {
  return (RUN_STATES as readonly string[]).includes(status) ? t(`routines.run.${status as RunState}`) : status
}

/** Fires the event once now. Anything but a dispatch is a failure, shown
 *  under the button (its row wraps); success reads "Started" for a moment. */
export function RunNow({ ev, onRan }: { ev: CalendarEvent; onRan?: () => void }) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null)
  useEffect(() => {
    if (!note?.ok) return
    const timer = window.setTimeout(() => setNote(null), 2500)
    return () => window.clearTimeout(timer)
  }, [note])
  return (
    <>
      <button
        type="button"
        className="nx-btn nx-btn--outline"
        disabled={busy}
        aria-busy={busy || undefined}
        onClick={async () => {
          setBusy(true)
          setNote(null)
          try {
            const r = await useCalendar.getState().runNow(ev.id)
            const state = runLabel(r.status, t)
            haptic(r.status === 'dispatched' ? 'success' : 'error')
            setNote(r.status === 'dispatched'
              ? { ok: true, text: t('routines.started') }
              : { ok: false, text: t('routines.notStarted', { reason: r.error ? `${state}: ${r.error}` : state }) })
          } catch (e) {
            haptic('error')
            setNote({ ok: false, text: errText(e) })
          } finally {
            setBusy(false)
            onRan?.()
          }
        }}
      >
        {busy ? <Spinner /> : note?.ok ? <ICheck /> : <IPlay />}
        {note?.ok ? note.text : t('routines.runNow')}
      </button>
      {note && !note.ok && <p className="nx-field__error" role="alert">{note.text}</p>}
    </>
  )
}

export function Kv({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="nx-row nx-routine-kv">
      <span className="nx-routine-kv__label">{label}</span>
      <span className="nx-routine-kv__value">{children}</span>
    </div>
  )
}

/** Pause/resume. Optimistic: flips at once and rolls back if the server
 *  refuses. Only active and paused events get it: a finished or cancelled
 *  one has nothing left to resume. */
export function StatusRow({ ev }: { ev: CalendarEvent }) {
  const t = useT()
  const [on, setOn] = useState(ev.status === 'active')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => setOn(ev.status === 'active'), [ev.status])
  return (
    <div className="nx-rows">
      <div className="nx-row nx-routine-status">
        <span className="nx-row__text">
          <span>{t('routines.enabled')}</span>
          <span className="nx-row__hint">{t(on ? 'routines.enabledHint' : 'routines.pausedHint')}</span>
        </span>
        {busy && <Spinner />}
        <Switch
          label={t('routines.active', { title: ev.title || t('routines.untitled') })}
          checked={on}
          disabled={busy}
          onChange={async (v) => {
            setOn(v)
            setBusy(true)
            setError(null)
            try {
              await useCalendar.getState().update(ev.id, { status: v ? 'active' : 'paused' })
            } catch (e) {
              setOn(!v)
              setError(errText(e))
            } finally {
              setBusy(false)
            }
          }}
        />
      </div>
      {error && <p className="nx-field__error nx-routine-status__error" role="alert">{error}</p>}
    </div>
  )
}

export function DeleteButton({ ev, onDeleted }: { ev: CalendarEvent; onDeleted: () => void }) {
  const t = useT()
  const [asking, setAsking] = useState(false)
  return (
    <>
      <button type="button" className="nx-btn nx-btn--danger" onClick={() => setAsking(true)}>{t('common.delete')}</button>
      <ConfirmDialog
        open={asking}
        title={t('common.delete')}
        body={t('routines.deleteConfirm', { title: ev.title || t('routines.untitled') })}
        action={t('common.delete')}
        onClose={() => setAsking(false)}
        onConfirm={async () => {
          await useCalendar.getState().remove(ev.id)
          onDeleted()
        }}
      />
    </>
  )
}

/** A click opens the editor unless it lands on a link or a button, or ends a text selection. */
const opensEditor = (e: ReactMouseEvent): boolean =>
  !(e.target as Element).closest('a, button') && window.getSelection()?.type !== 'Range'

/** One part of `ev` edited in place: the viewer's changes laid over the
 *  event as the store holds it now, so a field changed elsewhere meanwhile
 *  shows the new value. Saving sends only the fields the changes touch
 *  (draft.ts `patchOf`). */
function useFieldEdit(ev: CalendarEvent) {
  const t = useT()
  const [edit, setEdit] = useState<Partial<Draft> | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // A blur that lands after a save or Escape closed the editor must not save again.
  const live = useRef(false)
  const pending = useRef(false)
  const base = useMemo(() => draftOf(ev, undefined, new Date()), [ev])
  const d: Draft = { ...base, ...edit }
  const close = () => {
    live.current = false
    setEdit(null)
    setError(null)
  }
  const save = async () => {
    if (!live.current || pending.current) return
    const out = patchOf(d, base, ev)
    if ('problem' in out) {
      haptic('error')
      setError(t(out.problem))
      return
    }
    // The server refuses a patch with nothing in it.
    if (Object.keys(out.patch).length === 0) {
      close()
      return
    }
    pending.current = true
    setBusy(true)
    setError(null)
    try {
      await useCalendar.getState().update(ev.id, out.patch)
      haptic('success')
      close()
    } catch (e) {
      haptic('error')
      setError(errText(e))
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  const start = () => {
    live.current = true
    setEdit({})
  }
  const set = (patch: Partial<Draft>) => setEdit((x) => ({ ...x, ...patch }))
  return { open: edit !== null, d, set, start, close, save, busy, error }
}

/** A row of an event's fields that turns into its controls in place. A click
 *  on the row or its pencil opens them; Save, Cancel and Escape close them. */
function EditRow({ ev, label, value, aside, heading = true, children }: {
  ev: CalendarEvent
  label: string
  value: ReactNode
  /** Beside the label while editing, as the zone sits beside "When". */
  aside?: ReactNode
  /** Off when the group's first control says the same ("Repeat" over a Repeat switch). */
  heading?: boolean
  children: (g: GroupProps) => ReactNode
}) {
  const t = useT()
  const f = useFieldEdit(ev)
  const row = useRef<HTMLDivElement>(null)
  const form = useRef<HTMLFormElement>(null)
  // Closing hands focus back to the row's pencil, where the keyboard left off.
  const refocus = useRef(false)
  useEffect(() => {
    if (f.open) {
      form.current?.focus({ preventScroll: true })
      form.current?.scrollIntoView({ block: 'nearest' })
    } else if (refocus.current) {
      refocus.current = false
      row.current?.querySelector<HTMLButtonElement>('.nx-edit-pencil')?.focus()
    }
  }, [f.open])
  const close = () => {
    refocus.current = true
    f.close()
  }

  if (!f.open) {
    return (
      <div
        ref={row}
        className="nx-row nx-routine-kv nx-kv-edit nx-editable"
        onClick={(e) => { if (opensEditor(e)) f.start() }}
      >
        <span className="nx-routine-kv__label">{label}</span>
        <span className="nx-routine-kv__value">{value}</span>
        <IconButton small className="nx-edit-pencil" label={t('routines.editField', { field: label })} onClick={f.start}>
          <IPencil />
        </IconButton>
      </div>
    )
  }
  return (
    <form
      ref={form}
      className="nx-kv-form"
      tabIndex={-1}
      aria-label={label}
      noValidate
      onSubmit={(e) => {
        e.preventDefault()
        refocus.current = true
        void f.save()
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return
        e.preventDefault()
        e.stopPropagation()
        close()
      }}
    >
      {heading && <span className="nx-kv-form__head"><span className="nx-routine-kv__label">{label}</span>{aside}</span>}
      {children({ d: f.d, set: f.set })}
      {f.error && <p className="nx-field__error" role="alert">{f.error}</p>}
      <div className="nx-kv-form__actions">
        <button type="button" className="nx-btn nx-btn--sm" onClick={close}>{t('common.cancel')}</button>
        <button type="submit" className="nx-btn nx-btn--sm nx-btn--primary" disabled={f.busy} aria-busy={f.busy || undefined}>
          {f.busy && <Spinner />}{t('common.save')}
        </button>
      </div>
    </form>
  )
}

/** Its buttons act without taking focus, so the box's blur does not save first. */
const keepFocus = (e: ReactMouseEvent) => e.preventDefault()

/** The prompt or the notes, as text that turns into a text box in place.
 *  Leaving the box for another part of the app saves it, so a click
 *  elsewhere keeps what was typed; switching windows does not, and Escape
 *  or Cancel puts the text back. */
function TextEdit({ ev, field, label, empty, max }: {
  ev: CalendarEvent
  field: 'agentPrompt' | 'description'
  label: string
  /** What the text reads while the event has none. */
  empty: string
  max: number
}) {
  const t = useT()
  const f = useFieldEdit(ev)
  const text = ev[field] ?? ''
  const value = f.d[field]
  return (
    <section className="nx-text-edit nx-editable">
      <div className="nx-text-edit__head">
        <h3 className="nx-group-label">{label}</h3>
        {!f.open && (
          <IconButton small className="nx-edit-pencil" label={t('routines.editField', { field: label })} onClick={f.start}>
            <IPencil />
          </IconButton>
        )}
      </div>
      {f.open ? (
        <>
          <textarea
            className="nx-input"
            aria-label={label}
            autoFocus
            rows={Math.min(12, Math.max(3, value.split('\n').length + 1))}
            maxLength={max}
            value={value}
            onFocus={(e) => e.currentTarget.setSelectionRange(value.length, value.length)}
            onChange={(e) => f.set(field === 'agentPrompt' ? { agentPrompt: e.target.value } : { description: e.target.value })}
            onBlur={(e) => { if (document.hasFocus() && !e.currentTarget.parentElement?.contains(e.relatedTarget)) void f.save() }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                e.stopPropagation()
                f.close()
              } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void f.save()
              }
            }}
          />
          {f.error && <p className="nx-field__error" role="alert">{f.error}</p>}
          <div className="nx-kv-form__actions">
            <button type="button" className="nx-btn nx-btn--sm" onMouseDown={keepFocus} onClick={f.close}>{t('common.cancel')}</button>
            <button type="button" className="nx-btn nx-btn--sm nx-btn--primary" onMouseDown={keepFocus} disabled={f.busy} aria-busy={f.busy || undefined} onClick={() => void f.save()}>
              {f.busy && <Spinner />}{t('common.save')}
            </button>
          </div>
        </>
      ) : (
        <div className="nx-text-edit__show" data-empty={!text || undefined} onClick={(e) => { if (opensEditor(e)) f.start() }}>{text || empty}</div>
      )}
    </section>
  )
}

/** The event's title as a heading that turns into a text field in place.
 *  Enter or leaving the field for another part of the app saves it, Escape
 *  puts it back, and an emptied title goes back to the old one. */
export function TitleEdit({ ev, level, untitled }: { ev: CalendarEvent; level: 2 | 3; untitled: string }) {
  const t = useT()
  const f = useFieldEdit(ev)
  const Heading = level === 2 ? 'h2' : 'h3'
  if (!f.open) {
    return (
      <div className="nx-title-edit nx-editable" onClick={(e) => { if (opensEditor(e)) f.start() }}>
        <Heading className="nx-title-edit__show">{ev.title || untitled}</Heading>
        <IconButton small className="nx-edit-pencil" label={t('routines.editField', { field: t('event.titleLabel') })} onClick={f.start}>
          <IPencil />
        </IconButton>
      </div>
    )
  }
  return (
    <div className="nx-title-edit" data-editing>
      <Heading>
        <input
          className="nx-title-edit__input"
          aria-label={t('event.titleLabel')}
          autoFocus
          maxLength={TITLE_MAX}
          value={f.d.title}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => f.set({ title: e.target.value })}
          onBlur={() => {
            if (!document.hasFocus()) return
            if (f.d.title.trim()) void f.save()
            else f.close()
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              e.currentTarget.blur()
            } else if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              f.close()
            }
          }}
        />
      </Heading>
      {f.error && <span className="nx-field__error nx-title-edit__error" role="alert">{f.error}</span>}
    </div>
  )
}

/** An event's fields, each editable in place: when it runs, how it repeats,
 *  its next run, the reminder, who sees it, its kind, who runs it and where
 *  it posts, then its prompt and notes. */
export function EventRows({ ev }: { ev: CalendarEvent }) {
  const t = useT()
  const locale = useLocale()
  const phone = useIsMobile()
  const me = useMe()
  const selected = useSelectedRoom()
  const inRoom = useContext(InPanel)
  const assignee = useParticipants((s) => (ev.assigneeId ? s.byId[ev.assigneeId] : undefined))
  const assigneeRoom = useConversations((s) => (assignee && me ? directRoomWith(s.list, me, assignee.id) : null))
  const room = useConversations((s) => (ev.targetConversationId ? s.list.find((c) => c.id === ev.targetConversationId) : undefined))
  const start = new Date(ev.startAt)
  const agent = ev.kind === 'agent_task'
  // A one-shot's next time is its own start, already under "When".
  const next = ev.recurrence && ev.status === 'active' ? nextOccurrenceOnOrAfter(start, ev.recurrence, new Date()) : null
  const zone = <span className="nx-routine-kv__zone nx-mono">{zoneName(start, locale)}</span>
  return (
    <>
      <div className="nx-rows">
        <EditRow ev={ev} label={t('routines.when')} value={<>{whenLabel(ev, locale)} {zone}</>} aside={zone}>
          {(g) => <WhenFields {...g} />}
        </EditRow>
        <EditRow ev={ev} label={t('routines.repeats')} value={describeRepeat(ev.recurrence, start, t, locale)} heading={false}>
          {(g) => <RepeatFields {...g} was={ev} />}
        </EditRow>
        {next && <Kv label={t('routines.nextUp')}>{dateFormatter(locale, STAMP).format(next)}</Kv>}
        <EditRow ev={ev} label={t('routines.reminder')} value={describeReminder(ev, t, locale)} heading={false}>
          {(g) => <ReminderFields {...g} zeroLead={ev.reminderMinutesBefore === 0 && !!ev.reminderChannel} />}
        </EditRow>
        <EditRow ev={ev} label={t('routines.visibility')} value={t(ev.isPrivate ? 'routines.visPrivate' : 'routines.visShared')}>
          {(g) => <PrivacyField {...g} />}
        </EditRow>
      </div>
      <div className="nx-rows">
        <EditRow ev={ev} label={t('event.kindLabel')} value={t(agent ? 'calendar.agentTask' : 'calendar.personal')}>
          {(g) => (
            <>
              <KindField {...g} />
              {!agent && g.d.kind === 'agent_task' && (
                <>
                  <Field label={t('event.assignToLabel')}><PeopleField {...g} /></Field>
                  <Field label={t('event.postInLabel')}><RoomField {...g} /></Field>
                </>
              )}
            </>
          )}
        </EditRow>
        {agent && (
          <EditRow
            ev={ev}
            label={t('calendar.assignee')}
            value={!assignee ? t('calendar.nobody') : inRoom || phone ? (
              <button type="button" className="nx-routine-kv__link" onClick={() => openPeek({ kind: 'agent', id: assignee.id })}>
                <Avatar p={assignee} size={20} presence={assignee.kind === 'agent'} />{assignee.name}
              </button>
            ) : assignee.kind === 'agent' ? (
              <a
                className="nx-routine-kv__link"
                href={href({ section: 'chats', id: assigneeRoom ?? selected, stack: [{ kind: 'agent', id: assignee.id }] })}
                onClick={linkClick}
              >
                <Avatar p={assignee} size={20} presence />{assignee.name}
              </a>
            ) : (
              <span className="nx-routine-kv__link"><Avatar p={assignee} size={20} />{assignee.name}</span>
            )}
          >
            {(g) => <PeopleField {...g} />}
          </EditRow>
        )}
        {agent && (
          <EditRow
            ev={ev}
            label={t('routines.postsIn')}
            value={room ? (
              <a className="nx-routine-kv__link" href={href({ section: 'chats', id: room.id })} onClick={linkClick}>
                {room.kind === 'direct' ? <IChat /> : room.kind === 'email' ? <IMail /> : <IHash />}{room.title}
              </a>
            ) : t(ev.targetConversationId ? 'routines.postsInHidden' : 'routines.postsInDirect')}
          >
            {(g) => <RoomField {...g} />}
          </EditRow>
        )}
      </div>
      {agent && <TextEdit ev={ev} field="agentPrompt" label={t('routines.prompt')} empty={t('routines.addPrompt')} max={PROMPT_MAX} />}
      <TextEdit ev={ev} field="description" label={t('routines.notes')} empty={t('routines.addNotes')} max={NOTES_MAX} />
    </>
  )
}

function RunRow({ d }: { d: CalendarDispatch }) {
  const t = useT()
  const locale = useLocale()
  const messageId = d.messageId
  return (
    <li className="nx-routine-run" data-status={d.status}>
      <span className="nx-routine-run__icon" aria-hidden>
        {d.status === 'dispatched' ? <ICheck /> : d.status === 'failed' ? <IX /> : d.status === 'pending' ? <Spinner /> : <span className="nx-routine-run__dot" />}
      </span>
      <span className="nx-routine-run__text">
        <span>{runLabel(d.status, t)}</span>
        <time className="nx-routine-run__time nx-mono" dateTime={d.scheduledFor}>{dateFormatter(locale, STAMP).format(new Date(d.scheduledFor))}</time>
        {d.error && <span className="nx-routine-run__err">{d.error}</span>}
      </span>
      {d.conversationId && messageId && (
        <a
          className="nx-btn nx-btn--sm"
          href={href({ section: 'chats', id: d.conversationId })}
          onClick={(e) => {
            linkClick(e)
            // The room's message list consumes the jump once its transcript is mounted.
            if (e.defaultPrevented) useApp.setState({ pendingJumpMessageId: messageId })
          }}
        >{t('routines.openMessage')}</a>
      )}
    </li>
  )
}

/** Dispatch history. Refetches when the scheduler fires (`lastFiredAt`
 *  moves) or after Run now, which leaves `lastFiredAt` alone. A refresh
 *  keeps the rows and spins next to the heading. */
export function Runs({ ev, nonce }: { ev: CalendarEvent; nonce: number }) {
  const t = useT()
  const [list, setList] = useState<CalendarDispatch[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(true)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let live = true
    setBusy(true)
    api.listCalendarDispatches(ev.id)
      .then((r) => {
        if (!live) return
        setList(r.dispatches.slice(0, RUNS_SHOWN))
        setError(null)
      })
      .catch((e) => { if (live) setError(errText(e)) })
      .finally(() => { if (live) setBusy(false) })
    return () => { live = false }
  }, [ev.id, ev.lastFiredAt, nonce, attempt])
  return (
    <section className="nx-routine-runs" aria-busy={busy || undefined}>
      <h4 className="nx-group-label nx-routine-runs__head">{t('routines.runs')}{busy && list && <Spinner />}</h4>
      {error ? (
        <div className="nx-routine-runs__error" role="alert">
          <span>{t('routines.runsFailed')}</span>
          <button type="button" className="nx-btn nx-btn--sm nx-btn--outline" disabled={busy} onClick={() => setAttempt((n) => n + 1)}>
            {busy && <Spinner />}{t('routines.retry')}
          </button>
        </div>
      ) : list === null ? (
        <div className="nx-routine-runs__wait"><Spinner /></div>
      ) : list.length === 0 ? (
        <p className="nx-routine-runs__none">{t('routines.runsNone')}</p>
      ) : (
        <ol className="nx-routine-runs__list">{list.map((d) => <RunRow key={d.id} d={d} />)}</ol>
      )}
    </section>
  )
}

/** `back` names where the bar's Back leads: the job this time belongs to, or the list. */
export function EventView({ ev, phone, back }: { ev: CalendarEvent; phone: boolean; back: string }) {
  const t = useT()
  const locale = useLocale()
  const assignee = useParticipants((s) => (ev.assigneeId ? s.byId[ev.assigneeId] : undefined))
  const [nonce, setNonce] = useState(0)
  return (
    <div className="nx-job">
      <JobBar param="event" phone={phone} label={back}>
        <TitleEdit ev={ev} level={3} untitled={t('routines.untitled')} />
      </JobBar>
      <p className="nx-job__who">
        {assignee && <Avatar p={assignee} size={20} presence />}
        {[assignee?.name, t(`routines.state.${ev.status}`), ev.isPrivate ? t('routines.private') : null].filter(Boolean).join(' · ')}
      </p>
      {(ev.status === 'active' || ev.status === 'paused') && <StatusRow ev={ev} />}
      <EventRows ev={ev} />
      <div className="nx-routine-event__actions">
        <RunNow ev={ev} onRan={() => setNonce((n) => n + 1)} />
        <DeleteButton ev={ev} onDeleted={() => closeJob('event', phone)} />
      </div>
      <Runs ev={ev} nonce={nonce} />
      <p className="nx-routine-event__meta">
        {t('routines.stamps', { created: dateFormatter(locale, DATE).format(new Date(ev.createdAt)), updated: dateFormatter(locale, DATE).format(new Date(ev.updatedAt)) })}
      </p>
    </div>
  )
}
