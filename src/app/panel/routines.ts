/**
 * Routine families. Calendar repeats at most daily, so an agent that wants a
 * job several times a day books one event per time: a PR digest is eight
 * daily events that differ only in their hour, and "weekdays at 10:00 and
 * 15:00" is two weekly ones. A family is such a set (same agent and prompt,
 * titles that share a stem), shown as one job whatever times and days its
 * members run on. `scheduleOf` reads the set back as days and times in the
 * viewer's time zone; `timesFor` + `planFor` turn a preset ("weekdays, every 3
 * hours") into the events to add, move and delete, and `applyPlan` books
 * them, so the schedule changes without sub-daily support on the server.
 */
import type { CalendarEventInput } from '@/api/client'
import type { Locale, MessageKey } from '@/lib/i18n'
import { occurrencesBetween } from '@/lib/recurrence'
import type { CalendarEvent, CalendarEventStatus, Conversation, RecurrenceRule } from '@/types'
import { dateFormatter } from '../format'

type T = (key: MessageKey, vars?: Record<string, string | number>) => string

/** Whether the event posts into `c`. One booked without a room posts into a
 *  1:1 room holding its creator and its assignee (`resolveTargetConversation`
 *  in server/src/calendar.ts). */
export function postsInto(e: CalendarEvent, c: Pick<Conversation, 'id' | 'kind' | 'members'>): boolean {
  if (e.targetConversationId) return e.targetConversationId === c.id
  return c.kind === 'direct' && c.members.length === 2 && e.assigneeId !== null
    && c.members.includes(e.createdBy) && c.members.includes(e.assigneeId)
}

/** A routine that ran and is finished: a one-off after its run, or a series past its end. */
export type Ran = CalendarEvent & { lastFiredAt: string }
/** How long a finished routine stays in the tab, so its owner still sees what ran. */
export const RECENT_MS = 24 * 60 * 60_000

/** The routines that finished within `RECENT_MS` before `now`, newest first.
 *  A routine finished when the server last changed it (`updatedAt`): the
 *  scheduler marks it done in the same write as its last run. */
export function recentOf(events: CalendarEvent[], now: number): Ran[] {
  return events
    .filter((e): e is Ran => e.status === 'done' && e.lastFiredAt !== null && Date.parse(e.updatedAt) > now - RECENT_MS)
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
}

/** Whether `RoutinesTab` has at least one routine to list for `c`: an active
 *  or paused `agent_task`, or one that finished within `RECENT_MS`. */
export function hasRoomRoutines(
  events: readonly CalendarEvent[],
  c: Pick<Conversation, 'id' | 'kind' | 'members'>,
  now: number = Date.now(),
): boolean {
  const floor = now - RECENT_MS
  return events.some((e) => (
    e.kind === 'agent_task'
    && postsInto(e, c)
    && (
      e.status === 'active'
      || e.status === 'paused'
      || (e.status === 'done' && e.lastFiredAt !== null && Date.parse(e.updatedAt) > floor)
    )
  ))
}

/** When the next of `recent` (from `recentOf`) leaves the list, or null when it is empty. */
export function nextExpiry(recent: Ran[]): number | null {
  const oldest = recent.at(-1)
  return oldest ? Date.parse(oldest.updatedAt) + RECENT_MS : null
}

export const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6]
/** The day sets the tab books by itself (0 = Sunday). Any other set comes from
 *  an agent, and the tab shows it as it is. */
export const DAY_PRESETS = { daily: ALL_DAYS, weekdays: [1, 2, 3, 4, 5], weekends: [0, 6] }
export type DayPreset = keyof typeof DAY_PRESETS

/** Steps that split a day evenly, so every day runs the same times. */
const HOUR_STEPS = [1, 2, 3, 4, 6, 8, 12, 24] as const
/** Hours between runs, or every hour through the working day. */
export type TimePreset = (typeof HOUR_STEPS)[number] | 'business'
export const TIME_PRESETS: TimePreset[] = [...HOUR_STEPS, 'business']
/** The first and the last hour of the working day `business` runs through,
 *  on the viewer's clock. */
const BUSINESS = [9, 18]

export interface Family {
  /** The earliest member's id. */
  id: string
  title: string
  /** Members by local time of day. */
  events: CalendarEvent[]
}

