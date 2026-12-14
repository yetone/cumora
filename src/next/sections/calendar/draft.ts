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

export type RepeatEnd = 'never' | 'until' | 'count'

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
    ends: r?.until ? 'until' : r?.count ? 'count' : 'never',
    until: r?.until ? dateText(new Date(r.until)) : '',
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

/** The draft's repeat rule for a series starting at `start`, or null for a one-off. */
export function ruleOf(d: Draft, start: Date): RecurrenceRule | null {
  if (!d.repeat) return null
  return {
    freq: d.freq,
    interval: atLeastOne(d.interval),
    ...(d.freq === 'weekly' && d.days.length ? { byweekday: utcWeekdays(d.days, start) } : {}),
    until: d.ends === 'until' && d.until ? untilEndOf(d.until) : null,
    count: d.ends === 'count' ? atLeastOne(d.count) : null,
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

/** The event to save, or the message for what is missing. */
export function inputOf(d: Draft, was: CalendarEvent | null): { input: CalendarEventInput } | { problem: MessageKey } {
  const title = d.title.trim()
  if (!title) return { problem: 'event.titleRequired' }
  const { start, end } = boundsOf(d, was)
  if (Number.isNaN(start.getTime())) return { problem: 'event.startTimeRequired' }
  if (end && !(end.getTime() >= start.getTime())) return { problem: 'event.endBeforeStart' }
  if (d.repeat && d.ends === 'until' && !d.until) return { problem: 'event.untilRequired' }
  const minutes = Number(d.remindMinutes)
  if (d.remind && !(Number.isInteger(minutes) && minutes >= 1 && minutes <= MAX_REMINDER_MINUTES)) return { problem: 'event.reminderRange' }
  const task = d.kind === 'agent_task'
  if (task && !d.assigneeId) return { problem: 'event.assigneeRequired' }
  return {
    input: {
      title,
      kind: d.kind,
      description: d.description.trim() || null,
      assigneeId: task ? d.assigneeId : null,
      targetConversationId: task ? d.targetConversationId : null,
      agentPrompt: task ? d.agentPrompt.trim() || null : null,
      startAt: start.toISOString(),
      endAt: end ? end.toISOString() : null,
      allDay: d.allDay,
      recurrence: ruleOf(d, start),
      reminderMinutesBefore: d.remind ? minutes : null,
      reminderChannel: d.remind ? d.channel : null,
      isPrivate: d.isPrivate,
    },
  }
}
