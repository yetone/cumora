/**
 * The event form's values and their conversion to and from a calendar event.
 * The form holds what the viewer sees: dates, times and weekdays on their own
 * clock. The server keeps instants in UTC and counts a weekly rule's
 * `byweekday` on the UTC date of each run, so the conversion happens here, at
 * the start the form saves.
 */
import type { CalendarEventInput } from '@/api/client'
import type { MessageKey } from '@/lib/i18n'
import { nextOccurrenceOnOrAfter } from '@/lib/recurrence'
import type { CalendarEvent, CalendarEventKind, CalendarReminderChannel, RecurrenceRule } from '@/types'
import { localWeekdays, utcWeekdays } from '../../panel/routines'

/** What a calendar gesture fills in for a new event. */
export interface Prefill {
  startAt: Date
  endAt?: Date | null
  allDay?: boolean
  kind?: CalendarEventKind
}

/** `both` is a stored rule that ends on a date or after a count, whichever
 *  comes first: the form shows and keeps it until "Ends" is changed. */
export type RepeatEnd = 'never' | 'until' | 'count' | 'both'

export interface Draft {
  title: string
  kind: CalendarEventKind
  allDay: boolean
  /** `YYYY-MM-DD` and `HH:mm` on the viewer's clock, as date and time inputs hold them. */
  startDate: string
  startTime: string
  /** Empty when the event has no end. */
  endDate: string
  endTime: string
  repeat: boolean
  freq: RecurrenceRule['freq']
  /** Number fields keep the typed text, so a field can be cleared to type anew. */
  interval: string
  /** Weekdays on the viewer's clock (0 = Sunday). None means the start's own. */
  days: number[]
  ends: RepeatEnd
  /** The last local day the series runs on. */
  until: string
  /** The stored bound, kept while `until` still shows its date: the old
   *  editor saved local midnight, which drops that day's runs. */
  untilAt: string | null
  count: string
  remind: boolean
  remindMinutes: string
  channel: CalendarReminderChannel
  assigneeId: string | null
  targetConversationId: string | null
  agentPrompt: string
  description: string
  isPrivate: boolean
}

/** The API refuses a reminder more than two weeks ahead (server/src/api/router.ts),
 *  and the scheduler skips one at 0 minutes (server/src/calendar.ts). */
export const MAX_REMINDER_MINUTES = 14 * 24 * 60

const pad = (n: number): string => String(n).padStart(2, '0')
export const dateText = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
export const timeText = (d: Date): string => `${pad(d.getHours())}:${pad(d.getMinutes())}`
/** `date` at `time` on the viewer's clock: a date-time without an offset parses as local time. */
const instant = (date: string, time: string): Date => new Date(`${date}T${time}`)
const atLeastOne = (text: string): number => Math.max(1, Math.floor(Number(text)) || 1)

/** The next quarter hour after `now` (14:00 → 14:15), where a new event starts. */
export function nextQuarter(now: Date): Date {
  const d = new Date(now)
  d.setSeconds(0, 0)
  d.setMinutes(d.getMinutes() + 15 - (d.getMinutes() % 15))
  return d
}

export function draftOf(e: CalendarEvent | null, prefill: Prefill | undefined, now: Date): Draft {
  const start = e ? new Date(e.startAt) : prefill?.startAt ?? nextQuarter(now)
  const end = e ? (e.endAt ? new Date(e.endAt) : null) : prefill?.endAt ?? null
  const r = e?.recurrence ?? null
  return {
    title: e?.title ?? '',
    kind: e?.kind ?? prefill?.kind ?? 'agent_task',
    allDay: e?.allDay ?? prefill?.allDay ?? false,
    startDate: dateText(start),
    startTime: timeText(start),
    endDate: end ? dateText(end) : '',
    endTime: end ? timeText(end) : '',
    repeat: r !== null,
    freq: r?.freq ?? 'weekly',
    interval: String(r?.interval ?? 1),
    days: r?.freq === 'weekly' && r.byweekday?.length ? localWeekdays(r.byweekday, start) : [],
    ends: r?.until && r.count ? 'both' : r?.until ? 'until' : r?.count ? 'count' : 'never',
    until: r?.until ? dateText(new Date(r.until)) : '',
    untilAt: r?.until ?? null,
    count: String(r?.count ?? 10),
    remind: e?.reminderMinutesBefore != null && !!e.reminderChannel,
    remindMinutes: String(e?.reminderMinutesBefore ?? 10),
    channel: e?.reminderChannel ?? 'toast',
    assigneeId: e?.assigneeId ?? null,
    targetConversationId: e?.targetConversationId ?? null,
    agentPrompt: e?.agentPrompt ?? '',
    description: e?.description ?? '',
    isPrivate: e?.isPrivate ?? false,
  }
}

/** When the draft starts and ends. An all-day event runs from 00:00 on its
 *  first day to 23:59 on its last. A time the viewer left as it was keeps its
 *  seconds, so saving another field never moves the series. */
