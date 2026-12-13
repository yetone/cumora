/**
 * Routine families. Calendar repeats at most daily, so an agent that wants a
 * job several times a day books one event per time: a PR digest is eight
 * daily events that differ only in their hour, and "weekdays at 10:00 and
 * 15:00" is two weekly ones. A family is such a set (same agent and prompt,
 * titles that share a stem), shown as one job whatever times and days its
 * members run on. `scheduleOf` reads the set back as days and times in the
 * viewer's time zone.
 */
import type { CalendarEvent, Conversation } from '@/types'

/** Whether the event posts into `c`. One booked without a room posts into a
 *  1:1 room holding its creator and its assignee (`resolveTargetConversation`
 *  in server/src/calendar.ts). */
export function postsInto(e: CalendarEvent, c: Pick<Conversation, 'id' | 'kind' | 'members'>): boolean {
  if (e.targetConversationId) return e.targetConversationId === c.id
  return c.kind === 'direct' && c.members.length === 2 && e.assigneeId !== null
    && c.members.includes(e.createdBy) && c.members.includes(e.assigneeId)
}

export const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6]
/** Day sets with a name of their own (0 = Sunday). */
export const DAY_PRESETS = { daily: ALL_DAYS, weekdays: [1, 2, 3, 4, 5], weekends: [0, 6] }
export type DayPreset = keyof typeof DAY_PRESETS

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
 *  its local time moves an hour. Days and times are therefore read off the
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

/** The days of the week a member runs on, in the viewer's time zone
 *  (0 = Sunday), or null when it follows no weekly pattern. */
export function daysOf(e: CalendarEvent): number[] | null {
  const utc = utcDaysOf(e)
  if (!utc || utc === ALL_DAYS) return utc
  const shift = dayShift(runOf(e))
  return [...new Set(utc.map((d) => mod7(d + shift)))].sort(ascending)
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
  /** The days every time runs on (0 = Sunday, viewer's zone), or null when the
   *  times do not share their days. */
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
