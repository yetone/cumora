/**
 * The Agent jobs tab's numbers. Every agent task still to run is one row: a
 * weekly job however many events its agent booked for it (panel/routines.ts),
 * any other series, or a one-time task. A day's runs come from one walk per
 * event (`minutesOn`, the dispatcher's own recurrence), and the row ticks, the
 * hourly load, the per-agent counts and the hour filter all read that walk,
 * so the bar over an hour always adds up to the rows that hour lists.
 */
import type { CalendarEvent } from '@/types'
import { familiesOf, minutesOn, scheduleOf, type Family } from '../../panel/routines'
import { startOfDay } from './model'

/** A weekly job, another series, a one-time task, or a finished task. */
export type RowKind = 'job' | 'series' | 'once' | 'done'

export interface JobRow {
  /** The smallest member id. It stays while a schedule change reorders the
   *  members, where the family's own id (its earliest member) moves. */
  key: string
  f: Family
  kind: RowKind
}

export interface DayRuns {
  /** Per row: the minutes after local midnight its active members run at. */
  on: Map<string, number[]>
  /** Per row: the same for its paused members, drawn but not counted. */
  off: Map<string, number[]>
  /** Active runs per local hour. */
  hours: number[]
}

const ascending = (a: number, b: number): number => a - b
const keyOf = (events: CalendarEvent[]): string => events.reduce((k, e) => (e.id < k ? e.id : k), events[0].id)
const single = (e: CalendarEvent, kind: RowKind): JobRow => ({ key: e.id, f: { id: e.id, title: e.title, events: [e] }, kind })

export const isPaused = (r: JobRow): boolean => r.f.events.every((e) => e.status !== 'active')
export const repeats = (r: JobRow): boolean => r.kind === 'job' || r.kind === 'series'

const liveCache = new WeakMap<CalendarEvent[], JobRow[]>()

/** Every active or paused agent task as rows, kept per store array so the tab
 *  and the open job fold the events once. One-time tasks keep the store's
 *  order, soonest first. */
export function liveRows(events: CalendarEvent[]): JobRow[] {
  const hit = liveCache.get(events)
  if (hit) return hit
  const live = events.filter((e) => e.kind === 'agent_task' && (e.status === 'active' || e.status === 'paused'))
  const rows = [
    ...familiesOf(live.filter((e) => e.recurrence)).map((f): JobRow => ({ key: keyOf(f.events), f, kind: scheduleOf(f) ? 'job' : 'series' })),
    ...live.filter((e) => !e.recurrence).map((e) => single(e, 'once')),
  ]
  liveCache.set(events, rows)
  return rows
}

/** When a finished task ran: its last run, else when it was last changed. */
const ranAt = (e: CalendarEvent): string => e.lastFiredAt ?? e.updatedAt

/** Every finished agent task the store holds, the latest to run first. */
export function doneRows(events: CalendarEvent[]): JobRow[] {
  return events
    .filter((e) => e.kind === 'agent_task' && e.status === 'done')
    .sort((a, b) => Date.parse(ranAt(b)) - Date.parse(ranAt(a)))
    .map((e) => single(e, 'done'))
}

export interface DayGroup {
  /** Local midnight of the day the rows ran on. */
  day: Date
  rows: JobRow[]
}

/** Finished rows (from `doneRows`) under the local day each ran on, in their order. */
export function byDay(rows: JobRow[]): DayGroup[] {
  const groups: DayGroup[] = []
  for (const r of rows) {
    const day = startOfDay(new Date(ranAt(r.f.events[0])))
    const last = groups.at(-1)
    if (last?.day.getTime() === day.getTime()) last.rows.push(r)
    else groups.push({ day, rows: [r] })
  }
  return groups
}

const dayCache = new WeakMap<JobRow[], { day: number; runs: DayRuns }>()

/** The runs of `rows` on the local day that starts at `day`. */
export function dayRuns(rows: JobRow[], day: Date): DayRuns {
  const hit = dayCache.get(rows)
  if (hit?.day === day.getTime()) return hit.runs
  const runs: DayRuns = { on: new Map(), off: new Map(), hours: Array.from({ length: 24 }, () => 0) }
  for (const r of rows) {
    const on: number[] = []
    const off: number[] = []
    for (const e of r.f.events) (e.status === 'active' ? on : off).push(...minutesOn(e, day))
    runs.on.set(r.key, on.sort(ascending))
    runs.off.set(r.key, off.sort(ascending))
    for (const m of on) runs.hours[Math.floor(m / 60)]++
  }
  dayCache.set(rows, { day: day.getTime(), runs })
  return runs
}

/** The rows with an active run in hour `h`, by the first minute they run in it. */
export function inHour(rows: JobRow[], runs: DayRuns, h: number): JobRow[] {
  const first = (r: JobRow): number => runs.on.get(r.key)?.find((m) => Math.floor(m / 60) === h) ?? -1
  return rows.map((r) => ({ r, m: first(r) })).filter((x) => x.m >= 0).sort((a, b) => a.m - b.m).map((x) => x.r)
}

/** The hourly load once job `f` moves `offset` minutes. */
export function shiftedHours(runs: DayRuns, f: Family, day: Date, offset: number): number[] {
  const hours = runs.hours.slice()
  for (const e of f.events) {
    if (e.status !== 'active') continue
    for (const m of minutesOn(e, day)) hours[Math.floor(m / 60)]--
    for (const m of minutesOn(e, day, offset)) hours[Math.floor(m / 60)]++
  }
  return hours
}

export interface AgentGroup {
  /** The assignee's id, or null for tasks nobody is assigned to. */
  agent: string | null
  rows: JobRow[]
}

/** Rows under the one who runs them, by that one's name; tasks with nobody
 *  assigned come last. Each group keeps the order the rows came in. */
export function byAgent(rows: JobRow[], nameOf: (id: string) => string): AgentGroup[] {
  const groups = new Map<string | null, JobRow[]>()
  for (const r of rows) {
    const id = r.f.events[0].assigneeId
    const list = groups.get(id)
    if (list) list.push(r)
    else groups.set(id, [r])
  }
  return [...groups].map(([agent, list]) => ({ agent, rows: list })).sort((a, b) => {
    if (a.agent === null || b.agent === null) return a.agent === null ? 1 : -1
    return nameOf(a.agent).localeCompare(nameOf(b.agent))
  })
}

/** The family in `rows` that has a member with id `id`. */
export function jobOf(rows: JobRow[], id: string): JobRow | undefined {
  return rows.find((r) => r.f.events.some((e) => e.id === id))
}
