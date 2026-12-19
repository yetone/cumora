/**
 * Routines = agent tasks (calendar `agent_task` events) that post into this
 * room. Tasks that repeat show one row per job (`routines.ts` folds the events
 * an agent books for one work into one, whatever times and days they run on);
 * one-time tasks still to run follow by start time, then the ones that
 * finished lately. A job opens in place (`?routine=`) with Run now, its days
 * and times as two picks, each time and its prompt; a time, a one-time task
 * and a finished one open as the event itself (`?event=`, RoutineEvent.tsx).
 * Pausing here is the same as pausing it in Calendar.
 */
import { useEffect, useMemo, useState } from 'react'
import { useCalendar } from '@/stores/calendar'
import { useParticipants } from '@/stores/participants'
import { useLocale, useT, type Locale } from '@/lib/i18n'
import { nextOccurrenceOnOrAfter } from '@/lib/recurrence'
import type { CalendarEvent, Conversation } from '@/types'
import { clock, clockRange, dateTime } from '../format'
import { haptic } from '../haptics'
import { getRoute, href, linkClick, navigate, useRoute, withRoute } from '../router'
import { Avatar } from '../ui/Avatar'
import { Spinner, Switch } from '../ui/primitives'
import { IChevronRight, IClock, IRepeat } from '../ui/icons'
import { JobBar } from './JobBar'
import { errText, EventView, RunNow } from './RoutineEvent'
import {
  answered, applyPlan, DAY_PRESETS, describeRepeat, dayPresetOf, daysOf, familiesOf, minuteOf, nextExpiry, planFor, postsInto, RECENT_MS, recentOf, rhythmOf, runDays, scheduleOf,
  TIME_PRESETS, timePresetOf, timesFor, weekdayName, type DayPreset, type Family, type Plan, type Ran, type Schedule, type TimePreset,
} from './routines'

type T = ReturnType<typeof useT>

const DAY_KEYS = Object.keys(DAY_PRESETS) as DayPreset[]

/** The active member that fires next, or null when every member is paused. */
export function nextRun(events: CalendarEvent[]): { id: string; at: Date } | null {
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
    case 'times': return r.times.map((m) => clock(timeOfDay(m), locale)).join(t('routines.repeat.daySep'))
    case 'count': return t('routines.timesADay', { n: r.n })
  }
}

/** "Weekdays", or the days by name when no preset has them. */
function daysLabel(days: number[], t: T, locale: Locale): string {
  const preset = dayPresetOf(days)
  if (preset) return t(`routines.days.${preset}`)
  return t('routines.repeat.on', { base: t('routines.repeat.each.weekly'), days: days.map((d) => weekdayName(d, locale)).join(t('routines.repeat.daySep')) })
}

export function caption(f: Family, next: Date | null, t: T, locale: Locale): string {
  const first = f.events[0]
  if (!first.recurrence) return dateTime(first.startAt, locale)
  const week = scheduleOf(f)
  // No week to read: every N days or weeks, monthly, yearly.
  if (!week) return `${describeRepeat(first.recurrence, new Date(first.startAt), t, locale)} · ${clock(new Date(first.startAt), locale)}`
  const parts: string[] = []
  if (!week.days) parts.push(t('routines.timesAWeek', { n: week.runs }))
  else {
    // "Every 3 hours" already says every day; a job named by its times needs its days.
    if (dayPresetOf(week.days) !== 'daily' || rhythmOf(week.times).kind === 'times') parts.push(daysLabel(week.days, t, locale))
    parts.push(rhythmLabel(week.times, t, locale))
  }
  // One time every day already says when it runs next.
  if (next && !(week.times.length === 1 && week.runs === 7)) parts.push(t('routines.next', { time: dateTime(next.toISOString(), locale) }))
  const paused = f.events.filter((e) => e.status === 'paused').length
  if (paused > 0 && paused < f.events.length) parts.push(t('routines.paused', { n: paused }))
  return parts.join(' · ')
}

/** The route with a job or an event opened in place of the list. A phone's links replace their entry (JobBar.tsx). */
const openHref = (params: Record<string, string>): string => withRoute(getRoute(), { params })