const DAY_MS = 24 * 60 * 60_000
const mod7 = (n: number): number => ((n % 7) + 7) % 7
const ascending = (a: number, b: number): number => a - b
/** How far the viewer's weekday is ahead of the UTC weekday at `at`. The
 *  server counts `byweekday` on the UTC date of a run, and 08:00 in Seoul is
 *  still the day before in UTC. */
const dayShift = (at: Date): number => at.getDay() - at.getUTCDay()
/** Weekdays on the viewer's clock (0 = Sunday) as the UTC weekdays the server
 *  counts, for runs at `at`'s time of day. */
export const utcWeekdays = (days: number[], at: Date): number[] => [...new Set(days.map((d) => mod7(d - dayShift(at))))].sort(ascending)
/** The inverse of `utcWeekdays`. */
export const localWeekdays = (days: number[], at: Date): number[] => [...new Set(days.map((d) => mod7(d + dayShift(at))))].sort(ascending)

/** The UTC days of the week a member's rule runs on (0 = Sunday), or null when
 *  it has no week to read: a one-off, every N days or weeks, monthly, yearly,
 *  or a series that ends after a number of runs. */
function utcDaysOf(e: CalendarEvent): number[] | null {
  const r = e.recurrence
  if (!r || (r.interval || 1) !== 1 || r.count != null) return null
  if (r.freq === 'daily') return ALL_DAYS
  if (r.freq !== 'weekly') return null
  return r.byweekday?.length ? r.byweekday : [new Date(e.startAt).getUTCDay()]
}

/** The member's next run, or its start when it follows no weekly pattern.
 *  The server repeats a routine at the UTC time of day it started at
 *  (`server/src/recurrence.ts`), so where the clocks change with the season
 *  its local time moves an hour, and a run just after midnight moves to the
 *  evening before. Days and times are therefore read off, and booked for, the
 *  viewer's clock at the next run, not at the start.
 *  ponytail: one clock per member. In the week before the clocks change, the
 *  runs after the change still read by the clock before it. */
function runOf(e: CalendarEvent): Date {
  const start = Date.parse(e.startAt)
  const days = utcDaysOf(e)
  if (!days) return new Date(start)
  // Every run is a whole number of days after the start.
  let at = start + Math.max(0, Math.ceil((Date.now() - start) / DAY_MS)) * DAY_MS
  for (let i = 0; i < 6 && !days.includes(new Date(at).getUTCDay()); i++) at += DAY_MS
  return new Date(at)
}

/** Minutes after local midnight at which the member runs (see `runOf`). */
export function minuteOf(e: CalendarEvent): number {
  const d = runOf(e)
  return d.getHours() * 60 + d.getMinutes()
}

export function hhmm(minute: number): string {
  return `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`
}

/** Weekday names through Intl; 2026-01-04 is a Sunday, so index = getDay(). */
export function weekdayName(index: number, locale: Locale, width: 'short' | 'narrow' = 'short'): string {
  return dateFormatter(locale, { weekday: width }).format(new Date(2026, 0, 4 + index))
}

const UNTIL: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'short', day: 'numeric' }

/** "Every week on Mon, Wed" for a rule whose series starts at `start`. The
 *  rule holds the UTC weekdays the server counts (`utcWeekdays`); the words
 *  name the viewer's, as the event form does. */
export function describeRepeat(r: RecurrenceRule | null, start: Date, t: T, locale: Locale): string {
  if (!r) return t('routines.repeat.none')
  let base = r.interval > 1 ? t(`routines.repeat.every.${r.freq}`, { n: r.interval }) : t(`routines.repeat.each.${r.freq}`)
  if (r.freq === 'weekly' && r.byweekday?.length) {
    // A plain separator from the catalogue: Intl.ListFormat puts a conjunction into
    // Korean ("월, 수 및 금") where a calendar writes "월, 수, 금".
    const days = localWeekdays(r.byweekday, start).map((d) => weekdayName(d, locale)).join(t('routines.repeat.daySep'))
    base = t('routines.repeat.on', { base, days })
  }
  const parts = [base]
  if (r.until) parts.push(t('routines.repeat.until', { date: dateFormatter(locale, UNTIL).format(new Date(r.until)) }))
  if (r.count) parts.push(t('routines.repeat.count', { n: r.count }))
  return parts.join(' · ')
}

