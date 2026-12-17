/**
 * Agent jobs: every agent task as one row per job (jobRows.ts), grouped by the
 * agent that runs it, with the chosen day's runs as ticks in the row. Over
 * the list, the runs of that day per hour: the tool for finding the hours
 * where runs pile up. A bar narrows the list to the jobs that run in its
 * hour, by minute; a job's "Starts at" (JobDetail.tsx) moves it, and the bars
 * draw where its runs would land until the move is applied or dropped.
 *   ?date=YYYY-MM-DD   the day shown (today when absent)
 *   ?hour=H            only the jobs with a run in that hour
 *   ?job=<member id>   a job's detail; other rows open `?event=`
 * A desktop keeps the bar and filters above the list; a phone scrolls them away.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { GroupedVirtuoso, Virtuoso } from 'react-virtuoso'
import { create } from 'zustand'
import { useLocale, useT, type MessageKey } from '@/lib/i18n'
import { useCalendar } from '@/stores/calendar'
import { ConfirmDialog } from '../../chat/RoomDialogs'
import { useConversations } from '@/stores/conversations'
import { useParticipants } from '@/stores/participants'
import { clock, clockRange, dateTime } from '../../format'
import { haptic } from '../../haptics'
import { caption, nextRun, RowEnd } from '../../panel/RoutinesTab'
import { errText } from '../../panel/RoutineEvent'
import { answered } from '../../panel/routines'
import { getRoute, navigate, useRoute, withRoute, type Route } from '../../router'
import { Avatar } from '../../ui/Avatar'
import { IAgents, IChevronLeft, IChevronRight, ISearch, IX } from '../../ui/icons'
import { IconButton, Spinner, useCoarse } from '../../ui/primitives'
import {
  byAgent, byDay, dayRuns, doneRows, inHour, isPaused, jobOf, liveRows, repeats, shiftedHours,
  type AgentGroup, type DayGroup, type DayRuns, type JobRow,
} from './jobRows'
import { dtf, parseLocal, sameDay, startOfDay, ymd } from './model'
import { CalLink, EDITOR_PARAMS } from './parts'

type T = ReturnType<typeof useT>
type View = 'all' | 'paused' | 'once' | 'done'

/** The server lists at most this many calendar rows (server/src/api/router.ts). */
const LIST_CAP = 1000
const DAY: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric' }

/** A "Starts at" move not yet applied: the job (any member's id) and by how many minutes. */
export const useMove = create<{ move: { id: string; offset: number } | null }>(() => ({ move: null }))

const go = (params: Record<string, string | null>) => navigate(withRoute(getRoute(), { params }), { replace: true })
const hourAt = (h: number): Date => new Date(2000, 0, 1, h)
const plural = (n: number, one: MessageKey, other: MessageKey, t: T): string => t(n === 1 ? one : other, { n })
export const runsText = (n: number, t: T): string => plural(n, 'calendar.jobs.runsOne', 'calendar.jobs.runsOther', t)

/** The text with its numbers and times set in mono, in whatever order the language puts them. */
export function Mono({ text }: { text: string }) {
  return <>{text.split(/(\d+(?:[:.,]\d+)*)/).map((p, i) => (i % 2 ? <span key={i} className="nx-mono">{p}</span> : p))}</>
}

/** Deletes every event; a failure of some reads "Deleted 5 of 8: …". */
export async function removeAll(ids: string[], t: T): Promise<string | null> {
  const results = await Promise.allSettled(ids.map((id) => useCalendar.getState().remove(id)))
  const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
  if (failed.length === 0) return null
  return t('calendar.jobs.deletePartial', { done: ids.length - failed.length, total: ids.length, error: errText(failed[0].reason) })
}

/** The minute of the day on the viewer's clock, read again every minute. */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  return now
}

/** The day `?date=` names, or today. */
export function dayOf(route: Route, now: number): Date {
  return parseLocal(route.search.get('date')) ?? startOfDay(new Date(now))
}

