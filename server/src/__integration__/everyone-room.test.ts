/**
 * People are never members of a workspace's Everyone room: it is agents-only,
 * so the owner reads it in Whispers. Covers seeding a new workspace, the join
 * paths, migration 0017's move for existing workspaces (run here through the
 * boot sweep that reuses it) and the restore that undoes it.
 *
 * Run: INTEGRATION_DATABASE_URL=… npm run test:integration
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, beforeEach, test } from 'node:test'
import { addConversationMember } from '../agents/membership.js'
import { restoreAllHandsPeople } from '../db/migrations/0017-all-hands-agents-only.js'
import { pool } from '../db/pool.js'
import { HttpError } from '../messages.js'
import { joinAllHands, onboardStarterAgents, sweepAllHandsPeople } from '../onboardCompany.js'
import { listWhispers } from '../whispers.js'
import { resolveWhisperFrame, resolveWsEventRecipientUserIds } from '../ws.js'
import {
  buildApiTestApp, ensureSchemaOnce, resetAllTables, seedCompanyWithAgent, seedUserMembership, teardownAll,
} from './_helpers.js'

before(async () => { await ensureSchemaOnce() })
beforeEach(async () => { await resetAllTables() })
after(async () => { await teardownAll() })

const company = () => `c-${randomUUID().slice(0, 8)}`

async function agent(companyId: string, id: string): Promise<string> {
  await seedCompanyWithAgent({ companyId, agentId: id })
  return id
}

async function person(companyId: string, id: string, role: 'owner' | 'member' = 'member'): Promise<string> {
  await seedUserMembership(id, companyId)
  await pool.query(`UPDATE company_members SET role = $3 WHERE company_id = $1 AND user_id = $2`, [companyId, id, role])
  return id
}

async function room(companyId: string, members: string[], title = 'race'): Promise<string> {
  const id = `conv-${randomUUID().slice(0, 8)}`
  await pool.query(
    `INSERT INTO conversations (id, company_id, kind, title, members) VALUES ($1, $2, 'group', $3, $4::jsonb)`,
    [id, companyId, title, JSON.stringify(members)],
  )
  return id
}

/** An Everyone room in the shape the old onboarding left it. */
async function everyone(companyId: string, members: string[]): Promise<string> {
  const id = await room(companyId, members, 'Everyone')
  await pool.query(
    `UPDATE companies SET all_hands_conversation_id = $2, all_hands_seeded_at = NOW() WHERE id = $1`,
    [companyId, id],
  )
  return id
}

let sequence = 0
async function post(companyId: string, conversationId: string, authorId: string, body: string): Promise<string> {
  const id = `m-${randomUUID()}`
  await pool.query(
    `INSERT INTO messages (id, conversation_id, author_id, kind, body, sequence, company_id)
     VALUES ($1, $2, $3, 'text', $4, $5, $6)`,
    [id, conversationId, authorId, body, ++sequence, companyId],
  )
  return id
}

async function membersOf(conversationId: string): Promise<string[]> {
  const { rows } = await pool.query<{ id: string }>(
    `SELECT participant_id AS id FROM conversation_members WHERE conversation_id = $1 ORDER BY ordinal`,
    [conversationId],
  )
  return rows.map((row) => row.id)
}

async function projectionOf(conversationId: string): Promise<{ members: string[]; updatedAt: Date }> {
  const { rows: [row] } = await pool.query<{ members: string[]; updatedAt: Date }>(
    `SELECT members, updated_at AS "updatedAt" FROM conversations WHERE id = $1`, [conversationId],
  )
  return row
}

async function archived(conversationId: string): Promise<Record<string, number>> {
  const { rows } = await pool.query<{ id: string; ordinal: number }>(
    `SELECT participant_id AS id, ordinal FROM all_hands_people_0017 WHERE conversation_id = $1`, [conversationId],
  )
  return Object.fromEntries(rows.map((row) => [row.id, row.ordinal]))
}