/** The days of the week a member runs on, in the viewer's time zone
 *  (0 = Sunday), or null when it follows no weekly pattern. */
export function daysOf(e: CalendarEvent): number[] | null {
  const utc = utcDaysOf(e)
  if (!utc || utc === ALL_DAYS) return utc
  return localWeekdays(utc, runOf(e))
}

/** "PR digest check 18:07 KST" and "PR digest check 21:07 KST" → "PR digest check". */
function stem(titles: string[]): string {
  let p = titles[0]
  for (const t of titles) while (!t.startsWith(p)) p = p.slice(0, -1)
  const s = p.replace(/[\s\d:.,·|-]+$/u, '').trim()
  // "Report (KST 4시)" and "Report (KST 7시)" share "Report (KST": drop the
  // bracket the times opened, unless nothing else is left.
  return s.replace(/\s*[([][^)\]]*$/u, '') || s
}

export function familiesOf(events: CalendarEvent[]): Family[] {
  const groups = new Map<string, CalendarEvent[]>()
  for (const e of events) {
    // Only a prompt says that two routines of an agent are the same work, and
    // only a weekly pattern has days and times to read as one schedule.
    const key = e.agentPrompt && daysOf(e) ? JSON.stringify([e.assigneeId, e.agentPrompt]) : e.id
    groups.set(key, [...(groups.get(key) ?? []), e])
  }
  const out: Family[] = []
  for (const members of groups.values()) {
    const title = stem(members.map((e) => e.title))
    // The same prompt under unrelated titles is separate jobs that share text.
    const sets = members.length > 1 && !title ? members.map((e) => [e]) : [members]
    for (const set of sets) {
      const sorted = [...set].sort((a, b) => minuteOf(a) - minuteOf(b) || (daysOf(a)?.[0] ?? 0) - (daysOf(b)?.[0] ?? 0))
      out.push({ id: sorted[0].id, title: set.length > 1 ? title : set[0].title, events: sorted })
    }
  }
  return out.sort((a, b) => a.title.localeCompare(b.title))
}

export interface Schedule {
  /** The days every time runs on (0 = Sunday, viewer's zone), or null when no one set of days says how often the
   *  job runs: its times do not share their days, or two members run at the same time on the same day. */
  days: number[] | null
  /** Minutes after local midnight, ascending, each once. */
  times: number[]
  /** Runs a week. */
  runs: number
}

/** A job's week, or null for a routine that has none (see `daysOf`). */
export function scheduleOf(f: Family): Schedule | null {
  const byTime = new Map<number, Set<number>>()
  // Every member fires by itself, also at a time and on a day another member has.
  let runs = 0
  for (const e of f.events) {
    const days = daysOf(e)
    if (!days) return null
    const at = byTime.get(minuteOf(e)) ?? new Set<number>()
    for (const d of days) at.add(d)
    byTime.set(minuteOf(e), at)
    runs += days.length
  }
  const times = [...byTime.keys()].sort(ascending)
  const sets = times.map((t) => [...(byTime.get(t) ?? [])].sort(ascending))
  const once = runs === sets.reduce((n, s) => n + s.length, 0)
  return {
    days: once && sets.every((s) => s.join() === sets[0].join()) ? sets[0] : null,
    times,
    runs,
  }
}

/** Every day of the week the job runs on at all (0 = Sunday, viewer's zone):
 *  the days a new time takes when the job's times do not share theirs. */
export function runDays(f: Family): number[] {
  return [...new Set(f.events.flatMap((e) => daysOf(e) ?? []))].sort(ascending)
}

/** How a day's times are spread: evenly round the clock, evenly inside a
 *  part of the day, a few times worth naming, or just a number of runs. */
export type Rhythm =
  | { kind: 'step'; minutes: number }
  | { kind: 'window'; minutes: number; from: number; to: number }
  | { kind: 'times'; times: number[] }
  | { kind: 'count'; n: number }

export function rhythmOf(times: number[]): Rhythm {
  const n = times.length
  const gaps = times.slice(1).map((t, i) => t - times[i])
  const even = gaps.every((g) => g === gaps[0])
  if (n >= 2 && even && gaps[0] * n === 1440) return { kind: 'step', minutes: gaps[0] }
  if (n >= 3 && even) return { kind: 'window', minutes: gaps[0], from: times[0], to: times[n - 1] }
  return n <= 3 ? { kind: 'times', times } : { kind: 'count', n }
}