/** The part of a row that opens it: who runs it (or whether it repeats), its title and one line about when. */
function RowLink({ to, e, face, title, hint, phone }: { to: string; e: CalendarEvent; face: boolean; title: string; hint: string; phone: boolean }) {
  const t = useT()
  const assignee = useParticipants((s) => (face && e.assigneeId ? s.byId[e.assigneeId] : undefined))
  return (
    <a className="nx-routine__open" href={to} onClick={(ev) => linkClick(ev, { replace: phone })}>
      {assignee ? <Avatar p={assignee} size={24} /> : e.recurrence ? <IRepeat /> : <IClock />}
      <span className="nx-row__text">
        <span className="nx-routine__title">{title || t('routines.untitled')}</span>
        <span className="nx-row__hint">{hint}</span>
      </span>
    </a>
  )
}

/** A row's switch (pausing or resuming every event it stands for) and
 *  chevron; a failed toggle wraps its error under the row. */
export function RowEnd({ events, label, chevron = true }: { events: CalendarEvent[]; label: string; chevron?: boolean }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  return (
    <>
      {busy && <Spinner />}
      <Switch
        label={label}
        checked={events.some((e) => e.status === 'active')}
        disabled={busy}
        onChange={async (on) => {
          setBusy(true)
          setError(null)
          try {
            await answered(events
              .filter((e) => e.status === (on ? 'paused' : 'active'))
              .map((e) => useCalendar.getState().update(e.id, { status: on ? 'active' : 'paused' })))
          } catch (e) {
            setError(errText(e))
          } finally {
            setBusy(false)
          }
        }}
      />
      {chevron && <IChevronRight aria-hidden />}
      {error && <p className="nx-field__error nx-routine__error" role="alert">{error}</p>}
    </>
  )
}

function FamilyRow({ f, face, phone }: { f: Family; face: boolean; phone: boolean }) {
  const t = useT()
  const locale = useLocale()
  const next = useMemo(() => nextRun(f.events), [f.events])
  // A job with a week to show opens as the job; any other routine opens as the event it is.
  const to = openHref(scheduleOf(f) ? { routine: f.id } : { event: f.id })
  return (
    <div className="nx-row nx-routine" data-paused={!next || undefined}>
      <RowLink to={to} e={f.events[0]} face={face} title={f.title} hint={caption(f, next?.at ?? null, t, locale)} phone={phone} />
      <RowEnd events={f.events} label={t('routines.active', { title: f.title || t('routines.untitled') })} />
    </div>
  )
}

/** A routine that finished: nothing is left to pause, so it only opens. */
function DoneRow({ e, face, phone }: { e: Ran; face: boolean; phone: boolean }) {
  const locale = useLocale()
  return (
    <div className="nx-row nx-routine" data-paused>
      <RowLink to={openHref({ event: e.id })} e={e} face={face} title={e.title} hint={dateTime(e.lastFiredAt, locale)} phone={phone} />
      <IChevronRight aria-hidden />
    </div>
  )
}

export function TimeRow({ e, next, phone }: { e: CalendarEvent; next: boolean; phone: boolean }) {
  const t = useT()
  const locale = useLocale()
  const days = daysOf(e)
  return (
    <div className="nx-row nx-routine" data-paused={e.status !== 'active' || undefined}>
      <a className="nx-routine__open" href={openHref({ event: e.id })} onClick={(ev) => linkClick(ev, { replace: phone })}>
        <span>
          {/* A time that runs every day needs no words before it. */}
          {days && days.length < 7 && `${daysLabel(days, t, locale)} · `}
          <span className="nx-mono">{clock(timeOfDay(minuteOf(e)), locale)}</span>
        </span>
        <span className="nx-routine__state">{next ? t('routines.nextUp') : ''}</span>
      </a>
      <RowEnd events={[e]} label={t('routines.active', { title: e.title || t('routines.untitled') })} />
    </div>
  )
}

/** The job's days and times as two picks: choose, see the schedule the choice
 *  makes and what it books, apply. A time already booked stays with its run
 *  history. Days or times no pick has (an agent booked them) read "Custom"
 *  until one is chosen; the times below list them. `param` is the query
 *  parameter that names the open job. */
