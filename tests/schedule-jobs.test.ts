/**
 * The Agent jobs tab. Its load bar is how the maintainer finds the hours where
 * runs pile up, and "Starts at" is how they spread them, so the numbers must
 * add up and a move must land where the preview drew it. Seoul (UTC+9) is far
 * enough from UTC that 08:00 is the day before in UTC, which is where weekday
 * conversions break. Each test file runs in its own process.
 */
process.env.TZ = 'Asia/Seoul'

import assert from 'node:assert/strict'
import { after, before, describe, it, mock } from 'node:test'
import { translate } from '../src/lib/i18n'
import { describeRepeat, familiesOf, minuteOf, minutesOn, shiftPlan } from '../src/next/panel/routines'
import { byAgent, byDay, dayRuns, doneRows, inHour, liveRows, shiftedHours } from '../src/next/sections/calendar/jobRows'
import type { CalendarEvent } from '../src/types'

const NOW = '2026-12-15T02:20:00.000Z' // Tue 11:20 in Seoul
const WEEKDAYS = { freq: 'weekly' as const, interval: 1, byweekday: [1, 2, 3, 4, 5] }
let seq = 0
const ev = (patch: Partial<CalendarEvent>): CalendarEvent => ({
  id: `e${String(++seq).padStart(3, '0')}`, companyId: 'c1', createdBy: 'me', kind: 'agent_task', title: 'Job', description: null,
  assigneeId: 'bot', targetConversationId: 'r1', agentPrompt: 'check', startAt: '2026-12-01T00:07:00.000Z', endAt: null,
  allDay: false, recurrence: { freq: 'daily', interval: 1 }, status: 'active', lastFiredAt: null, reminderMinutesBefore: null,
  reminderChannel: null, isPrivate: false, createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...patch,
})
/** `h:m` on the viewer's clock on 1 December. */
const at = (h: number, m: number): string => new Date(2026, 11, 1, h, m).toISOString()
const day = (d: number): Date => new Date(2026, 11, d)