/* ── Load bar ──────────────────────────────────────────────────────── */
/** Runs per hour of the day. `after` outlines the load a pending move makes in the hours it changes. */
export function LoadBar({ hours, after, hour, nowHour, onPick }: {
  hours: number[]
  after: number[] | null
  hour: number | null
  nowHour: number | null
  onPick?: (h: number) => void
}) {
  const t = useT()
  const locale = useLocale()
  const coarse = useCoarse()
  const max = Math.max(1, ...hours, ...(after ?? []))
  // A phone's bar is a 24th of the screen wide, so a tap anywhere on the track,
  // gaps included, picks the hour under the finger. A key press on a bar
  // (detail 0) still picks that bar.
  return (
    <div className="nx-jobs-load" role="group" aria-label={t('calendar.jobs.load')}>
      <div
        className="nx-jobs-load__bars"
        onClick={onPick && coarse ? (e) => {
          if (e.detail === 0) return
          const box = e.currentTarget.getBoundingClientRect()
          onPick(Math.min(23, Math.max(0, Math.floor(((e.clientX - box.left) / box.width) * 24))))
        } : undefined}
      >
        {hours.map((n, h) => (
          <button
            key={h}
            type="button"
            className="nx-jobs-load__bar"
            aria-label={t('calendar.jobs.hour', { time: clock(hourAt(h), locale), runs: runsText(after ? after[h] : n, t) })}
            aria-pressed={onPick ? hour === h : undefined}
            aria-current={nowHour === h ? 'time' : undefined}
            disabled={!onPick}
            onClick={(e) => { if (!coarse || e.detail === 0) onPick?.(h) }}
          >
            <i style={{ transform: `scaleY(${n / max})` }} />
            {after && after[h] !== n && <s style={{ height: `${(after[h] / max) * 100}%` }} />}
          </button>
        ))}
      </div>
      <div className="nx-jobs-load__axis" aria-hidden>
        {[0, 6, 12, 18].map((h) => <span key={h} style={{ left: `${(h / 24) * 100}%` }}>{clock(hourAt(h), locale)}</span>)}
      </div>
      {after?.some((n, h) => n !== hours[h]) && <p className="nx-jobs-load__legend">{t('calendar.jobs.after')}</p>}
    </div>
  )
}

/* ── Rows ──────────────────────────────────────────────────────────── */
const pct = (m: number): string => `${(m / 1440) * 100}%`

/** The day's runs as ticks on 24 hours, the ones already past dimmer. */
function Strip({ on, off, nowMin }: { on: number[]; off: number[]; nowMin: number | null }) {
  return (
    <span className="nx-jobs-strip" aria-hidden>
      {off.map((m, i) => <i key={`p${i}`} style={{ left: pct(m) }} data-off />)}
      {on.map((m, i) => <i key={i} style={{ left: pct(m) }} data-past={(nowMin !== null && m < nowMin) || undefined} />)}
      {nowMin !== null && <b style={{ left: pct(nowMin) }} />}
    </span>
  )
}

/** Opens the row: a weekly job as the job, anything else as its event. A
 *  second opening replaces the first, so Back closes the detail. */
function RowLink({ r, children }: { r: JobRow; children: ReactNode }) {
  const route = useRoute()
  const job = route.search.get('job')
  const event = route.search.get('event')
  const ids = r.f.events.map((e) => e.id)
  const current = r.kind === 'job' ? job !== null && event === null && ids.includes(job) : event === ids[0]
  return (
    <CalLink
      className="nx-jobs-row__open"
      params={{ ...EDITOR_PARAMS, ...(r.kind === 'job' ? { job: r.f.id, event: null } : { event: r.f.id, job: null }) }}
      replace={job !== null || event !== null}
      aria-current={current || undefined}
    >{children}</CalLink>
  )
}

interface RowProps {
  r: JobRow
  on: number[]
  off: number[]
  nowMin: number | null
  /** No agent heading above: the row names who runs it. */
  flat: boolean
  picked: boolean
  /** A phone shows checkboxes only while something is picked. */
  picking: boolean
  coarse: boolean
  onPick: (key: string) => void
}