export function dayPresetOf(days: number[] | null): DayPreset | null {
  if (!days) return null
  const key = [...days].sort(ascending).join()
  return (Object.keys(DAY_PRESETS) as DayPreset[]).find((p) => DAY_PRESETS[p].join() === key) ?? null
}

/** The times of day a preset makes. Both keep the anchor's minute of the
 *  hour, which agents stagger so their jobs do not all fire on the hour. */
export function timesFor(anchor: number, preset: TimePreset): number[] {
  if (preset === 'business') return Array.from({ length: BUSINESS[1] - BUSINESS[0] + 1 }, (_, k) => (BUSINESS[0] + k) * 60 + (anchor % 60))
  return Array.from({ length: 24 / preset }, (_, k) => (anchor + k * preset * 60) % 1440).sort(ascending)
}

/** The preset that makes exactly these times, or null. */
export function timePresetOf(times: number[]): TimePreset | null {
  return TIME_PRESETS.find((p) => timesFor(times[0], p).join() === times.join()) ?? null
}

export interface Plan {
  /** Times nobody covers yet. */
  add: number[]
  /** Members at a time that is no longer wanted, or a second member at one that is. */
  drop: CalendarEvent[]
  /** Members that stay at their time and take the new days. */
  retime: CalendarEvent[]
}

/** One member per wanted time. The first member already at a time stays, with
 *  its run history, and the rest go; the wanted times nobody covers are added. */
export function planFor(f: Family, times: number[], days: number[]): Plan {
  const want = new Set(times)
  const wanted = [...days].sort(ascending).join()
  const plan: Plan = { add: [], drop: [], retime: [] }
  for (const e of f.events) {
    // delete() is true once per wanted time, so a second member at that time is dropped.
    if (!want.delete(minuteOf(e))) plan.drop.push(e)
    else if (daysOf(e)?.join() !== wanted) plan.retime.push(e)
  }
  plan.add = [...want]
  return plan
}

/** The repeat rule that runs on `days` (viewer's zone) at `at`'s time of day,
 *  keeping the date `base` ends on. */
export function ruleFor(days: number[], at: Date, base: RecurrenceRule | null): RecurrenceRule {
  const end = base?.until != null ? { until: base.until } : {}
  if (days.length === 7) return { freq: 'daily', interval: 1, ...end }
  return { freq: 'weekly', interval: 1, byweekday: utcWeekdays(days, at), ...end }
}

/** The time `e` ends at when it starts at `start`: as long after it as now. */
function endFor(e: CalendarEvent, start: Date): string | null {
  return e.endAt ? new Date(start.getTime() + Date.parse(e.endAt) - Date.parse(e.startAt)).toISOString() : null
}

/** What a member that takes new days changes to. */
export interface Retime {
  recurrence: RecurrenceRule
  startAt: string
  endAt: string | null
}

/** `e` moved to `days` (viewer's zone): its rule on those days, at its time of
 *  day and with the date it ends on, starting at its first run on them. With
 *  its old start the scheduler would run it at once for a day it gained whose
 *  time passed within the last hour (`MAX_CATCHUP_MS` in
 *  server/src/calendar.ts), a run another member of the job may just have
 *  made: the server keeps what ran per event. */
export function retimed(e: CalendarEvent, days: number[]): Retime {
  const recurrence = ruleFor(days, runOf(e), e.recurrence)
  const start = runOf({ ...e, recurrence })
  return { recurrence, startAt: start.toISOString(), endAt: endFor(e, start) }
}

/** Titles for new times. When every member names its own time the same way
 *  ("PR digest check 18:07 KST"), a new one follows suit; otherwise it gets
 *  the family title. */
export function titleFor(f: Family): (minute: number) => string {
  const frames = new Set(f.events.map((e) => e.title.replace(hhmm(minuteOf(e)), '\0')))
  const [frame] = frames
  return (m) => (frames.size === 1 && frame.includes('\0') ? frame.replace('\0', hhmm(m)) : f.title)
}

/** A copy of `t` at another time of day on `days`. It starts at the next such
 *  time after `now` that falls on one of those days: the scheduler fires a
 *  start that is already past. */