describe('agent jobs', () => {
  before(() => mock.timers.enable({ apis: ['Date'], now: Date.parse(NOW) }))
  after(() => mock.timers.reset())

  it('names the local weekdays of a rule stored on UTC ones', () => {
    // Monday 08:00 in Seoul is Sunday 23:00 UTC, and the server stores Sunday.
    const t = (k: Parameters<typeof translate>[1], v?: Record<string, string | number>) => translate('en', k, v)
    assert.equal(describeRepeat({ freq: 'weekly', interval: 1, byweekday: [0] }, new Date('2026-12-20T23:00:00.000Z'), t, 'en'), 'Every week on Mon')
    assert.equal(describeRepeat({ freq: 'weekly', interval: 2, byweekday: [0, 2] }, new Date('2026-12-20T23:00:00.000Z'), t, 'en'), 'Every 2 weeks on Mon, Wed')
  })

  it('moves every time of a job by the same offset, a run past midnight onto the next day', () => {
    const late = [21, 23].map((h) => ev({ title: `Digest ${h}:30`, startAt: at(h, 30), recurrence: WEEKDAYS }))
    const [job] = familiesOf(late)
    const plan = shiftPlan(job, 60, new Date(NOW))
    assert.deepEqual(plan.map((s) => s.e.id), job.events.map((e) => e.id))
    const moved = plan.map((s) => ({ ...s.e, ...s.patch }) as CalendarEvent)
    assert.deepEqual(moved.map((e) => e.title), ['Digest 22:30', 'Digest 00:30'])
    assert.deepEqual(moved.map(minuteOf), [22 * 60 + 30, 30])
    // 22:30 Seoul is 13:30 UTC, the same date: Mon-Fri. 00:30 Tue-Sat in Seoul is 15:30 UTC Mon-Fri.
    assert.deepEqual(moved.map((e) => e.recurrence?.byweekday), [[1, 2, 3, 4, 5], [1, 2, 3, 4, 5]])
    assert.deepEqual(minutesOn(moved[1], day(19)), [30], 'Saturday 00:30 is the Friday 23:30 run, an hour later')
    assert.deepEqual(minutesOn(moved[1], day(21)), [], 'and Monday 00:30 has none')
    for (const e of moved) assert.ok(Date.parse(e.startAt) > Date.parse(NOW), 'a past start would fire at once')
  })

  it('draws the load a move makes as the moved events will run', () => {
    const job = Array.from({ length: 10 }, (_, k) => ev({ title: `Sync ${9 + k}:50`, startAt: at(9 + k, 50), recurrence: WEEKDAYS }))
    const other = ev({ title: 'Digest', agentPrompt: 'other', startAt: at(13, 5) })
    const events = [...job, other]
    const rows = liveRows(events)
    const [family] = familiesOf(job)
    const plan = shiftPlan(family, -110, new Date(NOW))
    const moved = events.map((e) => {
      const s = plan.find((p) => p.e.id === e.id)
      return s ? ({ ...e, ...s.patch } as CalendarEvent) : e
    })
    for (const d of [16, 17, 18, 19, 20, 21, 22]) {
      const want = dayRuns(liveRows(moved), day(d)).hours
      assert.deepEqual(shiftedHours(dayRuns(rows, day(d)), family, day(d), -110), want, `December ${d}`)
    }
  })

  it('lists, for an hour, exactly the rows its bar counts', () => {
    const events = [
      ...Array.from({ length: 24 }, (_, h) => ev({ title: `Monitor ${h}`, startAt: at(h, 7), agentPrompt: 'watch' })),
      ev({ title: 'Digest am', agentPrompt: 'digest', startAt: at(13, 40), recurrence: WEEKDAYS }),
      ev({ title: 'Paused', agentPrompt: 'p', startAt: at(13, 20), status: 'paused' }),
      ev({ title: 'Once', recurrence: null, agentPrompt: 'once', startAt: new Date(2026, 11, 15, 13, 1).toISOString() }),
      ev({ title: 'Every other day', agentPrompt: 'x', recurrence: { freq: 'daily', interval: 2 }, startAt: at(13, 30) }),
    ]
    const rows = liveRows(events)
    const runs = dayRuns(rows, day(15))
    for (let h = 0; h < 24; h++) {
      const listed = inHour(rows, runs, h)
      const counted = listed.reduce((n, r) => n + (runs.on.get(r.key) ?? []).filter((m) => Math.floor(m / 60) === h).length, 0)
      assert.equal(counted, runs.hours[h], `hour ${h}`)
    }
    assert.deepEqual(inHour(rows, runs, 13).map((r) => r.f.title), ['Once', 'Monitor', 'Every other day', 'Digest am'])
  })

  it('keeps every live agent task in a row, whoever runs it', () => {
    const events = [
      ev({ title: 'No prompt', agentPrompt: null }),
      ev({ title: 'Human', assigneeId: 'ann' }),
      ev({ title: 'Nobody', assigneeId: null, agentPrompt: 'n' }),
      ev({ title: 'All day', allDay: true, agentPrompt: 'a' }),
      ev({ title: 'Gone agent', assigneeId: 'departed', agentPrompt: 'g' }),
      ev({ title: 'Ended', recurrence: { freq: 'daily', interval: 1, until: '2026-12-05T00:00:00.000Z' }, agentPrompt: 'e' }),
      ev({ title: 'Passed one-off', recurrence: null, status: 'paused', startAt: '2026-11-20T01:00:00.000Z' }),
      ev({ title: 'Monthly', recurrence: { freq: 'monthly', interval: 1 }, agentPrompt: 'm' }),
      ev({ title: 'Ten times', recurrence: { freq: 'daily', interval: 1, count: 10 }, agentPrompt: 'c' }),
      ev({ title: 'Done', status: 'done' }),
      ev({ title: 'Cancelled', status: 'cancelled' }),
      ev({ title: 'Meeting', kind: 'personal' }),
    ]
    const rows = liveRows(events)
    assert.deepEqual(rows.flatMap((r) => r.f.events.map((e) => e.title)).sort(), events.slice(0, 9).map((e) => e.title).sort())
    assert.deepEqual(rows.filter((r) => r.kind === 'series').map((r) => r.f.title).sort(), ['Monthly', 'Ten times'])
    const groups = byAgent(rows, (id) => ({ ann: 'Ann', bot: 'Bot' })[id] ?? id)
    assert.deepEqual(groups.map((g) => g.agent), ['ann', 'bot', 'departed', null])
  })

  it('lists every finished task, the latest to run first, under the local day it ran', () => {
    const events = [
      ev({ title: 'Three days ago', status: 'done', lastFiredAt: '2026-12-12T01:00:00.000Z' }),
      ev({ title: 'Today early', status: 'done', lastFiredAt: '2026-12-14T15:30:00.000Z' }), // Tue 00:30 in Seoul
      ev({ title: 'Monday late', status: 'done', lastFiredAt: '2026-12-14T14:30:00.000Z' }), // Mon 23:30 in Seoul
      ev({ title: 'Never ran', status: 'done', updatedAt: '2026-12-13T03:00:00.000Z' }),
      ev({ title: 'Still active', lastFiredAt: '2026-12-15T00:00:00.000Z' }),
      ev({ title: 'Personal', kind: 'personal', status: 'done', lastFiredAt: '2026-12-15T00:00:00.000Z' }),
    ]
    const rows = doneRows(events)
    assert.deepEqual(rows.map((r) => r.f.title), ['Today early', 'Monday late', 'Never ran', 'Three days ago'])
    assert.deepEqual(byDay(rows).map((g) => [g.day.getDate(), g.rows.length]), [[15, 1], [14, 1], [13, 1], [12, 1]])
  })
})