const JobLine = memo(function JobLine({ r, on, off, nowMin, flat, picked, picking, coarse, onPick }: RowProps) {
  const t = useT()
  const locale = useLocale()
  const first = r.f.events[0]
  const who = useParticipants((s) => (flat && first.assigneeId ? s.byId[first.assigneeId]?.name ?? first.assigneeId : undefined))
  const room = useConversations((s) => (first.targetConversationId ? s.list.find((c) => c.id === first.targetConversationId)?.title : undefined))
  const title = r.f.title || t('routines.untitled')
  const done = r.kind === 'done'
  // nowMin moves every minute, and the next run with it.
  const next = useMemo(() => (done ? null : nextRun(r.f.events)), [done, r.f.events, nowMin])
  const passed = r.kind === 'once' && Date.parse(first.startAt) < Date.now()
  const when = done && first.lastFiredAt ? t('calendar.jobs.ran', { time: dateTime(first.lastFiredAt, locale) }) : caption(r.f, null, t, locale)
  const where = room ?? t(first.targetConversationId ? 'routines.postsInHidden' : 'calendar.jobs.direct')
  const times = r.f.events.length > 1 ? t('routines.timesADay', { n: r.f.events.length }) : null
  const nextText = next ? dateTime(next.at.toISOString(), locale) : null
  const press = useRef<{ timer: number; x: number; y: number; fired: boolean } | null>(null)
  const endPress = () => {
    if (press.current && !press.current.fired) window.clearTimeout(press.current.timer)
    if (!press.current?.fired) press.current = null
  }
  return (
    <div
      className="nx-jobs-row"
      data-paused={(done || isPaused(r)) || undefined}
      data-picked={picked || undefined}
      data-picking={picking || undefined}
      // A long press on a phone picks the row, and while rows are picked a tap picks more.
      onPointerDown={(e) => {
        if (e.pointerType !== 'touch') return
        const p = { timer: 0, x: e.clientX, y: e.clientY, fired: false }
        p.timer = window.setTimeout(() => {
          p.fired = true
          haptic('hold')
          onPick(r.key)
        }, 450)
        press.current = p
      }}
      onPointerMove={(e) => {
        const p = press.current
        if (p && !p.fired && Math.hypot(e.clientX - p.x, e.clientY - p.y) > 8) endPress()
      }}
      onPointerUp={endPress}
      onPointerCancel={endPress}
      onContextMenu={(e) => { if (coarse) e.preventDefault() }}
      onClickCapture={(e) => {
        if (press.current?.fired) {
          press.current = null
          e.preventDefault()
          e.stopPropagation()
        } else if (coarse && picking && (e.target as Element).closest('a')) {
          e.preventDefault()
          e.stopPropagation()
          onPick(r.key)
        }
      }}
    >
      <input type="checkbox" className="nx-jobs-row__check" checked={picked} onChange={() => onPick(r.key)} aria-label={t('calendar.jobs.select', { title })} />
      <RowLink r={r}>
        <span className="nx-jobs-row__name">
          <span className="nx-jobs-row__title">{title}</span>
          <span className="nx-jobs-row__sub nx-jobs-row__sub--wide">{[who, where, times].filter(Boolean).join(' · ')}</span>
          <span className="nx-jobs-row__sub nx-jobs-row__sub--narrow">{[who, when, passed ? t('calendar.jobs.passed') : nextText && t('routines.next', { time: nextText })].filter(Boolean).join(' · ')}</span>
        </span>
        <span className="nx-jobs-row__when" title={when}>{when}</span>
        <Strip on={on} off={off} nowMin={nowMin} />
        <span className="nx-jobs-row__next nx-mono">{passed ? <span className="nx-chip">{t('calendar.jobs.passed')}</span> : nextText}</span>
      </RowLink>
      <span className="nx-jobs-row__end">
        {!done && <RowEnd events={r.f.events} label={t('routines.active', { title })} chevron={false} />}
      </span>
    </div>
  )
})

function GroupHead({ g, runs }: { g: AgentGroup; runs: DayRuns }) {
  const t = useT()
  const p = useParticipants((s) => (g.agent ? s.byId[g.agent] : undefined))
  const n = g.rows.reduce((sum, r) => sum + (runs.on.get(r.key)?.length ?? 0), 0)
  return (
    <h2 className="nx-jobs-group">
      {p ? <Avatar p={p} size={20} /> : <span className="nx-calendar-mark" data-kind="agent_task" style={{ width: 20, height: 20 }} aria-hidden><IAgents /></span>}
      <b>{p?.name ?? g.agent ?? t('calendar.jobs.unassigned')}</b>
      <span><Mono text={`${plural(g.rows.length, 'calendar.jobs.jobsOne', 'calendar.jobs.jobsOther', t)} · ${runsText(n, t)}`} /></span>
    </h2>
  )
}