async function apiGet<T>(userId: string, companyId: string, path: string): Promise<T> {
  const server = createServer(await buildApiTestApp(userId))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const { port } = server.address() as AddressInfo
    const res = await fetch(`http://127.0.0.1:${port}/api${path}`, { headers: { 'x-company-id': companyId } })
    assert.equal(res.status, 200, `${path} answered ${res.status}`)
    return await res.json() as T
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

test('[integration] a new workspace seeds Everyone with its agents only, and the owner reads it in Whispers', async () => {
  const co = company()
  await pool.query(`INSERT INTO companies (id, name, slug, owner_user_id) VALUES ($1, 'Demo', $1, 'person-owner')`, [co])
  const owner = await person(co, 'person-owner', 'owner')

  await onboardStarterAgents(co)

  const { rows: [{ id: everyoneId }] } = await pool.query<{ id: string }>(
    `SELECT all_hands_conversation_id AS id FROM companies WHERE id = $1`, [co],
  )
  const { rows: agents } = await pool.query<{ id: string }>(
    `SELECT id FROM participants WHERE company_id = $1 AND kind = 'agent'`, [co],
  )
  assert.ok(agents.length >= 2, 'the starter team did not seed')
  assert.deepEqual((await membersOf(everyoneId)).sort(), agents.map((a) => a.id).sort())

  const chats = await apiGet<Array<{ id: string }>>(owner, co, '/conversations')
  assert.ok(chats.length > 0, 'the owner got no starter DMs')
  assert.ok(!chats.some((c) => c.id === everyoneId), 'Everyone is still in the owner\'s chat list')
  const whispers = await apiGet<Array<{ id: string }>>(owner, co, '/peek/agent-chats')
  assert.ok(whispers.some((w) => w.id === everyoneId), 'Everyone is missing from Whispers')
})

test('[integration] people never join Everyone; a new agent does, and every person hears of it', async () => {
  const co = company()
  const a1 = await agent(co, 'agent-a1')
  const a2 = await agent(co, 'agent-a2')
  const owner = await person(co, 'person-owner', 'owner')
  const member = await person(co, 'person-member')
  const everyoneId = await everyone(co, [a1, a2])

  await joinAllHands({ companyId: co, participantId: member })
  await assert.rejects(
    addConversationMember({ conversationId: everyoneId, memberId: owner, actorId: a1, companyId: co }),
    (error: unknown) => error instanceof HttpError && error.status === 409,
  )
  assert.deepEqual(await membersOf(everyoneId), [a1, a2])

  const team = await room(co, [a1, a2])
  assert.ok(await addConversationMember({ conversationId: team, memberId: member, actorId: a1, companyId: co }),
    'a person can no longer join an ordinary group')

  const a3 = await agent(co, 'agent-a3')
  await joinAllHands({ companyId: co, participantId: a3 })
  assert.deepEqual(await membersOf(everyoneId), [a1, a2, a3])
  const { rows: [added] } = await pool.query<{ payload: { type: string; companyId: string } }>(
    `SELECT payload FROM realtime_outbox
      WHERE payload->>'type' = 'participants.added' AND payload->'participant'->>'id' = $1`,
    [a3],
  )
  assert.ok(added, 'the new agent was not announced')
  assert.deepEqual([...await resolveWsEventRecipientUserIds(added.payload)].sort(), [member, owner].sort())
})

test('[integration] the 0017 move takes people out of Everyone and keeps their history; the restore puts them back', async () => {
  const co = company()
  const [a1, a2, a3] = [await agent(co, 'agent-a1'), await agent(co, 'agent-a2'), await agent(co, 'agent-a3')]
  const owner = await person(co, 'person-owner', 'owner')
  const member = await person(co, 'person-member')
  const leaver = await person(co, 'person-leaver')
  const everyoneId = await everyone(co, [owner, a1, a2, a3, member, leaver])
  await post(co, everyoneId, owner, 'Morning team')
  await post(co, everyoneId, a1, 'Morning')
  await pool.query(
    `INSERT INTO conversation_reads (user_id, conversation_id, company_id) VALUES ($1, $2, $3)`,
    [owner, everyoneId, co],
  )
  await pool.query(`INSERT INTO conversation_mutes (user_id, conversation_id) VALUES ($1, $2)`, [member, everyoneId])
  const team = await room(co, [owner, a1])

  const lone = company()
  const b1 = await agent(lone, 'agent-b1')
  const loneOwner = await person(lone, 'person-lone-owner', 'owner')
  const loneEveryone = await everyone(lone, [loneOwner, b1])

  await sweepAllHandsPeople()

  assert.deepEqual(await membersOf(everyoneId), [a1, a2, a3])
  assert.deepEqual((await projectionOf(everyoneId)).members, [a1, a2, a3])
  assert.deepEqual(await archived(everyoneId), { [owner]: 0, [member]: 4, [leaver]: 5 })
  const { rows: [kept] } = await pool.query<{ messages: number; notices: number; reads: number; mutes: number }>(
    `SELECT (SELECT COUNT(*)::int FROM messages WHERE conversation_id = $1) AS messages,
            (SELECT COUNT(*)::int FROM messages WHERE conversation_id = $1 AND kind = 'system') AS notices,
            (SELECT COUNT(*)::int FROM conversation_reads WHERE conversation_id = $1) AS reads,
            (SELECT COUNT(*)::int FROM conversation_mutes WHERE conversation_id = $1) AS mutes`,
    [everyoneId],
  )
  assert.deepEqual(kept, { messages: 2, notices: 0, reads: 1, mutes: 1 })
  assert.deepEqual(await membersOf(team), [owner, a1], 'a room other than Everyone lost a person')
  assert.deepEqual(await membersOf(loneEveryone), [b1])
  assert.ok((await listWhispers(lone)).some((w) => w.id === loneEveryone), 'Everyone with one agent left vanished')

  const message = await post(co, everyoneId, a2, 'Done')
  const event = { type: 'message.new', companyId: co, conversationId: everyoneId, message: { id: message } }
  assert.equal((await resolveWsEventRecipientUserIds(event)).size, 0, 'a person still gets Everyone\'s messages')
  assert.deepEqual([...(await resolveWhisperFrame(event))?.userIds ?? []], [owner])

  const moved = await projectionOf(everyoneId)
  await sweepAllHandsPeople()
  assert.deepEqual(await projectionOf(everyoneId), moved, 'a sweep with nobody to move still wrote the room')

  const a4 = await agent(co, 'agent-a4')
  await joinAllHands({ companyId: co, participantId: a4 })
  await pool.query(`UPDATE participants SET departed_at = NOW() WHERE id = $1 AND company_id = $2`, [leaver, co])

  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    assert.deepEqual(await restoreAllHandsPeople(client), { people: 3, rooms: 2 })
    await client.query('COMMIT')
  } finally {
    client.release()
  }
  assert.deepEqual(await membersOf(everyoneId), [a1, a2, a3, a4, owner, member])
  assert.deepEqual((await projectionOf(everyoneId)).members, [a1, a2, a3, a4, owner, member])
  assert.deepEqual(await archived(everyoneId), { [leaver]: 5 }, 'the restore dropped or restored someone who left')
  assert.deepEqual(await membersOf(loneEveryone), [b1, loneOwner])
})

test('[integration] Everyone stays in the whisper list behind 50 newer whispers', async () => {
  const co = company()
  const a1 = await agent(co, 'agent-a1')
  const a2 = await agent(co, 'agent-a2')
  const everyoneId = await everyone(co, [a1, a2])
  await pool.query(`UPDATE conversations SET updated_at = NOW() - INTERVAL '1 day' WHERE id = $1`, [everyoneId])
  for (let i = 0; i < 50; i++) await room(co, [a1, a2])

  const listed = await listWhispers(co)
  assert.equal(listed.length, 50)
  assert.ok(listed.some((w) => w.id === everyoneId), 'Everyone fell out of the whisper list')
})