export function Presets({ f, week, param }: { f: Family; week: Schedule; param: 'routine' | 'job' }) {
  const t = useT()
  const locale = useLocale()
  const dayNow = dayPresetOf(week.days)
  const timeNow = timePresetOf(week.times)
  const [dayPick, setDayPick] = useState<DayPreset | null>(null)
  const [timePick, setTimePick] = useState<TimePreset | null>(null)
  // The plan being applied. The job changes under it step by step, and the view keeps showing what was asked.
  const [applying, setApplying] = useState<Plan | null>(null)
  const [error, setError] = useState<string | null>(null)
  const busy = applying !== null
  // A pick sets the same days for every time. Times that run on different days take every day the job runs on.
  const wantDays = dayPick ? DAY_PRESETS[dayPick] : week.days ?? runDays(f)
  // The earliest time anchors the rest, so the job keeps its minute of the hour.
  const wantTimes = timePick ? timesFor(week.times[0], timePick) : week.times
  const plan = applying ?? (dayPick || timePick ? planFor(f, wantTimes, wantDays) : null)

  const apply = async () => {
    if (!plan) return
    setApplying(plan)
    setError(null)
    try {
      await applyPlan(f, plan, wantDays, useCalendar.getState(), new Date(), (stays) => {
        // The URL names one member of the job. Before that one goes, it names one that stays, or this view would close with it.
        const route = getRoute()
        if (stays && plan.drop.some((e) => e.id === route.search.get(param))) navigate(withRoute(route, { params: { [param]: stays.id } }), { replace: true })
      })
      haptic('success')
      setDayPick(null)
      setTimePick(null)
    } catch (e) {
      haptic('error')
      setError(errText(e))
    } finally {
      setApplying(null)
    }
  }

  return (
    <div className="nx-rows">
      <div className="nx-row nx-job__pick">
        <span className="nx-row__text">{t('routines.days')}</span>
        <select
          className="nx-input nx-job__select"
          aria-label={t('routines.days')}
          value={dayPick ?? dayNow ?? ''}
          disabled={busy}
          onChange={(ev) => {
            const p = DAY_KEYS.find((k) => k === ev.target.value)
            setDayPick(p && p !== dayNow ? p : null)
            setError(null)
          }}
        >
          {dayNow === null && <option value="" disabled>{t('routines.custom')}</option>}
          {DAY_KEYS.map((k) => <option key={k} value={k}>{t(`routines.days.${k}`)}</option>)}
        </select>
      </div>
      <div className="nx-row nx-job__pick">
        <span className="nx-row__text">{t('routines.repeats')}</span>
        <select
          className="nx-input nx-job__select"
          aria-label={t('routines.repeats')}
          value={String(timePick ?? timeNow ?? '')}
          disabled={busy}
          onChange={(ev) => {
            const p = TIME_PRESETS.find((k) => String(k) === ev.target.value)
            setTimePick(p && p !== timeNow ? p : null)
            setError(null)
          }}
        >
          {timeNow === null && <option value="" disabled>{t('routines.custom')}</option>}
          {TIME_PRESETS.map((p) => <option key={p} value={p}>{p === 'business' ? t('routines.business') : stepLabel(p * 60, t)}</option>)}
        </select>
      </div>
      {plan && (
        <div className="nx-job__plan">
          <p>{daysLabel(wantDays, t, locale)}</p>
          <p className="nx-mono">{wantTimes.map((m) => clock(timeOfDay(m), locale)).join('  ')}</p>
          <p className="nx-row__hint">{t('routines.plan', { add: plan.add.length, drop: plan.drop.length, change: plan.retime.length })}</p>
          {error && <p className="nx-field__error" role="alert">{error}</p>}
          <div className="nx-job__actions">
            <button type="button" className="nx-btn nx-btn--sm" disabled={busy} onClick={() => { setDayPick(null); setTimePick(null) }}>{t('common.cancel')}</button>
            <button type="button" className="nx-btn nx-btn--sm nx-btn--primary" disabled={busy} aria-busy={busy || undefined} onClick={() => void apply()}>
              {busy && <Spinner />}{t('routines.apply')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function JobView({ f, week, phone }: { f: Family; week: Schedule; phone: boolean }) {
  const t = useT()
  const assignee = useParticipants((s) => (f.events[0].assigneeId ? s.byId[f.events[0].assigneeId] : undefined))
  const next = useMemo(() => nextRun(f.events), [f.events])
  const prompt = f.events[0].agentPrompt
  return (
    <div className="nx-job">
      <JobBar param="routine" phone={phone} label={t('routines.back')} title={f.title || t('routines.untitled')}>
        {/* Runs the time that is due next, or the first when all are paused. */}
        <RunNow ev={f.events.find((e) => e.id === next?.id) ?? f.events[0]} />
      </JobBar>
      {assignee && <p className="nx-job__who"><Avatar p={assignee} size={20} presence />{assignee.name}</p>}
      <Presets f={f} week={week} param="routine" />
      <h4 className="nx-group-label">{t('routines.times')}</h4>
      <div className="nx-rows nx-routine-list">
        {f.events.map((e) => <TimeRow key={e.id} e={e} next={e.id === next?.id} phone={phone} />)}
      </div>
      {/* Last, so a long prompt never pushes the controls out of reach. */}
      {prompt && (
        <>
          <h4 className="nx-group-label">{t('routines.prompt')}</h4>
          <p className="nx-job__prompt">{prompt}</p>
        </>
      )}
    </div>
  )
}

export function RoutinesTab({ c, phone }: { c: Conversation; phone: boolean }) {
  const t = useT()
  const route = useRoute()
  const loaded = useCalendar((s) => s.loaded)
  const loading = useCalendar((s) => s.loading)
  const error = useCalendar((s) => s.error)
  const events = useCalendar((s) => s.events)
  useEffect(() => { if (!loaded && !loading && !error) void useCalendar.getState().load() }, [loaded, loading, error])
  const routines = useMemo(() => events.filter((e) => e.kind === 'agent_task' && postsInto(e, c)), [events, c])
  const live = useMemo(() => routines.filter((e) => e.status === 'active' || e.status === 'paused'), [routines])
  const jobs = useMemo(() => familiesOf(live.filter((e) => e.recurrence)), [live])
  // The store keeps events by start time, so these come soonest first.
  const once = useMemo(() => live.filter((e) => !e.recurrence).map((e): Family => ({ id: e.id, title: e.title, events: [e] })), [live])
  // A finished routine leaves the list when its time there is over. The list is read at every change of the
  // calendar, and once more when the time of its oldest row is up, so no row outstays it in a quiet room.
  const [expired, setExpired] = useState(0)
  const recent = useMemo(() => recentOf(routines, Date.now()), [routines, expired])
  const expiry = nextExpiry(recent)
  useEffect(() => {
    if (expiry === null) return
    // A second late, so the row is past its time when the list is read.
    const timer = window.setTimeout(() => setExpired((n) => n + 1), expiry - Date.now() + 1000)
    return () => window.clearTimeout(timer)
  }, [expiry])
  if (!loaded && error) {
    return (
      <div className="nx-empty" role="alert">
        <b>{t('routines.loadFailed')}</b>
        <button type="button" className="nx-btn nx-btn--outline" onClick={() => void useCalendar.getState().reload()}>{t('routines.retry')}</button>
      </div>
    )
  }
  if (!loaded) return <div className="nx-center" aria-busy="true"><Spinner /></div>

  // Any member's id opens its job, so the view stays open while a schedule change replaces members.
  const openId = route.search.get('routine')
  const open = openId ? jobs.find((f) => f.events.some((e) => e.id === openId)) : undefined
  const week = open && scheduleOf(open)
  const eventId = route.search.get('event')
  const openEvent = eventId ? routines.find((e) => e.id === eventId) : undefined
  if (openEvent) return <EventView key={openEvent.id} ev={openEvent} phone={phone} back={open ? open.title || t('routines.untitled') : t('routines.back')} />
  if (open && week) return <JobView f={open} week={week} phone={phone} />
  // Faces only tell jobs apart when more than one agent runs them.
  const faces = new Set([...live, ...recent].map((x) => x.assigneeId)).size > 1
  return (
    <div className="nx-routines">
      {jobs.length === 0 && once.length === 0 && recent.length === 0 && <div className="nx-empty">{t('routines.none')}</div>}
      {jobs.length > 0 && (
        <>
          {/* Alone, the jobs need no heading. */}
          {(once.length > 0 || recent.length > 0) && <h4 className="nx-group-label">{t('routines.repeating')}</h4>}
          <div className="nx-rows nx-routine-list">
            {jobs.map((f) => <FamilyRow key={f.id} f={f} face={faces} phone={phone} />)}
          </div>
        </>
      )}
      {once.length > 0 && (
        <>
          <h4 className="nx-group-label">{t('routines.oneTime')}</h4>
          <div className="nx-rows nx-routine-list">
            {once.map((f) => <FamilyRow key={f.id} f={f} face={faces} phone={phone} />)}
          </div>
        </>
      )}
      {recent.length > 0 && (
        <>
          <h4 className="nx-group-label">{t('routines.finished', { n: RECENT_MS / 3_600_000 })}</h4>
          <div className="nx-rows nx-routine-list">
            {recent.map((e) => <DoneRow key={e.id} e={e} face={faces} phone={phone} />)}
          </div>
        </>
      )}
      <a className="nx-btn nx-btn--outline nx-btn--block" href={href({ section: 'calendar', params: { tab: 'jobs' } })} onClick={linkClick}>{t('routines.openCalendar')}</a>
    </div>
  )
}