const RAN_ON: Intl.DateTimeFormatOptions = { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' }

function DayHead({ g }: { g: DayGroup }) {
  const t = useT()
  const locale = useLocale()
  return (
    <h2 className="nx-jobs-group">
      <b>{dtf(locale, RAN_ON).format(g.day)}</b>
      <span><Mono text={runsText(g.rows.length, t)} /></span>
    </h2>
  )
}

/* ── Top: day, summary, load, filters ──────────────────────────────── */
function DayStep({ day, today }: { day: Date; today: boolean }) {
  const t = useT()
  const locale = useLocale()
  const step = (n: number) => go({ date: ymd(new Date(day.getFullYear(), day.getMonth(), day.getDate() + n)) })
  return (
    <div className="nx-jobs-day">
      <IconButton label={t('calendar.jobs.prevDay')} onClick={() => step(-1)}><IChevronLeft /></IconButton>
      <button type="button" className="nx-btn nx-btn--sm nx-btn--outline" disabled={today} onClick={() => go({ date: null })}>{t('calendar.today')}</button>
      <IconButton label={t('calendar.jobs.nextDay')} onClick={() => step(1)}><IChevronRight /></IconButton>
      <h2 aria-live="polite">{dtf(locale, DAY).format(day)}</h2>
    </div>
  )
}

/** Empty rows the shape of the list, for the first load. */
function Skeleton() {
  return (
    <div className="nx-jobs" aria-busy="true">
      <div className="nx-jobs-top">
        <span className="nx-skel" style={{ width: 240, height: 12 }} />
        <span className="nx-skel" style={{ width: '100%', height: 56 }} />
        <span className="nx-skel" style={{ width: 320, height: 28 }} />
      </div>
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="nx-jobs-row">
          <span className="nx-jobs-row__open">
            <span className="nx-jobs-row__name">
              <span className="nx-skel" style={{ width: '60%', height: 12 }} />
              <span className="nx-skel" style={{ width: '40%', height: 10 }} />
            </span>
            <span className="nx-skel nx-jobs-row__when" style={{ height: 10 }} />
            <span className="nx-skel nx-jobs-strip" />
          </span>
        </div>
      ))}
    </div>
  )
}

/* ── Picking ───────────────────────────────────────────────────────── */
function PickBar({ rows, onClear }: { rows: JobRow[]; onClear: () => void }) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  const events = rows.flatMap((r) => r.f.events)
  const run = async (work: () => Promise<string | null>) => {
    setBusy(true)
    setError(null)
    try {
      const failure = await work()
      setError(failure)
      haptic(failure ? 'error' : 'success')
      if (!failure) onClear()
    } catch (e) {
      haptic('error')
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }
  const setActive = (on: boolean) => run(async () => {
    await answered(events.filter((e) => e.status === (on ? 'paused' : 'active')).map((e) => useCalendar.getState().update(e.id, { status: on ? 'active' : 'paused' })))
    return null
  })
  const remove = async () => {
    const failure = await removeAll(events.map((e) => e.id), t)
    if (failure) throw new Error(failure)
    onClear()
  }
  return (
    <div className="nx-jobs-pick" role="toolbar" aria-label={t('calendar.jobs.selected', { n: rows.length })} aria-busy={busy || undefined}>
      <span className="nx-jobs-pick__count"><Mono text={t('calendar.jobs.selected', { n: rows.length })} /></span>
      {busy && <Spinner />}
      <button type="button" className="nx-btn nx-btn--sm" disabled={busy} onClick={() => void setActive(false)}>{t('calendar.jobs.pause')}</button>
      <button type="button" className="nx-btn nx-btn--sm" disabled={busy} onClick={() => void setActive(true)}>{t('calendar.jobs.resume')}</button>
      <button type="button" className="nx-btn nx-btn--sm nx-btn--danger" disabled={busy} onClick={() => setAsking(true)}>{t('common.delete')}</button>
      <IconButton label={t('calendar.jobs.clear')} small onClick={onClear}><IX /></IconButton>
      {error && <p className="nx-field__error" role="alert">{error}</p>}
      <ConfirmDialog
        open={asking}
        title={t('common.delete')}
        body={plural(events.length, 'calendar.jobs.deleteOne', 'calendar.jobs.deleteOther', t)}
        action={t('common.delete')}
        onClose={() => setAsking(false)}
        onConfirm={remove}
      />
    </div>
  )
}

/* ── The tab ───────────────────────────────────────────────────────── */
interface ListContext { top: ReactNode; empty: ReactNode; pad: number }
const ListTop = ({ context }: { context: ListContext }) => <>{context.top}</>
const ListPad = ({ context }: { context: ListContext }) => <div style={{ height: context.pad }} />
// The list stays mounted when a search finds nothing, so a phone keeps the search field it scrolls with, and its keyboard.
const ListEmpty = ({ context }: { context: ListContext }) => <>{context.empty}</>

