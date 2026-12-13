/**
 * Routines = agent tasks (calendar `agent_task` events) that post into this
 * room. Tasks that repeat show one row per job (`routines.ts` folds the events
 * an agent books for one work into one, whatever times and days they run on),
 * then the one-time tasks still to run, by start time. A row opens the event
 * that runs next; its switch pauses or resumes every event of the job, the
 * same as pausing them in Calendar.
 */
import { useEffect, useMemo, useState } from 'react'
import { useCalendar } from '@/stores/calendar'
import { useParticipants } from '@/stores/participants'
import { useLocale, useT, type Locale } from '@/lib/i18n'
import { nextOccurrenceOnOrAfter } from '@/lib/recurrence'
import type { CalendarEvent, Conversation } from '@/types'
import { clock, clockRange, dateFormatter, dateTime } from '../format'
import { href, linkClick } from '../router'
import { Avatar } from '../ui/Avatar'
import { Spinner, Switch } from '../ui/primitives'
import { IChevronRight, IClock, IRepeat } from '../ui/icons'
import { answered, dayPresetOf, familiesOf, postsInto, rhythmOf, scheduleOf, type Family } from './routines'
import { openFromPanel } from './RightPanel'

type T = ReturnType<typeof useT>

/** The active member that fires next, or null when every member is paused. */
function nextRun(events: CalendarEvent[]): { id: string; at: Date } | null {
  const now = new Date()
  let best: { id: string; at: Date } | null = null
  for (const e of events) {
    if (e.status !== 'active') continue
    const at = nextOccurrenceOnOrAfter(new Date(e.startAt), e.recurrence, now)
    if (at && (!best || at < best.at)) best = { id: e.id, at }
  }
  return best
}

/** A time of day on the viewer's clock. The Date constructor carries minutes past 59 into hours. */
const timeOfDay = (minute: number): Date => new Date(2000, 0, 1, 0, minute)

function stepLabel(minutes: number, t: T): string {
  if (minutes === 1440) return t('routines.onceADay')
  if (minutes % 60 !== 0) return t('routines.everyMinutes', { n: minutes })
  return minutes === 60 ? t('routines.everyHour') : t('routines.everyHours', { n: minutes / 60 })
}

/** How a day's times read: "Every 3 hours", "Every hour, 9:07 AM – 6:07 PM", "08:00, 14:00" or "5 times a day". */
function rhythmLabel(times: number[], t: T, locale: Locale): string {
  const r = rhythmOf(times)
  switch (r.kind) {
    case 'step': return stepLabel(r.minutes, t)
    case 'window': return t('routines.window', { step: stepLabel(r.minutes, t), range: clockRange(timeOfDay(r.from), timeOfDay(r.to), locale) })
    case 'times': return r.times.map((m) => clock(timeOfDay(m), locale)).join(', ')
    case 'count': return t('routines.timesADay', { n: r.n })
  }
}

/** "Weekdays", or the days by name when no preset has them. 2000-01-02 was a Sunday. */
function daysLabel(days: number[], t: T, locale: Locale): string {
  const preset = dayPresetOf(days)
  if (preset) return t(`routines.days.${preset}`)
  const name = dateFormatter(locale, { weekday: 'short' })
  return days.map((d) => name.format(new Date(2000, 0, 2 + d))).join(', ')
}

function caption(f: Family, next: Date | null, t: T, locale: Locale): string {
  const first = f.events[0]
  if (!first.recurrence) return dateTime(first.startAt, locale)
  const week = scheduleOf(f)
  const parts: string[] = []
  if (week) {
    if (!week.days) parts.push(t('routines.timesAWeek', { n: week.runs }))
    else {
      // "Every 3 hours" already says every day; a job named by its times needs its days.
      if (dayPresetOf(week.days) !== 'daily' || rhythmOf(week.times).kind === 'times') parts.push(daysLabel(week.days, t, locale))
      parts.push(rhythmLabel(week.times, t, locale))
    }
  }
  // One time every day already says when it runs next.
  if (next && !(week && week.times.length === 1 && week.runs === 7)) parts.push(t('routines.next', { time: dateTime(next.toISOString(), locale) }))
  const paused = f.events.filter((e) => e.status === 'paused').length
  if (paused > 0 && paused < f.events.length) parts.push(t('routines.paused', { n: paused }))
  return parts.join(' · ')
}