export function boundsOf(d: Draft, was: CalendarEvent | null): { start: Date; end: Date | null } {
  const kept = was?.allDay === d.allDay ? was : null
  const pick = (iso: string | null | undefined, date: string, time: string): Date => {
    const old = iso ? new Date(iso) : null
    return old && dateText(old) === date && (d.allDay || timeText(old) === time) ? old : instant(date, time)
  }
  const [from, to] = d.allDay ? ['00:00', '23:59'] : [d.startTime, d.endTime || d.startTime]
  return {
    start: pick(kept?.startAt, d.startDate, from),
    end: d.endDate ? pick(kept?.endAt, d.endDate, to) : null,
  }
}

/** A series that ends on `date` runs through that whole day on the viewer's
 *  clock: the server's bound is an inclusive instant. */
export const untilEndOf = (date: string): string => instant(date, '23:59:59.999').toISOString()

export const endsOn = (d: Draft): boolean => d.ends === 'until' || d.ends === 'both'
export const endsAfter = (d: Draft): boolean => d.ends === 'count' || d.ends === 'both'

/** The draft's repeat rule for a series starting at `start`, or null for a one-off. */
export function ruleOf(d: Draft, start: Date): RecurrenceRule | null {
  if (!d.repeat) return null
  const kept = d.untilAt !== null && dateText(new Date(d.untilAt)) === d.until
  return {
    freq: d.freq,
    interval: atLeastOne(d.interval),
    ...(d.freq === 'weekly' && d.days.length ? { byweekday: utcWeekdays(d.days, start) } : {}),
    until: endsOn(d) && d.until ? (kept ? d.untilAt : untilEndOf(d.until)) : null,
    count: endsAfter(d) ? atLeastOne(d.count) : null,
  }
}

/** The next `n` runs on or after `now` of a series that starts at `start`. */
export function nextRuns(start: Date, rule: RecurrenceRule | null, now: Date, n: number): Date[] {
  const runs: Date[] = []
  for (let from = now; runs.length < n; ) {
    const run = nextOccurrenceOnOrAfter(start, rule, from)
    if (!run) break
    runs.push(run)
    from = new Date(run.getTime() + 1)
  }
  return runs
}

/** Every field of the event the draft describes. */
function wireOf(d: Draft, was: CalendarEvent | null): CalendarEventInput {
  const { start, end } = boundsOf(d, was)
  const valid = !Number.isNaN(start.getTime())
  const task = d.kind === 'agent_task'
  return {
    title: d.title.trim(),
    kind: d.kind,
    description: d.description.trim() || null,
    assigneeId: task ? d.assigneeId : null,
    targetConversationId: task ? d.targetConversationId : null,
    agentPrompt: task ? d.agentPrompt.trim() || null : null,
    startAt: valid ? start.toISOString() : '',
    endAt: end && !Number.isNaN(end.getTime()) ? end.toISOString() : null,
    allDay: d.allDay,
    recurrence: valid ? ruleOf(d, start) : null,
    reminderMinutesBefore: d.remind ? Number(d.remindMinutes) : null,
    reminderChannel: d.remind ? d.channel : null,
    isPrivate: d.isPrivate,
  }
}

type Field = keyof CalendarEventInput

/** The message for the first field in `sent` the draft cannot save. A stored
 *  event never lacks its end date, so that is checked whether sent or not:
 *  picking "On a date" without one leaves the rule as it was. */
function problemOf(d: Draft, was: CalendarEvent | null, sent: (k: Field) => boolean): MessageKey | null {
  const { start, end } = boundsOf(d, was)
  const minutes = Number(d.remindMinutes)
  if (sent('title') && !d.title.trim()) return 'event.titleRequired'
  if (sent('startAt') && Number.isNaN(start.getTime())) return 'event.startTimeRequired'
  if ((sent('startAt') || sent('endAt')) && end && !(end.getTime() >= start.getTime())) return 'event.endBeforeStart'
  if (d.repeat && endsOn(d) && !d.until) return 'event.untilRequired'
  if (sent('reminderMinutesBefore') && d.remind && !(Number.isInteger(minutes) && minutes >= 1 && minutes <= MAX_REMINDER_MINUTES)) return 'event.reminderRange'
  if ((sent('kind') || sent('assigneeId')) && d.kind === 'agent_task' && !d.assigneeId) return 'event.assigneeRequired'
  return null
}

/** A new event to save, or the message for what is missing. */
export function inputOf(d: Draft): { input: CalendarEventInput } | { problem: MessageKey } {
  const problem = problemOf(d, null, () => true)
  return problem ? { problem } : { input: wireOf(d, null) }
}

/** The fields of `was` the viewer changed, from `from`, the draft the form
 *  opened with. A field goes out only when its value differs from what the
 *  same conversion makes of `from`, so a value the form cannot show as stored
 *  (an end date and a count, local midnight, a 0-minute reminder) stays as it
 *  was. A moved start changes the rule when the UTC weekdays it counts move.
 *  Only the fields sent are checked. */
export function patchOf(d: Draft, from: Draft, was: CalendarEvent): { patch: Partial<CalendarEventInput> } | { problem: MessageKey } {
  const before = wireOf(from, was)
  const after = wireOf(d, was)
  const fields = (Object.keys(after) as Field[]).filter((k) => JSON.stringify(after[k]) !== JSON.stringify(before[k]))
  const problem = problemOf(d, was, (k) => fields.includes(k))
  return problem ? { problem } : { patch: Object.fromEntries(fields.map((k) => [k, after[k]])) }
}
