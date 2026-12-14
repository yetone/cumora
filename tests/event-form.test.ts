/**
 * The event form shows dates, times and weekdays on the viewer's clock and
 * saves UTC. A wrong conversion only shows far from UTC, where 08:00 is still
 * the day before in UTC, so this file runs in Seoul (UTC+9). Node rereads TZ
 * when it changes, and each test file runs in its own process.
 */
process.env.TZ = 'Asia/Seoul'

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { draftOf, inputOf, nextRuns, type Draft } from '../src/next/sections/calendar/draft'
import type { CalendarEventInput } from '../src/api/client'
import type { CalendarEvent } from '../src/types'

const NOW = new Date('2026-12-14T00:00:00Z')
const draft = (patch: Partial<Draft>): Draft => ({ ...draftOf(null, undefined, NOW), title: 'Digest', kind: 'personal', ...patch })
const saved = (d: Draft, was: CalendarEvent | null = null): CalendarEventInput => {
  const out = inputOf(d, was)
  assert.ok('input' in out, `refused: ${'problem' in out ? out.problem : ''}`)
  return out.input
}
const local = (d: Date): string => `${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`

describe('event form', () => {
  it('stores a Seoul Monday 08:00 weekly rule on the UTC Sunday and reads it back as Monday', () => {
    const d = draft({ startDate: '2026-12-21', startTime: '08:00', repeat: true, freq: 'weekly', days: [1] })
    const input = saved(d)
    assert.equal(input.startAt, '2026-12-20T23:00:00.000Z')
    assert.deepEqual(input.recurrence?.byweekday, [0])
    const back = draftOf({ ...(input as CalendarEvent), id: 'e1' }, undefined, NOW)
    assert.deepEqual(back.days, [1])
    const runs = nextRuns(new Date(input.startAt), input.recurrence ?? null, NOW, 3)
    assert.deepEqual(runs.map((r) => [r.getDay(), r.getHours()]), [[1, 8], [1, 8], [1, 8]])
  })

  it('keeps the runs on the last day of a series that ends on a date', () => {
    const d = draft({ startDate: '2026-12-18', startTime: '18:00', repeat: true, freq: 'daily', ends: 'until', until: '2026-12-20' })
    const input = saved(d)
    const runs = nextRuns(new Date(input.startAt), input.recurrence ?? null, NOW, 5)
    assert.deepEqual(runs.map(local), ['18 18:00', '19 18:00', '20 18:00'])
    assert.equal(draftOf({ ...(input as CalendarEvent), id: 'e1' }, undefined, NOW).until, '2026-12-20')
  })

  it('runs an all-day event from 00:00 on its first day to 23:59 on its last', () => {
    const input = saved(draft({ allDay: true, startDate: '2026-12-18', startTime: '09:30', endDate: '2026-12-19', endTime: '10:00' }))
    assert.equal(local(new Date(input.startAt)), '18 0:00')
    assert.equal(local(new Date(input.endAt ?? '')), '19 23:59')
  })

  it('refuses an end before the start and saves an untouched event as it was', () => {
    assert.deepEqual(inputOf(draft({ startDate: '2026-12-18', startTime: '18:00', endDate: '2026-12-18', endTime: '17:00' }), null), { problem: 'event.endBeforeStart' })
    const was = { ...(saved(draft({ startDate: '2026-12-18', startTime: '18:07', repeat: true, freq: 'weekly', days: [1, 3] })) as CalendarEvent), id: 'e1', startAt: '2026-12-18T09:07:30.000Z' }
    const again = saved({ ...draftOf(was, undefined, NOW), title: 'Renamed' }, was)
    assert.equal(again.startAt, was.startAt)
    assert.deepEqual(again.recurrence, was.recurrence)
  })
})
