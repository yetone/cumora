/**
 * One routine event opened in place of the Routines list (`?event=`): a
 * one-off, a series with no week to read, a finished routine, or one time of
 * a job. It shows when it fires (in the viewer's time zone), who it wakes and
 * where, and its controls: pause/resume, Run now, Edit, Delete, and its run
 * history. Edit opens the calendar's own editor in a dialog.
 */
import { useEffect, useState, type ReactNode, type SVGProps } from 'react'
import { api } from '@/api/client'
import { EventEditor } from '@/components/EventEditor'
import { useApp } from '@/stores/app'
import { useCalendar } from '@/stores/calendar'
import { useConversations } from '@/stores/conversations'
import { useParticipants } from '@/stores/participants'
import { useLocale, useT, type Locale } from '@/lib/i18n'
import { nextOccurrenceOnOrAfter } from '@/lib/recurrence'
import type { CalendarDispatch, CalendarEvent, RecurrenceRule } from '@/types'
import { dateFormatter } from '../format'
import { haptic } from '../haptics'
import { href, linkClick } from '../router'
import { Avatar } from '../ui/Avatar'
import { Dialog, Spinner, Switch } from '../ui/primitives'
import { IChat, ICheck, IHash, IMail, IPencil, IX } from '../ui/icons'
import { closeJob, JobBar } from './JobBar'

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

/** Weekday names through Intl; 2026-01-04 is a Sunday, so index = getDay(). */
export function weekdayName(index: number, locale: Locale): string {
  return dateFormatter(locale, { weekday: 'short' }).format(new Date(2026, 0, 4 + index))
}

export function describeRepeat(r: RecurrenceRule | null, t: T, locale: Locale): string {
  if (!r) return t('routines.repeat.none')
  let base = r.interval > 1 ? t(`routines.repeat.every.${r.freq}`, { n: r.interval }) : t(`routines.repeat.each.${r.freq}`)
  if (r.freq === 'weekly' && r.byweekday?.length) {
    // A plain separator from the catalogue: Intl.ListFormat puts a conjunction into
    // Korean ("월, 수 및 금") where a calendar writes "월, 수, 금".
    const days = r.byweekday.map((d) => weekdayName(d, locale)).join(t('routines.repeat.daySep'))
    base = t('routines.repeat.on', { base, days })
  }
  const parts = [base]
  if (r.until) parts.push(t('routines.repeat.until', { date: dateFormatter(locale, DATE).format(new Date(r.until)) }))
  if (r.count) parts.push(t('routines.repeat.count', { n: r.count }))
  return parts.join(' · ')
}

const sameDay = (a: Date, b: Date): boolean => a.toDateString() === b.toDateString()