export function memberAt(t: CalendarEvent, minute: number, days: number[], title: string, status: CalendarEventStatus, now: Date): CalendarEventInput {
  const start = new Date(now)
  start.setHours(0, minute, 0, 0)
  // A week ahead at most: the same weekday, when today's time has passed.
  for (let i = 0; i < 7 && (start.getTime() <= now.getTime() || !days.includes(start.getDay())); i++) start.setDate(start.getDate() + 1)
  return {
    title,
    kind: t.kind,
    description: t.description,
    assigneeId: t.assigneeId,
    targetConversationId: t.targetConversationId,
    agentPrompt: t.agentPrompt,
    startAt: start.toISOString(),
    endAt: endFor(t, start),
    allDay: t.allDay,
    recurrence: ruleFor(days, start, t.recurrence),
    status,
    reminderMinutesBefore: t.reminderMinutesBefore,
    reminderChannel: t.reminderChannel,
    isPrivate: t.isPrivate,
  }
}

/** The calendar writes a schedule change makes: the calendar store's actions. */
export interface PlanWrites {
  create: (input: CalendarEventInput) => Promise<CalendarEvent>
  update: (id: string, patch: Retime) => Promise<unknown>
  remove: (id: string) => Promise<unknown>
}

/** The answers to every request sent together. A failure is thrown only once
 *  none of them is still on its way, so the late answer to an old request
 *  never lands on top of the change the user makes next. */
export async function answered<T>(requests: Promise<T>[]): Promise<T[]> {
  const results = await Promise.allSettled(requests)
  return results.map((r) => {
    if (r.status === 'rejected') throw r.reason
    return r.value
  })
}

/** Books `plan` for the job on `days`. New times come first and deletes last:
 *  a failure part-way never leaves the job with fewer runs than before.
 *  `keeping` hears, before the deletes, which member stays. */
export async function applyPlan(f: Family, plan: Plan, days: number[], cal: PlanWrites, now: Date, keeping: (stays: CalendarEvent | undefined) => void): Promise<void> {
  const title = titleFor(f)
  const status = f.events.some((e) => e.status === 'active') ? 'active' : 'paused'
  const made = await answered(plan.add.map((m) => cal.create(memberAt(f.events[0], m, days, title(m), status, now))))
  await answered(plan.retime.map((e) => cal.update(e.id, retimed(e, days))))
  keeping(f.events.find((e) => !plan.drop.includes(e)) ?? made[0])
  await answered(plan.drop.map((e) => cal.remove(e.id)))
}

/** Minutes after local midnight of each run `e` makes on the local day that
 *  starts at `day`, ascending, as if every run came `offset` minutes later. */
export function minutesOn(e: CalendarEvent, day: Date, offset = 0): number[] {
  const ms = offset * 60_000
  const end = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1)
  // A rule runs at most once a day; a 25-hour day can hold a second run.
  return occurrencesBetween(new Date(e.startAt), e.recurrence, new Date(day.getTime() - ms), new Date(end.getTime() - ms), 2)
    .map((d) => {
      const at = new Date(d.getTime() + ms)
      return at.getHours() * 60 + at.getMinutes()
    })
}

/** One member's change when its job moves. */
export interface Shift {
  e: CalendarEvent
  patch: Pick<CalendarEventInput, 'startAt' | 'endAt' | 'recurrence'> & { title?: string }
}

/** Every time of a weekly job moved `offset` minutes, the members kept with
 *  their ids and run history. A run pushed past midnight lands on the next
 *  day, so its weekdays move with it, and the gaps between the job's runs
 *  stay as they were. A member whose title names its own time ("PR digest
 *  09:07") is renamed to the new one. Each starts at its next run after
 *  `now` (`memberAt`), so the scheduler fires nothing at once. */
export function shiftPlan(f: Family, offset: number, now: Date): Shift[] {
  return f.events.map((e) => {
    const days = daysOf(e)
    if (!days) throw new Error(`${e.id} has no week to move`)
    const from = minuteOf(e)
    const minute = ((from + offset) % 1440 + 1440) % 1440
    const turn = Math.floor((from + offset) / 1440)
    const title = e.title.replace(hhmm(from), hhmm(minute))
    const next = memberAt(e, minute, days.map((d) => mod7(d + turn)), title, e.status, now)
    return { e, patch: { startAt: next.startAt, endAt: next.endAt, recurrence: next.recurrence, ...(title !== e.title ? { title } : {}) } }
  })
}
