/**
 * The Routines tab folds the events an agent books for one job into one row
 * and reads its week back. A wrong fold shows 24 rows for an hourly job, or one
 * row for two different jobs, and the screen still looks plausible.
 */
import assert from 'node:assert/strict'
import { after, before, describe, it, mock } from 'node:test'
import {
  applyPlan, daysOf, familiesOf, memberAt, minuteOf, nextExpiry, planFor, postsInto, RECENT_MS, recentOf, retimed, rhythmOf,
  scheduleOf, timePresetOf, timesFor, titleFor, hhmm, type PlanWrites,
} from '../src/next/panel/routines'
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

/**
 * The schedule planner books, moves and deletes real calendar events. The
 * server counts `byweekday` on the UTC date, so a member booked for the wrong
 * day only shows up in a time zone far from UTC: run this file under
 * TZ=Asia/Kolkata and TZ=America/Los_Angeles as well. The clock is pinned to
 * the day the tests book on, because a member reads its time at its next run
 * and a run after a clock change would move it an hour.
 */
describe('routine schedule planner', () => {
  const NOW = '2026-12-02T10:00:00.000Z'
  before(() => mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) }))
  after(() => mock.timers.reset())
  const WEEKDAYS = [1, 2, 3, 4, 5]
  const WEEKENDS = [0, 6]
  const ALL = [0, 1, 2, 3, 4, 5, 6]
  const booked = (input: ReturnType<typeof memberAt>): CalendarEvent => ev({ ...input, id: `b${++seq}` })

  it('reads a preset back from the times it makes, keeping the minute of the hour', () => {
    assert.deepEqual(timesFor(7, 6), [7, 367, 727, 1087])
    assert.deepEqual(timesFor(9 * 60 + 7, 'business'), Array.from({ length: 10 }, (_, k) => (9 + k) * 60 + 7))
    assert.equal(timePresetOf(timesFor(37, 3)), 3)
    assert.equal(timePresetOf(timesFor(547, 'business')), 'business')
    assert.equal(timePresetOf([0, 360]), null)
  })

  it('books a new time on the days and at the minute asked, on the viewer clock', () => {
    const t = ev({})
    const now = new Date(NOW)
    for (const [minute, days] of [[9 * 60 + 7, WEEKDAYS], [30, WEEKENDS], [23 * 60 + 45, [3]], [12 * 60, ALL]] as const) {
      const e = booked(memberAt(t, minute, [...days], 'Job', 'active', now))
      assert.ok(Date.parse(e.startAt) > now.getTime(), 'a past start would fire at once')
      assert.equal(minuteOf(e), minute)
      assert.deepEqual(daysOf(e), days)
    }
  })

  it('moves a member to new days without moving its time', () => {
    // 20:30 UTC is the next day in Kolkata and Seoul, the same day in Los Angeles.
    const e = ev({ startAt: '2026-12-01T20:30:00.000Z', endAt: '2026-12-01T21:00:00.000Z' })
    for (const days of [WEEKDAYS, WEEKENDS, ALL]) {
      const patch = retimed(e, days)
      const moved = ev({ ...e, ...patch })
      assert.equal(minuteOf(moved), minuteOf(e))
      assert.deepEqual(daysOf(moved), days)
      assert.equal(Date.parse(patch.endAt!) - Date.parse(patch.startAt), 30 * 60_000)
    }
    assert.deepEqual(retimed(ev({ recurrence: { freq: 'daily', interval: 1, until: '2027-01-01T00:00:00.000Z' } }), WEEKDAYS).recurrence.until, '2027-01-01T00:00:00.000Z')
  })

  it('plans an hourly job down to every 3 hours on weekdays', () => {
    const [job] = familiesOf(hourly)
    const week = scheduleOf(job)!
    const plan = planFor(job, timesFor(week.times[0], 3), WEEKDAYS)
    assert.equal(plan.add.length, 0)
    assert.equal(plan.drop.length, 16)
    assert.equal(plan.retime.length, 8)
  })

  it('keeps one member per time and drops a second one at the same time', () => {
    const a = ev({ title: 'Digest 1' })
    const b = ev({ title: 'Digest 2' })
    const [job] = familiesOf([a, b])
    const plan = planFor(job, [minuteOf(a)], ALL)
    assert.deepEqual(plan.drop.map((e) => e.id), [job.events[1].id])
    assert.equal(plan.retime.length, 0)
    assert.equal(plan.add.length, 0)
  })

  it('books new times first and deletes last, naming a member that stays before any delete', async () => {
    const members = ['00:07', '12:07', '13:07'].map((t) => ev({ title: 'Sweep', status: 'paused', startAt: `2026-12-01T${t}:00.000Z` }))
    const [job] = familiesOf(members)
    const plan = planFor(job, timesFor(minuteOf(job.events[0]), 6), WEEKDAYS)
    assert.ok(plan.add.length > 0 && plan.drop.length > 0 && plan.retime.length > 0)
    const calls: string[] = []
    const cal: PlanWrites = {
      create: async (input) => { calls.push('create'); assert.equal(input.status, 'paused'); return booked(input) },
      update: async (id) => { calls.push(`update ${id}`) },
      remove: async (id) => { calls.push(`remove ${id}`) },
    }
    await applyPlan(job, plan, WEEKDAYS, cal, new Date(NOW), (stays) => {
      assert.ok(stays && !plan.drop.includes(stays))
      calls.push('keep')
    })
    const kinds = calls.map((c) => c.split(' ')[0])
    const order = ['create', 'update', 'keep', 'remove']
    assert.deepEqual(kinds, [...kinds].sort((x, y) => order.indexOf(x) - order.indexOf(y)))
    assert.equal(kinds.filter((k) => k === 'create').length, plan.add.length)
    assert.equal(kinds.filter((k) => k === 'remove').length, plan.drop.length)
  })

  it('names a new time the way every member names its own', () => {
    const at = (h: number) => ev({ startAt: `2026-12-01T${String(h).padStart(2, '0')}:07:00.000Z` })
    const named = [at(1), at(9)].map((e) => ({ ...e, title: `Digest ${hhmm(minuteOf(e))} KST` }))
    const [job] = familiesOf(named)
    assert.equal(titleFor(job)(14 * 60 + 7), 'Digest 14:07 KST')
    const [plain] = familiesOf([{ ...at(1), title: 'Digest morning' }, { ...at(9), title: 'Digest evening' }])
    assert.equal(titleFor(plain)(60), plain.title)
  })

  it('keeps a finished routine for a day, newest first', () => {
    const now = Date.parse('2026-12-02T12:00:00.000Z')
    const ago = (h: number) => new Date(now - h * 3_600_000).toISOString()
    const done = (h: number, fired = true) => ev({ status: 'done', recurrence: null, updatedAt: ago(h), lastFiredAt: fired ? ago(h) : null })
    const [a, b, old, unfired] = [done(5), done(1), done(25), done(2, false)]
    const recent = recentOf([a, b, old, unfired, ev({})], now)
    assert.deepEqual(recent.map((e) => e.id), [b.id, a.id])
    assert.equal(nextExpiry(recent), Date.parse(a.updatedAt) + RECENT_MS)
    assert.equal(nextExpiry([]), null)
  })
})