function RoutineRow({ f, face, phone }: { f: Family; face: boolean; phone: boolean }) {
  const t = useT()
  const locale = useLocale()
  const next = useMemo(() => nextRun(f.events), [f.events])
  const first = f.events[0]
  const assignee = useParticipants((s) => (face && first.assigneeId ? s.byId[first.assigneeId] : undefined))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const title = f.title || t('routines.untitled')
  const target = next?.id ?? first.id
  return (
    <div className="nx-row nx-routine" data-paused={!next || undefined}>
      <a
        className="nx-routine__open"
        href={href({ section: 'calendar', params: { event: target } })}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return
          e.preventDefault()
          openFromPanel({ kind: 'event', id: target }, phone)
        }}
      >
        {assignee ? <Avatar p={assignee} size={24} /> : first.recurrence ? <IRepeat /> : <IClock />}
        <span className="nx-row__text">
          <span className="nx-routine__title">{title}</span>
          <span className="nx-row__hint">{caption(f, next?.at ?? null, t, locale)}</span>
        </span>
      </a>
      {busy && <Spinner />}
      <Switch
        label={t('routines.active', { title })}
        checked={f.events.some((e) => e.status === 'active')}
        disabled={busy}
        onChange={async (on) => {
          setBusy(true)
          setError(null)
          try {
            await answered(f.events
              .filter((e) => e.status === (on ? 'paused' : 'active'))
              .map((e) => useCalendar.getState().update(e.id, { status: on ? 'active' : 'paused' })))
          } catch (e) {
            setError(e instanceof Error ? e.message : String(e))
          } finally {
            setBusy(false)
          }
        }}
      />
      <IChevronRight aria-hidden />
      {error && <p className="nx-field__error nx-routine__error" role="alert">{error}</p>}
    </div>
  )
}

export function RoutinesTab({ c, phone }: { c: Conversation; phone: boolean }) {
  const t = useT()
  const loaded = useCalendar((s) => s.loaded)
  const loading = useCalendar((s) => s.loading)
  const error = useCalendar((s) => s.error)
  const events = useCalendar((s) => s.events)
  useEffect(() => { if (!loaded && !loading && !error) void useCalendar.getState().load() }, [loaded, loading, error])
  const live = useMemo(() => events.filter((e) => e.kind === 'agent_task' && (e.status === 'active' || e.status === 'paused') && postsInto(e, c)), [events, c])
  const jobs = useMemo(() => familiesOf(live.filter((e) => e.recurrence)), [live])
  // The store keeps events by start time, so these come soonest first.
  const once = useMemo(() => live.filter((e) => !e.recurrence).map((e): Family => ({ id: e.id, title: e.title, events: [e] })), [live])
  if (!loaded && error) {
    return (
      <div className="nx-empty" role="alert">
        <b>{t('routines.loadFailed')}</b>
        <button type="button" className="nx-btn nx-btn--outline" onClick={() => void useCalendar.getState().reload()}>{t('routines.retry')}</button>
      </div>
    )
  }
  if (!loaded) return <div className="nx-center" aria-busy="true"><Spinner /></div>
  // Faces only tell jobs apart when more than one agent runs them.
  const face = new Set(live.map((e) => e.assigneeId)).size > 1
  return (
    <div className="nx-routines">
      {jobs.length === 0 && once.length === 0 && <div className="nx-empty">{t('routines.none')}</div>}
      {jobs.length > 0 && (
        <>
          {/* Alone, the jobs need no heading. */}
          {once.length > 0 && <h4 className="nx-group-label">{t('routines.repeating')}</h4>}
          <div className="nx-rows nx-routine-list">
            {jobs.map((f) => <RoutineRow key={f.id} f={f} face={face} phone={phone} />)}
          </div>
        </>
      )}
      {once.length > 0 && (
        <>
          <h4 className="nx-group-label">{t('routines.oneTime')}</h4>
          <div className="nx-rows nx-routine-list">
            {once.map((f) => <RoutineRow key={f.id} f={f} face={face} phone={phone} />)}
          </div>
        </>
      )}
      <a className="nx-btn nx-btn--outline nx-btn--block" href={href({ section: 'calendar' })} onClick={linkClick}>{t('routines.openCalendar')}</a>
    </div>
  )
}
