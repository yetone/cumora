import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { after, before, beforeEach, test } from 'node:test'
import { pool } from '../db/pool.js'
import { drainWorkspaceCleanupJobs } from '../workspace-cleanup.js'
import { buildApiTestApp, ensureSchemaOnce, resetAllTables, teardownAll } from './_helpers.js'

const OWNER_ID = 'u-asks-owner'
const COMPANY_ID = 'co-asks'
const OTHER_COMPANY_ID = 'co-asks-other'
const AGENT_ID = 'agent-asks'
const OTHER_AGENT_ID = 'agent-asks-other'
let ownerServer: Server
let ownerBase = ''

before(async () => {
  await ensureSchemaOnce()
  const app = await buildApiTestApp(OWNER_ID)
  await new Promise<void>((resolve) => {
    ownerServer = createServer(app).listen(0, () => {
      const address = ownerServer.address()
      assert.ok(address && typeof address === 'object')
      ownerBase = `http://127.0.0.1:${address.port}`
      resolve()
    })
  })
})

beforeEach(async () => { await resetAllTables() })
after(async () => { await teardownAll(ownerServer) })

async function seedWorkspaces(): Promise<void> {
  await pool.query(
    `INSERT INTO users (id, email, display_name, tier) VALUES ($1, $2, $1, 'pro')`,
    [OWNER_ID, `${OWNER_ID}@test.local`],
  )
  for (const [companyId, agentId] of [[COMPANY_ID, AGENT_ID], [OTHER_COMPANY_ID, OTHER_AGENT_ID]]) {
    await pool.query(
      `INSERT INTO companies (id, name, slug, owner_user_id) VALUES ($1, $2, $1, $3)`,
      [companyId, `Workspace ${companyId}`, OWNER_ID],
    )
    await pool.query(
      `INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'owner')`,
      [companyId, OWNER_ID],
    )
    await pool.query(
      `INSERT INTO participants
         (id, company_id, kind, name, role, initial, avatar_bg, status, system_prompt)
       VALUES ($1, $2, 'agent', 'Asker', 'ops', 'A', '#abcdef', 'avail', 'test')`,
      [agentId, companyId],
    )
  }
}

async function seedRoomWithAsk(roomId: string, companyId: string, agentId: string): Promise<void> {
  await pool.query(
    `INSERT INTO conversations (id, kind, title, members, company_id)
     VALUES ($1, 'group', $1, $2::jsonb, $3)`,
    [roomId, JSON.stringify([agentId]), companyId],
  )
  await pool.query(
    `INSERT INTO message_asks (message_id, company_id, conversation_id, agent_id, kind, question, options)
     VALUES ($1, $2, $3, $4, 'choice', 'Ship it today?', '["Yes", "No"]'::jsonb)`,
    [`msg-${roomId}`, companyId, roomId, agentId],
  )
}

async function asksIn(column: 'conversation_id' | 'company_id', id: string): Promise<number> {
  const { rows } = await pool.query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM message_asks WHERE ${column} = $1`, [id],
  )
  return Number(rows[0].count)
}

test('[integration] deleting a room removes its asks and keeps the other rooms asks', async () => {
  await seedWorkspaces()
  await seedRoomWithAsk('room-asks-gone', COMPANY_ID, AGENT_ID)
  await seedRoomWithAsk('room-asks-kept', COMPANY_ID, AGENT_ID)
  assert.equal(await asksIn('conversation_id', 'room-asks-gone'), 1, 'precondition: the ask exists')

  await pool.query(
    `DELETE FROM conversations WHERE id = $1 AND company_id = $2`,
    ['room-asks-gone', COMPANY_ID],
  )

  assert.equal(await asksIn('conversation_id', 'room-asks-gone'), 0, 'the ask outlived its room')
  assert.equal(await asksIn('conversation_id', 'room-asks-kept'), 1, 'another room lost its ask')
})

test('[integration] deleting a workspace removes its asks and keeps the other workspaces asks', async () => {
  await seedWorkspaces()
  await seedRoomWithAsk('room-asks-deleted-workspace', COMPANY_ID, AGENT_ID)
  await seedRoomWithAsk('room-asks-other-workspace', OTHER_COMPANY_ID, OTHER_AGENT_ID)
  assert.equal(await asksIn('company_id', COMPANY_ID), 1, 'precondition: the ask exists')

  const response = await fetch(`${ownerBase}/api/companies/${COMPANY_ID}`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json', 'x-company-id': COMPANY_ID },
    body: JSON.stringify({ confirmation: `Workspace ${COMPANY_ID}` }),
  })
  await drainWorkspaceCleanupJobs()

  assert.equal(response.status, 200, await response.text())
  assert.equal(await asksIn('company_id', COMPANY_ID), 0, 'the ask outlived its workspace')
  assert.equal(await asksIn('company_id', OTHER_COMPANY_ID), 1, 'another workspace lost its ask')
})
