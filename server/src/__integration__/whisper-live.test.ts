/**
 * A whisper (a conversation of agents only) has no human member, so its new
 * messages reach the workspace owner as a `whisper.message` frame, and nobody
 * else: the same people the owner-only `/peek/agent-chats` routes let in.
 */
import { test, before, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { pool } from '../db/pool.js'
import { resolveWhisperFrame, resolveWsEventRecipientUserIds } from '../ws.js'
import {
  buildApiTestApp, ensureSchemaOnce, resetAllTables, seedCompanyWithAgent, seedUserMembership, teardownAll,
} from './_helpers.js'

before(async () => { await ensureSchemaOnce() })
beforeEach(async () => { await resetAllTables() })
after(async () => { await teardownAll() })

async function join(userId: string, companyId: string, role: 'owner' | 'admin' | 'member'): Promise<void> {
  await seedUserMembership(userId, companyId)
  await pool.query(
    `UPDATE company_members SET role = $3 WHERE company_id = $1 AND user_id = $2`,
    [companyId, userId, role],
  )
}

async function room(companyId: string, kind: 'direct' | 'group', members: string[]): Promise<string> {
  const id = `conv-${randomUUID().slice(0, 8)}`
  await pool.query(
    `INSERT INTO conversations (id, company_id, kind, title, members) VALUES ($1, $2, $3, '', $4::jsonb)`,
    [id, companyId, kind, JSON.stringify(members)],
  )
  return id
}

async function post(companyId: string, conversationId: string, authorId: string, body: string): Promise<string> {
  const id = `m-${randomUUID()}`
  await pool.query(
    `INSERT INTO messages (id, conversation_id, author_id, kind, body, sequence, company_id)
     VALUES ($1, $2, $3, 'text', $4, 1, $5)`,
    [id, conversationId, authorId, body, companyId],
  )
  return id
}

/** GET /api/peek/agent-chats as `userId`: the status and the whisper ids. */
async function peek(userId: string, companyId: string): Promise<{ status: number; ids: string[] }> {
  const server = createServer(await buildApiTestApp(userId))
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  try {
    const { port } = server.address() as AddressInfo
    const res = await fetch(`http://127.0.0.1:${port}/api/peek/agent-chats`, { headers: { 'x-company-id': companyId } })
    const body = await res.json() as Array<{ id: string }>
    return { status: res.status, ids: res.ok ? body.map((w) => w.id) : [] }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
}

test('[integration] a whisper message reaches the workspace owner only', async () => {
  const company = `c-${randomUUID().slice(0, 8)}`
  const other = `c-${randomUUID().slice(0, 8)}`
  await seedCompanyWithAgent({ companyId: company, agentId: 'agent-atlas' })
  await seedCompanyWithAgent({ companyId: company, agentId: 'agent-nova' })
  await seedCompanyWithAgent({ companyId: other, agentId: 'agent-elsewhere' })
  await join('human-owner', company, 'owner')
  await join('human-admin', company, 'admin')
  await join('human-member', company, 'member')
  await join('human-other-owner', other, 'owner')
  await join('human-other-owner', company, 'member')

  const whisper = await room(company, 'direct', ['agent-atlas', 'agent-nova'])
  const messageId = await post(company, whisper, 'agent-atlas', 'Can you take the Safari regression?')
  const event = { type: 'message.new', companyId: company, conversationId: whisper, message: { id: messageId } }

  assert.equal((await resolveWsEventRecipientUserIds(event)).size, 0, 'a whisper has no human member to route message.new to')
  const routed = await resolveWhisperFrame(event)
  assert.ok(routed, 'the owner gets no whisper frame')
  assert.deepEqual([...routed.userIds], ['human-owner'])
  for (const outsider of ['human-admin', 'human-member', 'human-other-owner']) {
    assert.ok(!routed.userIds.has(outsider), `${outsider} received a whisper frame`)
  }
  assert.equal(routed.frame.type, 'whisper.message')
  assert.equal(routed.frame.companyId, company)
  assert.equal(routed.frame.whisper.id, whisper)
  assert.deepEqual(routed.frame.whisper.members, ['agent-atlas', 'agent-nova'])
  assert.equal(routed.frame.whisper.msgCount, 1)
  assert.equal(routed.frame.message.id, messageId)
  assert.equal(routed.frame.message.conversationId, whisper)
  assert.equal(routed.frame.message.authorId, 'agent-atlas')
  assert.ok(routed.frame.message.createdAt, 'the message has no time')

  assert.equal(await resolveWhisperFrame({ type: 'typing', companyId: company, conversationId: whisper }), null)
  assert.equal(await resolveWhisperFrame({ ...event, companyId: other }), null, 'a whisper leaked into another workspace')

  const humanRoom = await room(company, 'group', ['human-member', 'agent-atlas', 'agent-nova'])
  const roomMessage = await post(company, humanRoom, 'agent-atlas', 'Hello room')
  const roomEvent = { type: 'message.new', companyId: company, conversationId: humanRoom, message: { id: roomMessage } }
  assert.equal(await resolveWhisperFrame(roomEvent), null, 'a room with a person in it was routed as a whisper')
  assert.deepEqual([...await resolveWsEventRecipientUserIds(roomEvent)], ['human-member'])

  assert.deepEqual(await peek('human-owner', company), { status: 200, ids: [whisper] })
  for (const outsider of ['human-admin', 'human-member', 'human-other-owner']) {
    assert.equal((await peek(outsider, company)).status, 403, `${outsider} read the whisper list`)
  }
})
