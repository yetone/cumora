/**
 * The Routines tab folds the events an agent books for one job into one row
 * and reads its week back. A wrong fold shows 24 rows for an hourly job, or one
 * row for two different jobs, and the screen still looks plausible.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { familiesOf, postsInto, rhythmOf, scheduleOf } from '../src/next/panel/routines'
import type { CalendarEvent, RecurrenceRule } from '../src/types'

let seq = 0
const DAILY: RecurrenceRule = { freq: 'daily', interval: 1 }
const ev = (patch: Partial<CalendarEvent>): CalendarEvent => ({
  id: `e${++seq}`, companyId: 'c1', createdBy: 'me', kind: 'agent_task', title: 'Job', description: null,
  assigneeId: 'bot', targetConversationId: 'r1', agentPrompt: 'check', startAt: '2026-12-01T00:07:00.000Z', endAt: null,
  allDay: false, recurrence: DAILY, status: 'active', lastFiredAt: null, reminderMinutesBefore: null, reminderChannel: null,
  isPrivate: false, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...patch,
})
const hourly = Array.from({ length: 24 }, (_, h) => ev({
  title: `Monitor ${String(h).padStart(2, '0')}:07 KST`,
  startAt: new Date(Date.UTC(2026, 11, 1, h, 7)).toISOString(),
  agentPrompt: 'watch the threads',
}))

describe('room routines', () => {
  it('folds an hourly job into one row named by the shared title', () => {
    const [job, ...rest] = familiesOf(hourly)
    assert.equal(rest.length, 0)
    assert.equal(job.title, 'Monitor')
    assert.equal(job.events.length, 24)
    const week = scheduleOf(job)
    assert.ok(week)
    assert.deepEqual(week.days, [0, 1, 2, 3, 4, 5, 6])
    assert.deepEqual(rhythmOf(week.times), { kind: 'step', minutes: 60 })
  })

  it('keeps jobs with different prompts or agents apart', () => {
    const a = ev({ title: 'Digest 09:00' })
    const b = ev({ title: 'Digest 18:00', agentPrompt: 'something else' })
    const c = ev({ title: 'Digest 21:00', assigneeId: 'other' })
    assert.equal(familiesOf([a, b, c]).length, 3)
  })

  it('reads two times a day as named times', () => {
    const am = ev({ startAt: '2026-12-01T00:00:00.000Z' })
    const pm = ev({ startAt: '2026-12-01T06:00:00.000Z' })
    const [job] = familiesOf([am, pm])
    assert.equal(rhythmOf(scheduleOf(job)!.times).kind, 'times')
  })

  it('has no week for a series that runs every other day', () => {
    const [job] = familiesOf([ev({ recurrence: { freq: 'daily', interval: 2 } })])
    assert.equal(scheduleOf(job), null)
  })

  it('posts into its own room, or a 1:1 of its creator and assignee', () => {
    const room = { id: 'r1', kind: 'group' as const, members: ['me', 'bot'] }
    const dm = { id: 'd1', kind: 'direct' as const, members: ['me', 'bot'] }
    assert.equal(postsInto(ev({}), room), true)
    assert.equal(postsInto(ev({}), dm), false)
    assert.equal(postsInto(ev({ targetConversationId: null }), dm), true)
    assert.equal(postsInto(ev({ targetConversationId: null }), room), false)
  })
})
