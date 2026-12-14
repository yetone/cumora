/**
 * The event form shows dates, times and weekdays on the viewer's clock and
 * saves UTC. A wrong conversion only shows far from UTC, where 08:00 is still
 * the day before in UTC, so this file runs in Seoul (UTC+9). Node rereads TZ
 * when it changes, and each test file runs in its own process.
 */
process.env.TZ = 'Asia/Seoul'

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { draftOf, inputOf, nextRuns, patchOf, type Draft } from '../src/next/sections/calendar/draft'
import type { CalendarEventInput } from '../src/api/client'
import type { CalendarEvent } from '../src/types'

const NOW = new Date('2026-12-14T00:00:00Z')
const draft = (patch: Partial<Draft>): Draft => ({ ...draftOf(null, undefined, NOW), title: 'Digest', kind: 'personal', ...patch })
const saved = (d: Draft): CalendarEventInput => {
  const out = inputOf(d)
  assert.ok('input' in out, `refused: ${'problem' in out ? out.problem : ''}`)
  return out.input
}
/** An agent's weekday job at 09:07 in Seoul (00:07 UTC, so the same weekdays). */
const job = (patch: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: 'e1', companyId: 'w1', createdBy: 'u1', kind: 'agent_task', title: 'Build monitor 09:07', description: null,
  assigneeId: 'iris', targetConversationId: 'r1', agentPrompt: 'check the build', startAt: '2026-12-14T00:07:00.000Z',
  endAt: null, allDay: false, recurrence: { freq: 'weekly', interval: 1, byweekday: [1, 2, 3, 4, 5] }, status: 'active',
  lastFiredAt: null, reminderMinutesBefore: null, reminderChannel: null, isPrivate: false,
  createdAt: '2026-12-01T00:00:00.000Z', updatedAt: '2026-12-01T00:00:00.000Z', ...patch,
})
/** Opens `was` in the form, changes `change`, and returns what Save sends. */
const edited = (was: CalendarEvent, change: Partial<Draft>): Partial<CalendarEventInput> => {
  const from = draftOf(was, undefined, NOW)
  const out = patchOf({ ...from, ...change }, from, was)
  assert.ok('patch' in out, `refused: ${'problem' in out ? out.problem : ''}`)
  return out.patch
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

  it('refuses an end before the start and sends nothing for an untouched event', () => {
    assert.deepEqual(inputOf(draft({ startDate: '2026-12-18', startTime: '18:00', endDate: '2026-12-18', endTime: '17:00' })), { problem: 'event.endBeforeStart' })
    assert.deepEqual(edited(job({ startAt: '2026-12-14T00:07:30.000Z' }), {}), {})
  })

  it('sends only the title when only the title of a 09:07 weekday job changes', () => {
    assert.deepEqual(edited(job(), { title: 'Build monitor 09:07 (eng)' }), { title: 'Build monitor 09:07 (eng)' })
    // An unassigned job keeps saving: the assignee is checked only when it is sent.
    assert.deepEqual(edited(job({ assigneeId: null }), { title: 'Orphan check' }), { title: 'Orphan check' })
  })

  it('moves a weekday job to 08:07 with its weekdays, which cross UTC midnight', () => {
    const patch = edited(job(), { startTime: '08:07' })
    assert.equal(patch.startAt, '2026-12-13T23:07:00.000Z')
    assert.deepEqual(patch.recurrence?.byweekday, [0, 1, 2, 3, 4])
    assert.deepEqual(Object.keys(patch).sort(), ['recurrence', 'startAt'])
  })

  it('keeps both an end date and a count until Ends changes', () => {
    const rule = { freq: 'daily' as const, interval: 1, until: '2027-01-31T14:59:59.999Z', count: 30 }
    const was = job({ recurrence: rule })
    assert.equal(draftOf(was, undefined, NOW).ends, 'both')
    assert.deepEqual(edited(was, { title: 'Renamed' }), { title: 'Renamed' })
    assert.deepEqual(edited(was, { interval: '2' }).recurrence, { ...rule, interval: 2 })
    assert.deepEqual(edited(was, { ends: 'until' }).recurrence, { ...rule, count: null })
  })

  it('keeps an end saved at local midnight until its date changes', () => {
    const midnight = '2026-12-22T15:00:00.000Z' // Dec 23 00:00 in Seoul
    const was = job({ recurrence: { freq: 'weekly', interval: 1, byweekday: [1, 2, 3, 4, 5], until: midnight } })
    assert.deepEqual(edited(was, { title: 'Renamed' }), { title: 'Renamed' })
    assert.equal(edited(was, { days: [1, 3] }).recurrence?.until, midnight)
    assert.equal(edited(was, { until: '2026-12-24' }).recurrence?.until, '2026-12-24T14:59:59.999Z')
  })

  it('checks a change of kind or of Ends whose stored fields stay the same', () => {
    const meeting = job({ kind: 'personal', assigneeId: null, targetConversationId: null, agentPrompt: null })
    const from = draftOf(meeting, undefined, NOW)
    assert.deepEqual(patchOf({ ...from, kind: 'agent_task' }, from, meeting), { problem: 'event.assigneeRequired' })
    assert.deepEqual(patchOf({ ...draftOf(job(), undefined, NOW), ends: 'until' }, draftOf(job(), undefined, NOW), job()), { problem: 'event.untilRequired' })
    assert.deepEqual(edited(job(), { kind: 'personal' }), { kind: 'personal', assigneeId: null, targetConversationId: null, agentPrompt: null })
  })

  it('keeps a 0-minute reminder that the form would refuse', () => {
    const was = job({ reminderMinutesBefore: 0, reminderChannel: 'toast' })
    assert.deepEqual(edited(was, { title: 'Renamed' }), { title: 'Renamed' })
    assert.deepEqual(edited(was, { channel: 'email' }), { reminderChannel: 'email' })
    const from = draftOf(was, undefined, NOW)
    assert.deepEqual(patchOf({ ...from, remindMinutes: '0', channel: 'both' }, from, was), { patch: { reminderChannel: 'both' } })
    assert.deepEqual(edited(was, { remindMinutes: '15' }), { reminderMinutesBefore: 15 })
  })
})