export function Jobs({ route, stack, loaded, coarse }: { route: Route; stack: boolean; loaded: boolean; coarse: boolean }) {
  const t = useT()
  const locale = useLocale()
  const now = useNow()
  const q = route.search
  const dateParam = q.get('date')
  const todayKey = ymd(new Date(now))
  const day = useMemo(() => dayOf(route, now), [dateParam, todayKey])
  const hourRaw = q.get('hour')
  const hour = hourRaw !== null && /^\d{1,2}$/.test(hourRaw) && Number(hourRaw) < 24 ? Number(hourRaw) : null
  const today = sameDay(day, new Date(now))
  const nowAt = new Date(now)
  const nowMin = today ? nowAt.getHours() * 60 + nowAt.getMinutes() : null

  const events = useCalendar((s) => s.events)
  const reloading = useCalendar((s) => s.loaded && s.loading)
  const byId = useParticipants((s) => s.byId)
  const conversations = useConversations((s) => s.list)
  const rows = useMemo(() => liveRows(events), [events])
  const done = useMemo(() => doneRows(events), [events])
  const runs = useMemo(() => dayRuns(rows, day), [rows, day])
  const move = useMove((s) => s.move)
  const moving = move ? jobOf(rows, move.id) : undefined
  const after = useMemo(() => (move && moving ? shiftedHours(runs, moving.f, day, move.offset) : null), [move, moving, runs, day])

  const [query, setQuery] = useState('')
  const [view, setView] = useState<View>('all')
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set())
  const pick = useCallback((key: string) => setPicked((s) => {
    const next = new Set(s)
    if (!next.delete(key)) next.add(key)
    return next
  }), [])

  const needle = query.trim().toLowerCase()
  const rooms = useMemo(() => new Map(conversations.map((c) => [c.id, c.title.toLowerCase()])), [conversations])
  const found = useMemo(() => {
    const hit = (r: JobRow) => {
      const e = r.f.events[0]
      return r.f.title.toLowerCase().includes(needle)
        || (e.assigneeId !== null && (byId[e.assigneeId]?.name ?? e.assigneeId).toLowerCase().includes(needle))
        || (e.targetConversationId !== null && (rooms.get(e.targetConversationId) ?? '').includes(needle))
    }
    return needle ? { live: rows.filter(hit), done: done.filter(hit) } : { live: rows, done }
  }, [rows, done, needle, byId, rooms])
  const sets = useMemo((): Record<View, JobRow[]> => ({
    all: found.live.filter(repeats),
    paused: found.live.filter((r) => repeats(r) && isPaused(r)),
    once: found.live.filter((r) => r.kind === 'once'),
    done: found.done,
  }), [found])
  const shown = useMemo(() => (hour !== null ? inHour(found.live, runs, hour) : sets[view]), [hour, found, runs, sets, view])
  const nameOf = useCallback((id: string) => byId[id]?.name ?? id, [byId])
  // Finished tasks go under the day they ran, and their rows name who ran them.
  const byDays = hour === null && view === 'done'
  const groups = useMemo((): Array<AgentGroup | DayGroup> | null => (
    hour !== null ? null : byDays ? byDay(shown) : byAgent(shown, nameOf)
  ), [hour, byDays, shown, nameOf])
  const flat = useMemo(() => groups?.flatMap((g) => g.rows) ?? shown, [groups, shown])
  // A grouped list counts its headings and rows in one run of indexes.
  const keys = useMemo(() => groups?.flatMap((g) => [
    'day' in g ? `day:${g.day.getTime()}` : `agent:${g.agent}`,
    ...g.rows.map((r) => r.key),
  ]) ?? [], [groups])
  const chosen = useMemo(() => flat.filter((r) => picked.has(r.key)), [flat, picked])

  if (!loaded) return <Skeleton />

  const repeating = rows.filter(repeats)
  const total = runs.hours.reduce((a, b) => a + b, 0)
  const peak = Math.max(...runs.hours)
  const summary = [
    runsText(total, t),
    plural(repeating.length, 'calendar.jobs.jobsOne', 'calendar.jobs.jobsOther', t),
    plural(new Set(repeating.map((r) => r.f.events[0].assigneeId).filter((id) => id !== null && byId[id]?.kind !== 'human')).size, 'calendar.jobs.agentsOne', 'calendar.jobs.agentsOther', t),
    t('calendar.jobs.paused', { n: repeating.filter(isPaused).length }),
    peak > 0 ? t('calendar.jobs.busiest', { time: clock(hourAt(runs.hours.indexOf(peak)), locale), runs: runsText(peak, t) }) : null,
  ].filter(Boolean).join(' · ')
  const chips: Array<{ key: View; label: string }> = [
    { key: 'all', label: t('calendar.jobs.all') },
    { key: 'paused', label: t('routines.state.paused') },
    { key: 'once', label: t('routines.oneTime') },
    { key: 'done', label: t('calendar.jobs.finished') },
  ]
  const top = (
    <div className="nx-jobs-top">
      <div className="nx-jobs-head">
        <DayStep day={day} today={today} />
        <p className="nx-jobs-summary" aria-busy={reloading || undefined}><Mono text={summary} />{reloading && <Spinner />}</p>
      </div>
      <LoadBar hours={runs.hours} after={after} hour={hour} nowHour={nowMin === null ? null : Math.floor(nowMin / 60)} onPick={(h) => go({ hour: h === hour ? null : String(h) })} />
      <div className="nx-jobs-filters">
        <div className="nx-jobs-chips" role="group" aria-label={t('calendar.jobs.filters')}>
          {hour !== null && (
            <button type="button" className="nx-filter-chip" aria-label={t('calendar.jobs.allHours')} onClick={() => go({ hour: null })}>
              <Mono text={t('calendar.jobs.hourFilter', { range: clockRange(hourAt(hour), new Date(2000, 0, 1, hour, 59), locale) })} /><IX aria-hidden />
            </button>
          )}
          {chips.map((c) => (
            <button
              key={c.key}
              type="button"
              className="nx-jobs-chip"
              aria-pressed={hour === null && view === c.key}
              onClick={() => {
                setView(c.key)
                if (hour !== null) go({ hour: null })
              }}
            >{c.label}<span className="nx-mono">{sets[c.key].length.toLocaleString(locale)}</span></button>
          ))}
        </div>
        <label className="nx-jobs-search">
          <ISearch aria-hidden />
          <input type="search" className="nx-input" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('calendar.jobs.search')} aria-label={t('calendar.jobs.search')} />
        </label>
      </div>
      {events.length >= LIST_CAP && <p className="nx-jobs-cap" role="note">{t('calendar.jobs.cap')}</p>}
    </div>
  )
  const row = (r: JobRow) => (
    <JobLine
      r={r}
      on={runs.on.get(r.key) ?? []}
      off={runs.off.get(r.key) ?? []}
      nowMin={nowMin}
      flat={groups === null || byDays}
      picked={picked.has(r.key)}
      picking={chosen.length > 0}
      coarse={coarse}
      onPick={pick}
    />
  )
  const empty = (
    <div className="nx-empty nx-jobs-empty">
      {rows.length === 0 && done.length === 0 ? t('calendar.jobsNone') : t('calendar.jobs.noMatch')}
    </div>
  )
  const context: ListContext = { top, empty, pad: chosen.length > 0 ? 72 : 16 }
  const components = stack ? { Header: ListTop, Footer: ListPad, EmptyPlaceholder: ListEmpty } : { Footer: ListPad, EmptyPlaceholder: ListEmpty }
  return (
    <div className="nx-jobs" data-stack={stack || undefined}>
      {!stack && top}
      {groups ? (
        // Both lists are one component inside react-virtuoso; a key keeps the grouped state out of the flat one.
        <GroupedVirtuoso
          key="groups"
          className="nx-jobs-list nx-scroll"
          context={context}
          components={components}
          groupCounts={groups.map((g) => g.rows.length)}
          // react-virtuoso takes new counts after the render that brings them, so a list that just
          // shrank asks once for indexes it no longer has.
          groupContent={(i) => {
            const g = groups[i]
            return g && ('day' in g ? <DayHead g={g} /> : <GroupHead g={g} runs={runs} />)
          }}
          itemContent={(i) => flat[i] && row(flat[i])}
          computeItemKey={(i) => keys[i] ?? i}
        />
      ) : (
        <Virtuoso
          key="flat"
          className="nx-jobs-list nx-scroll"
          context={context}
          components={components}
          data={flat}
          itemContent={(_, r) => row(r)}
          computeItemKey={(_, r) => r.key}
        />
      )}
      {chosen.length > 0 && <PickBar rows={chosen} onClear={() => setPicked(new Set())} />}
    </div>
  )
}