/** "Sat, Oct 17, 2026, 9:00 – 10:30 AM" for the series' own start and end. */
function whenLabel(ev: CalendarEvent, locale: Locale): string {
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

/** Short zone name ("GMT+9", "PDT") so travellers know which clock they see. */
function zoneName(d: Date, locale: Locale): string {
  return dateFormatter(locale, { timeZoneName: 'short' }).formatToParts(d).find((p) => p.type === 'timeZoneName')?.value ?? ''
}

/** "10 minutes before · in the app", with the largest whole unit Intl can name. */
function describeReminder(ev: CalendarEvent, t: T, locale: Locale): string {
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

function Kv({ label, children }: { label: string; children: ReactNode }) {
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
function StatusRow({ ev }: { ev: CalendarEvent }) {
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

function DeleteButton({ ev, onDeleted }: { ev: CalendarEvent; onDeleted: () => void }) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <>
      <button
        type="button"
        className="nx-btn nx-btn--danger"
        disabled={busy}
        onClick={async () => {
          if (!window.confirm(t('routines.deleteConfirm', { title: ev.title || t('routines.untitled') }))) return
          setBusy(true)
          setError(null)
          try {
            await useCalendar.getState().remove(ev.id)
            haptic('success')
            onDeleted()
          } catch (e) {
            haptic('error')
            setError(errText(e))
            setBusy(false)
          }
        }}
      >
        {busy && <Spinner />}
        {t('common.delete')}
      </button>
      {error && <p className="nx-field__error" role="alert">{error}</p>}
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
function Runs({ ev, nonce }: { ev: CalendarEvent; nonce: number }) {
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
  const room = useConversations((s) => (ev.targetConversationId ? s.list.find((c) => c.id === ev.targetConversationId) : undefined))
  const [nonce, setNonce] = useState(0)
  const [editing, setEditing] = useState(false)
  const start = new Date(ev.startAt)
  // A one-shot's next time is its own start, already under "When".
  const next = ev.recurrence && ev.status === 'active' ? nextOccurrenceOnOrAfter(start, ev.recurrence, new Date()) : null
  const title = ev.title || t('routines.untitled')
  const closeEditor = () => {
    setEditing(false)
    // Deleted from inside the editor: nothing is left to show here.
    if (!useCalendar.getState().events.some((e) => e.id === ev.id)) closeJob('event', phone)
  }
  return (
    <div className="nx-job">
      <JobBar param="event" phone={phone} label={back} title={title}>
        <button type="button" className="nx-btn nx-btn--sm nx-btn--outline" onClick={() => setEditing(true)}>
          <IPencil />{t('routines.edit')}
        </button>
      </JobBar>
      <p className="nx-job__who">
        {assignee && <Avatar p={assignee} size={20} presence />}
        {[assignee?.name, t(`routines.state.${ev.status}`), ev.isPrivate ? t('routines.private') : null].filter(Boolean).join(' · ')}
      </p>
      {(ev.status === 'active' || ev.status === 'paused') && <StatusRow ev={ev} />}
      <div className="nx-rows">
        <Kv label={t('routines.when')}>
          {whenLabel(ev, locale)} <span className="nx-routine-kv__zone nx-mono">{zoneName(start, locale)}</span>
        </Kv>
        <Kv label={t('routines.repeats')}>{describeRepeat(ev.recurrence, t, locale)}</Kv>
        {next && <Kv label={t('routines.nextUp')}>{dateFormatter(locale, STAMP).format(next)}</Kv>}
        <Kv label={t('routines.reminder')}>{describeReminder(ev, t, locale)}</Kv>
        <Kv label={t('routines.visibility')}>{t(ev.isPrivate ? 'routines.visPrivate' : 'routines.visShared')}</Kv>
        <Kv label={t('routines.postsIn')}>
          {room ? (
            <a className="nx-routine-kv__link" href={href({ section: 'chats', id: room.id })} onClick={linkClick}>
              {room.kind === 'direct' ? <IChat /> : room.kind === 'email' ? <IMail /> : <IHash />}{room.title}
            </a>
          ) : t(ev.targetConversationId ? 'routines.postsInHidden' : 'routines.postsInDirect')}
        </Kv>
      </div>
      {ev.agentPrompt && (
        <>
          <h4 className="nx-group-label">{t('routines.prompt')}</h4>
          <p className="nx-job__prompt">{ev.agentPrompt}</p>
        </>
      )}
      {ev.description && (
        <>
          <h4 className="nx-group-label">{t('routines.notes')}</h4>
          <p className="nx-job__prompt">{ev.description}</p>
        </>
      )}
      <div className="nx-routine-event__actions">
        <RunNow ev={ev} onRan={() => setNonce((n) => n + 1)} />
        <DeleteButton ev={ev} onDeleted={() => closeJob('event', phone)} />
      </div>
      <Runs ev={ev} nonce={nonce} />
      <p className="nx-routine-event__meta">
        {t('routines.stamps', { created: dateFormatter(locale, DATE).format(new Date(ev.createdAt)), updated: dateFormatter(locale, DATE).format(new Date(ev.updatedAt)) })}
      </p>
      <Dialog open={editing} onClose={closeEditor} title={t('routines.editTitle')} wide>
        <div className="nx-routine-editor">
          <EventEditor event={ev} onClose={closeEditor} />
        </div>
      </Dialog>
    </div>
  )
}
