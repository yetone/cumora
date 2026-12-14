/**
 * The Schedule section counts every agent run of a day in one walk per event
 * (occurrencesBetween). A walk that drifts from nextOccurrenceOnOrAfter, the
 * copy of the server dispatcher, shows counts the scheduler never fires.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { nextOccurrenceOnOrAfter, occurrencesBetween } from '../src/lib/recurrence'
import { rangeOf, runsByDay } from '../src/next/sections/calendar/model'
import type { CalendarEvent, RecurrenceRule } from '../src/types'

const stepwise = (seed: Date, rule: RecurrenceRule | null, from: Date, to: Date): Date[] => {
  const out: Date[] = []
  for (let cur = nextOccurrenceOnOrAfter(seed, rule, from); cur && cur < to; cur = rule ? nextOccurrenceOnOrAfter(seed, rule, new Date(cur.getTime() + 1)) : null) out.push(cur)
  return out
}

let seq = 0
const ev = (patch: Partial<CalendarEvent>): CalendarEvent => ({
  id: `e${++seq}`, companyId: 'c1', createdBy: 'me', kind: 'agent_task', title: 'Job', description: null,
  assigneeId: 'bot', targetConversationId: null, agentPrompt: 'check', startAt: '2026-11-01T03:07:00.000Z', endAt: null,
  allDay: false, recurrence: { freq: 'daily', interval: 1 }, status: 'active', lastFiredAt: null, reminderMinutesBefore: null,
  reminderChannel: null, isPrivate: false, createdAt: '2026-11-01T00:00:00.000Z', updatedAt: '2026-11-01T00:00:00.000Z', ...patch,
})

describe('schedule model', () => {
  it('walks the same runs as the dispatcher copy', () => {
    const seed = new Date('2026-01-31T08:30:00.000Z')
    const from = new Date('2026-03-01T00:00:00.000Z')
    const to = new Date('2026-07-01T00:00:00.000Z')
    const rules: Array<RecurrenceRule | null> = [
      null,
      { freq: 'daily', interval: 3 },
      { freq: 'weekly', interval: 2, byweekday: [1, 4] },
      { freq: 'monthly', interval: 1 },
      { freq: 'daily', interval: 1, until: '2026-03-10T00:00:00.000Z' },
      { freq: 'weekly', interval: 1, count: 40 },
    ]
    for (const rule of rules) assert.deepEqual(occurrencesBetween(seed, rule, from, to, 400), stepwise(seed, rule, from, to), JSON.stringify(rule))
  })

  it('counts active agent runs per local day, without paused or finished tasks or personal events', () => {
    const range = rangeOf('week', new Date(2026, 11, 15))
    const runs = runsByDay([
      ev({}),
      ev({ status: 'paused' }),
      ev({ kind: 'personal' }),
      ev({ recurrence: null, status: 'done', startAt: new Date(2026, 11, 15, 9).toISOString() }),
    ], range)
    assert.deepEqual(runs, [1, 1, 1, 1, 1, 1, 1])
  })
})
