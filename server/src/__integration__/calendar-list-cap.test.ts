/**
 * Finished agent tasks must not crowd live routines out of the two capped
 * calendar lists (`CAPPED_LIST_ORDER` in calendar.ts). The mistakes worth
 * catching: a cap that keeps old finished tasks and drops the routines booked
 * last, one that drops the task that finished last because it was booked long
 * ago, and one that drops a routine that runs today for a task booked far ahead.
 */
import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { pool } from '../db/pool.js'
import { runCli } from '../agents/cli.js'
import { buildApiTestApp, ensureSchemaOnce, resetAllTables, seedCompanyWithAgent, seedUserMembership, teardownAll } from './_helpers.js'

const USER_ID = 'u-routine-owner'
let server: Server
let baseUrl = ''

before(async () => {
  await ensureSchemaOnce()
  const app = await buildApiTestApp(USER_ID)
  await new Promise<void>((resolve) => {
    server = createServer(app).listen(0, () => {
      const address = server.address()
      if (address && typeof address === 'object') baseUrl = `http://127.0.0.1:${address.port}`
      resolve()
    })
  })
})
beforeEach(async () => { await resetAllTables() })
after(async () => { await teardownAll(server) })

/** `count` one-off agent tasks that ran when they started, one a minute from
 *  2026-01-01, and a routine booked before all of them that was cancelled after
 *  the last one ran. */
async function seedFinished(companyId: string, agentId: string, count: number): Promise<void> {
  await pool.query(
    `INSERT INTO calendar_events (id, company_id, created_by, kind, title, assignee_id, start_at, recurrence, status, updated_at)
     VALUES ('ce-cancelled-last', $1, $2, 'agent_task', 'Old round', $2, '2025-06-01T02:00:00Z', '{"freq":"daily","interval":1}'::jsonb, 'cancelled', '2026-03-01T00:00:00Z')`,
    [companyId, agentId],
  )
  await pool.query(
    `INSERT INTO calendar_events (id, company_id, created_by, kind, title, assignee_id, start_at, status, last_fired_at, updated_at)
     SELECT 'ce-done-' || n, $1, $2, 'agent_task', 'Deploy check ' || n, $2, at, 'done', at, at
       FROM generate_series(1, $3::int) AS n,
            LATERAL (SELECT TIMESTAMPTZ '2026-01-01T00:00:00Z' + n * INTERVAL '1 minute' AS at) AS t`,
    [companyId, agentId, count],
  )
}

/** A daily routine booked after every finished task, so it starts last. */
async function seedLive(companyId: string, agentId: string): Promise<string> {
  const id = 'ce-live-routine'
  await pool.query(
    `INSERT INTO calendar_events (id, company_id, created_by, kind, title, assignee_id, start_at, recurrence, status)
     VALUES ($1, $2, $3, 'agent_task', 'Growth round', $3, '2026-06-01T02:00:00Z', '{"freq":"daily","interval":1}'::jsonb, 'active')`,
    [id, companyId, agentId],
  )
  return id
}

test('[integration] the app list keeps a live routine and the tasks that finished last when finished tasks fill its cap', async () => {
  const { companyId, agentId } = await seedCompanyWithAgent()
  await seedUserMembership(USER_ID, companyId)
  await seedFinished(companyId, agentId, 1000)
  const live = await seedLive(companyId, agentId)

  const res = await fetch(`${baseUrl}/api/calendar/events`, { headers: { 'x-company-id': companyId } })
  assert.equal(res.status, 200)
  const { events } = await res.json() as { events: Array<{ id: string; startAt: string }> }
  assert.equal(events.length, 1000)
  assert.ok(events.some((e) => e.id === live), 'the routine that starts last is listed')
  // The tasks that finished last fill the rest, whenever they started; the ones that finished first give way.
  assert.ok(events.some((e) => e.id === 'ce-cancelled-last'), 'booked first, finished last')
  assert.ok(events.some((e) => e.id === 'ce-done-1000'))
  assert.ok(!events.some((e) => e.id === 'ce-done-1'))
  assert.deepEqual(events.map((e) => e.startAt), events.map((e) => e.startAt).sort(), 'still ordered by start')
})

test('[integration] cumora calendar list keeps a live routine and the tasks that finished last when finished tasks fill its cap', async () => {
  const { companyId, agentId } = await seedCompanyWithAgent()
  await seedFinished(companyId, agentId, 200)
  const live = await seedLive(companyId, agentId)

  const listed = await runCli(['--as', agentId, 'calendar', 'list', '--json'])
  assert.equal(listed.ok, true, listed.text)
  const rows = JSON.parse(listed.text) as Array<{ id: string; start_at: string }>
  assert.equal(rows.length, 200)
  assert.ok(rows.some((r) => r.id === live), 'the routine that starts last is listed')
  assert.ok(rows.some((r) => r.id === 'ce-cancelled-last'), 'booked first, finished last')
  assert.ok(rows.some((r) => r.id === 'ce-done-200'))
  assert.ok(!rows.some((r) => r.id === 'ce-done-1'))
  assert.deepEqual(rows.map((r) => r.start_at), rows.map((r) => r.start_at).sort(), 'still ordered by start')
})

test('[integration] both lists keep the routines that run soonest when live routines alone fill the cap', async () => {
  const { companyId, agentId } = await seedCompanyWithAgent()
  await seedUserMembership(USER_ID, companyId)
  // A round that has run every day since 2025, and a thousand one-off tasks still to run, a minute apart in 2027.
  await pool.query(
    `INSERT INTO calendar_events (id, company_id, created_by, kind, title, assignee_id, start_at, recurrence, status)
     VALUES ('ce-daily-round', $1, $2, 'agent_task', 'Daily round', $2, '2025-06-01T02:00:00Z', '{"freq":"daily","interval":1}'::jsonb, 'active')`,
    [companyId, agentId],
  )
  await pool.query(
    `INSERT INTO calendar_events (id, company_id, created_by, kind, title, assignee_id, start_at, status)
     SELECT 'ce-later-' || n, $1, $2, 'agent_task', 'Later ' || n, $2, TIMESTAMPTZ '2027-01-01T00:00:00Z' + n * INTERVAL '1 minute', 'active'
       FROM generate_series(1, 1000) AS n`,
    [companyId, agentId],
  )

  const res = await fetch(`${baseUrl}/api/calendar/events`, { headers: { 'x-company-id': companyId } })
  assert.equal(res.status, 200)
  const { events } = await res.json() as { events: Array<{ id: string }> }
  assert.equal(events.length, 1000)
  assert.ok(events.some((e) => e.id === 'ce-daily-round'), 'the round that runs today is listed')
  assert.ok(events.some((e) => e.id === 'ce-later-999'))
  assert.ok(!events.some((e) => e.id === 'ce-later-1000'), 'the task furthest ahead gives way')

  const listed = await runCli(['--as', agentId, 'calendar', 'list', '--json'])
  assert.equal(listed.ok, true, listed.text)
  const rows = JSON.parse(listed.text) as Array<{ id: string }>
  assert.equal(rows.length, 200)
  assert.ok(rows.some((r) => r.id === 'ce-daily-round'), 'the round that runs today is listed')
  assert.ok(rows.some((r) => r.id === 'ce-later-199'))
  assert.ok(!rows.some((r) => r.id === 'ce-later-200'), 'the task furthest ahead gives way')
})
