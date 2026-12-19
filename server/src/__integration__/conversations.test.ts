/**
 * Integration tests for conversation list/search shaping.
 *
 * Direct conversation rows are shared by both participants, so the stored
 * `conversations.title` can only ever be correct for one viewer. The API must
 * return a viewer-specific title based on the other member instead.
 */
import { test, before, beforeEach, after, mock } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import {
  buildApiTestApp, ensureSchemaOnce, resetAllTables, seedUserMembership, teardownAll,
} from './_helpers.js'
import { pool } from '../db/pool.js'

const ME_USER_ID = 'u-me'
const OTHER_USER_ID = 'u-ada'
let server: Server
let baseUrl = ''

before(async () => {
  await ensureSchemaOnce()
  const app = await buildApiTestApp(ME_USER_ID)
  await new Promise<void>((resolve) => {
    server = createServer(app).listen(0, () => {
      const addr = server.address()
      if (addr && typeof addr === 'object') baseUrl = `http://127.0.0.1:${addr.port}`
      resolve()
    })
  })
})

beforeEach(async () => {
  await resetAllTables()
})

after(async () => {
  await teardownAll(server)
})

async function seedHumanDirectWithSelfStoredTitle(): Promise<{ companyId: string; conversationId: string }> {
  const companyId = 'c-direct-title'
  const conversationId = 'direct-ada-yetone'
  await pool.query(
    `INSERT INTO companies (id, name, slug, owner_user_id)
     VALUES ($1, 'Direct Title Co', 'direct-title-co', $2)`,
    [companyId, ME_USER_ID],
  )
  await seedUserMembership(ME_USER_ID, companyId, {
    email: 'yetone@test.local',
    displayName: 'Yetone',
  })
  await seedUserMembership(OTHER_USER_ID, companyId, {
    email: 'ada@test.local',
    displayName: 'Ada',
  })
  await pool.query(
    `INSERT INTO conversations (id, kind, title, members, tag, company_id)
     VALUES ($1, 'direct', 'Yetone', $2::jsonb, 'human', $3)`,
    [conversationId, JSON.stringify([OTHER_USER_ID, ME_USER_ID]), companyId],
  )
  return { companyId, conversationId }
}

test('[integration] GET /conversations returns the other member as a direct title', async () => {
  const { companyId, conversationId } = await seedHumanDirectWithSelfStoredTitle()

  const res = await fetch(`${baseUrl}/api/conversations`, {
    headers: { 'x-company-id': companyId },
  })
  assert.equal(res.status, 200)
  const rows = await res.json() as Array<{ id: string; title: string }>
  const direct = rows.find((r) => r.id === conversationId)

  assert.equal(direct?.title, 'Ada')
})

test('[integration] GET /search uses the same perspective-specific direct title', async () => {
  const { companyId, conversationId } = await seedHumanDirectWithSelfStoredTitle()

  const res = await fetch(`${baseUrl}/api/search?q=${encodeURIComponent('Ada')}`, {
    headers: { 'x-company-id': companyId },
  })
  assert.equal(res.status, 200)
  const body = await res.json() as { rooms: Array<{ id: string; title: string }> }
  const direct = body.rooms.find((r) => r.id === conversationId)

  assert.equal(direct?.title, 'Ada')
})

// ── the lastMessage / unreadCount rewrite must be semantics-preserving ──────
//
// Both used to be correlated scalar subqueries, and `unreadCount` nested a
// second one (the conversation_reads lookup) inside its COUNT — so a list of
// N conversations cost 2N+ index probes. They are LATERAL joins now, with
// conversation_reads hoisted to a plain LEFT JOIN (its PK is
// (user_id, conversation_id), so it can still match at most one row). The
// shapes below are the ones where a rewrite like this typically drifts.

interface ConversationRow {
  id: string
  unreadCount: number
  unreadMentions: number
  openAsks: number
  firstOpenAsk: string | null
  lastMessage: { id: string; kind: string; body: string; email: { subject: string } | null } | null
}

async function listConversations(companyId: string): Promise<ConversationRow[]> {
  const res = await fetch(`${baseUrl}/api/conversations`, {
    headers: { 'x-company-id': companyId },
  })
  assert.equal(res.status, 200)
  return await res.json() as ConversationRow[]
}

test('[integration] lastMessage and unreadCount survive the correlated-subquery rewrite', async () => {
  const companyId = 'c-list-shape'
  await pool.query(
    `INSERT INTO companies (id, name, slug, owner_user_id)
     VALUES ($1, 'List Shape Co', 'list-shape-co', $2)`,
    [companyId, ME_USER_ID],
  )
  await seedUserMembership(ME_USER_ID, companyId, { displayName: 'Me' })
  await seedUserMembership(OTHER_USER_ID, companyId, { displayName: 'Ada' })

  const withMessages = 'g-has-messages'
  const empty = 'g-no-messages'
  const readRoom = 'g-already-read'
  for (const [id, title] of [[withMessages, 'Busy'], [empty, 'Silent'], [readRoom, 'Caught up']]) {
    await pool.query(
      `INSERT INTO conversations (id, kind, title, members, company_id)
       VALUES ($1, 'group', $2, $3::jsonb, $4)`,
      [id, title, JSON.stringify([ME_USER_ID, OTHER_USER_ID]), companyId],
    )
  }
  // Two unread from someone else, plus one of mine — my own messages never
  // count as unread.
  for (const [seq, author] of [[1, OTHER_USER_ID], [2, ME_USER_ID], [3, OTHER_USER_ID]] as const) {
    await pool.query(
      `INSERT INTO messages (id, conversation_id, author_id, kind, body, sequence, company_id)
       VALUES ($1, $2, $3, 'text', $4, $5, $6)`,
      [`m-busy-${seq}`, withMessages, author, `message ${seq}`, seq, companyId],
    )
  }
  await pool.query(
    `INSERT INTO messages (id, conversation_id, author_id, kind, body, sequence, company_id)
     VALUES ($1, $2, $3, 'text', 'old news', 1, $4)`,
    ['m-read-1', readRoom, OTHER_USER_ID, companyId],
  )
  await pool.query(
    `INSERT INTO conversation_reads (user_id, conversation_id, last_read_at)
     VALUES ($1, $2, NOW())`,
    [ME_USER_ID, readRoom],
  )

  const rows = await listConversations(companyId)
  const byId = new Map(rows.map((r) => [r.id, r]))

  const busy = byId.get(withMessages)
  assert.equal(busy?.unreadCount, 2, 'own messages must not count as unread')
  assert.equal(busy?.lastMessage?.id, 'm-busy-3', 'lastMessage is the highest sequence, not the newest row inserted')

  const silent = byId.get(empty)
  assert.equal(silent?.lastMessage, null, 'a conversation with no messages must return null, not an empty object')
  assert.equal(silent?.unreadCount, 0)

  // The read cursor is now a hoisted LEFT JOIN rather than a nested scalar —
  // this is the row that proves it is still applied per conversation.
  assert.equal(byId.get(readRoom)?.unreadCount, 0)
  assert.equal(byId.get(readRoom)?.lastMessage?.id, 'm-read-1')

  // Exactly one row per conversation: a join that fanned out would duplicate.
  assert.equal(rows.length, new Set(rows.map((r) => r.id)).size)
})

test('[integration] unreadMentions counts unread messages from others that name the viewer', async () => {
  const companyId = 'c-list-mentions'
  const agentId = 'nova-12'
  await pool.query(
    `INSERT INTO companies (id, name, slug, owner_user_id)
     VALUES ($1, 'Mentions Co', 'mentions-co', $2)`,
    [companyId, ME_USER_ID],
  )
  await seedUserMembership(ME_USER_ID, companyId, { displayName: 'Me' })
  await seedUserMembership(OTHER_USER_ID, companyId, { displayName: 'Ada' })

  const readRoom = 'g-mentions-read'
  const neverRead = 'g-mentions-never-read'
  for (const id of [readRoom, neverRead]) {
    await pool.query(
      `INSERT INTO conversations (id, kind, title, members, company_id)
       VALUES ($1, 'group', $1, $2::jsonb, $3)`,
      [id, JSON.stringify([ME_USER_ID, OTHER_USER_ID]), companyId],
    )
  }
  await pool.query(
    `INSERT INTO conversation_reads (user_id, conversation_id, last_read_at)
     VALUES ($1, $2, '2026-01-01T12:00:00Z')`,
    [ME_USER_ID, readRoom],
  )
  const rows: Array<[room: string, author: string, kind: string, body: string, at: string]> = [
    [readRoom, OTHER_USER_ID, 'text', `before the marker @${ME_USER_ID}`, '2026-01-01T11:00:00Z'],
    [readRoom, OTHER_USER_ID, 'text', `@${ME_USER_ID} after the marker`, '2026-01-01T13:00:00Z'],
    [readRoom, agentId, 'text', `done, @${ME_USER_ID.toUpperCase()}.`, '2026-01-01T13:01:00Z'],
    [readRoom, ME_USER_ID, 'text', `my own note to @${ME_USER_ID}`, '2026-01-01T13:02:00Z'],
    [readRoom, OTHER_USER_ID, 'text', `a longer id @${ME_USER_ID}2, mail x@${ME_USER_ID}, @all, @${OTHER_USER_ID}`, '2026-01-01T13:03:00Z'],
    [readRoom, agentId, 'system', JSON.stringify({ kind: 'calendar_event', title: `@${ME_USER_ID}` }), '2026-01-01T13:04:00Z'],
    [neverRead, OTHER_USER_ID, 'text', `hi @${ME_USER_ID}`, '2026-01-01T10:00:00Z'],
  ]
  for (const [i, [room, author, kind, body, at]] of rows.entries()) {
    await pool.query(
      `INSERT INTO messages (id, conversation_id, author_id, kind, body, sequence, company_id, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [`m-mention-${i}`, room, author, kind, body, i + 1, companyId, at],
    )
  }

  const byId = new Map((await listConversations(companyId)).map((r) => [r.id, r]))
  // After the marker and not mine: Ada's, the agent's (any case), the near
  // misses, the system row. Two of those name me.
  assert.equal(byId.get(readRoom)?.unreadCount, 4)
  assert.equal(byId.get(readRoom)?.unreadMentions, 2)
  assert.equal(byId.get(neverRead)?.unreadMentions, 1, 'a room never read counts from the start')
})

async function seedAskRooms(companyId: string, rooms: Record<string, string[]>, agents: string[]): Promise<void> {
  await pool.query(
    `INSERT INTO companies (id, name, slug, owner_user_id) VALUES ($1, $1, $1, $2)`,
    [companyId, ME_USER_ID],
  )
  await seedUserMembership(ME_USER_ID, companyId, { displayName: 'Me' })
  await seedUserMembership(OTHER_USER_ID, companyId, { displayName: 'Ada' })
  for (const agentId of agents) {
    await pool.query(
      `INSERT INTO participants (id, company_id, kind, name, role, initial, avatar_bg, status, system_prompt)
       VALUES ($1, $2, 'agent', $1, 'ops', 'A', '#abcdef', 'avail', 'test')`,
      [agentId, companyId],
    )
  }
  for (const [roomId, members] of Object.entries(rooms)) {
    await pool.query(
      `INSERT INTO conversations (id, kind, title, members, company_id) VALUES ($1, 'group', $1, $2::jsonb, $3)`,
      [roomId, JSON.stringify(members), companyId],
    )
  }
}

let askSeq = 0
async function insertAsk(
  companyId: string, roomId: string, agentId: string,
  { kind = 'choice', state = 'open', ago = 0 }: {
    kind?: 'choice' | 'secret' | 'agent'; state?: 'open' | 'answered' | 'dismissed'; ago?: number
  } = {},
): Promise<string> {
  askSeq += 1
  const messageId = `m-ask-${askSeq}`
  await pool.query(
    `INSERT INTO message_asks (message_id, company_id, conversation_id, agent_id, kind, question, options, change_request,
                               answered_by, answered_at, dismissed_by, dismissed_at, created_at)
     VALUES ($1, $2, $3, $4, $5, 'Ship it?', $6::jsonb, $7::jsonb,
             $8, CASE WHEN $8::text IS NULL THEN NULL ELSE NOW() END,
             $9, CASE WHEN $9::text IS NULL THEN NULL ELSE NOW() END,
             NOW() - $10 * interval '1 minute')`,
    [messageId, companyId, roomId, agentId, kind,
      JSON.stringify(kind === 'choice' ? ['Yes', 'No'] : []),
      kind === 'agent' ? JSON.stringify({ action: 'create', after: { name: 'Builder' } }) : null,
      state === 'answered' ? OTHER_USER_ID : null,
      state === 'dismissed' ? OTHER_USER_ID : null,
      ago],
  )
  return messageId
}

async function setMyRole(companyId: string, role: 'owner' | 'admin' | 'member'): Promise<void> {
  await pool.query(`UPDATE company_members SET role = $3 WHERE company_id = $1 AND user_id = $2`, [companyId, ME_USER_ID, role])
}

test('[integration] openAsks counts a room\'s open cards for the viewer and firstOpenAsk names the oldest: agent requests only for owners and admins', async () => {
  const companyId = 'c-list-asks'
  const room = 'g-asks-open'
  const [asker, left, gone] = ['ag-asker', 'ag-left', 'ag-gone']
  await seedAskRooms(companyId, { [room]: [ME_USER_ID, OTHER_USER_ID, asker, left, gone] }, [asker, left, gone])
  await insertAsk(companyId, room, asker, { state: 'answered', ago: 70 })
  await insertAsk(companyId, room, asker, { state: 'dismissed', ago: 65 })
  await insertAsk(companyId, room, asker, { kind: 'agent', state: 'answered', ago: 60 })
  const leftQuestion = await insertAsk(companyId, room, left, { ago: 50 })
  await insertAsk(companyId, room, gone, { kind: 'agent', ago: 45 })
  const request = await insertAsk(companyId, room, asker, { kind: 'agent', ago: 40 })
  const question = await insertAsk(companyId, room, asker, { ago: 30 })
  const open = async () => {
    const row = (await listConversations(companyId)).find((r) => r.id === room)
    return [row?.openAsks, row?.firstOpenAsk]
  }

  assert.deepEqual(await open(), [4, leftQuestion], 'precondition: the leaving and departing agents still count while they are here')
  await pool.query(`DELETE FROM conversation_members WHERE conversation_id = $1 AND participant_id = $2`, [room, left])
  await pool.query(`UPDATE participants SET departed_at = NOW() WHERE id = $1`, [gone])

  assert.deepEqual(await open(), [2, request], 'owner: the open question and the older open agent request')
  await setMyRole(companyId, 'admin')
  assert.deepEqual(await open(), [2, request], 'admin: the same as the owner')
  await setMyRole(companyId, 'member')
  assert.deepEqual(await open(), [1, question], 'member: the open question only')
})

test('[integration] reading a room clears its unread count but keeps its open cards', async () => {
  const companyId = 'c-list-asks-read'
  const room = 'g-asks-read'
  const asker = 'ag-reader'
  await seedAskRooms(companyId, { [room]: [ME_USER_ID, asker] }, [asker])
  await pool.query(
    `INSERT INTO messages (id, conversation_id, author_id, kind, body, sequence, company_id, created_at)
     VALUES ('m-asks-read', $1, $2, 'text', $3, 1, $4, NOW() - interval '1 minute')`,
    [room, asker, `@${ME_USER_ID} ship it?`, companyId],
  )
  await insertAsk(companyId, room, asker)
  const before = (await listConversations(companyId)).find((r) => r.id === room)
  assert.deepEqual([before?.unreadCount, before?.unreadMentions, before?.openAsks], [1, 1, 1])

  const res = await fetch(`${baseUrl}/api/conversations/${room}/read`, { method: 'POST', headers: { 'x-company-id': companyId } })
  assert.equal(res.status, 200)

  const after = (await listConversations(companyId)).find((r) => r.id === room)
  assert.deepEqual([after?.unreadCount, after?.unreadMentions, after?.openAsks], [0, 0, 1])
})

test('[integration] a room list of several rooms counts their open cards in one query', async () => {
  const companyId = 'c-list-asks-batch'
  const asker = 'ag-batch'
  const rooms = { 'g-batch-1': [ME_USER_ID, asker], 'g-batch-2': [ME_USER_ID, asker], 'g-batch-3': [ME_USER_ID, asker], 'g-batch-none': [ME_USER_ID, asker] }
  await seedAskRooms(companyId, rooms, [asker])
  await insertAsk(companyId, 'g-batch-1', asker)
  await insertAsk(companyId, 'g-batch-2', asker)
  await insertAsk(companyId, 'g-batch-2', asker, { kind: 'secret' })
  for (let i = 0; i < 3; i++) await insertAsk(companyId, 'g-batch-3', asker)

  const spy = mock.method(pool, 'query')
  let rows: ConversationRow[]
  try {
    rows = await listConversations(companyId)
  } finally {
    spy.mock.restore()
  }
  const sql = spy.mock.calls.map((c) => String(c.arguments[0]))
  assert.equal(sql.filter((s) => /FROM conversations c\b/.test(s)).length, 1, 'the spy sees the route\'s own list query')
  assert.equal(sql.filter((s) => /FROM message_asks a\b/.test(s)).length, 1)
  assert.deepEqual(
    Object.fromEntries(rows.map((r) => [r.id, r.openAsks])),
    { 'g-batch-1': 1, 'g-batch-2': 2, 'g-batch-3': 3, 'g-batch-none': 0 },
  )
})

test('[integration] an empty room list runs no open-card query', async () => {
  const companyId = 'c-list-asks-empty'
  await seedAskRooms(companyId, {}, [])

  const spy = mock.method(pool, 'query')
  let rows: ConversationRow[]
  try {
    rows = await listConversations(companyId)
  } finally {
    spy.mock.restore()
  }
  const sql = spy.mock.calls.map((c) => String(c.arguments[0]))
  assert.deepEqual(rows, [])
  assert.equal(sql.filter((s) => /FROM conversations c\b/.test(s)).length, 1, 'the spy sees the route\'s own list query')
  assert.equal(sql.filter((s) => /FROM message_asks a\b/.test(s)).length, 0)
})

test('[integration] an email lastMessage still carries its envelope', async () => {
  const companyId = 'c-list-email'
  const conversationId = 'g-email-thread'
  await pool.query(
    `INSERT INTO companies (id, name, slug, owner_user_id)
     VALUES ($1, 'List Email Co', 'list-email-co', $2)`,
    [companyId, ME_USER_ID],
  )
  await seedUserMembership(ME_USER_ID, companyId, { displayName: 'Me' })
  await pool.query(
    `INSERT INTO conversations (id, kind, title, members, company_id)
     VALUES ($1, 'group', 'Contracts', $2::jsonb, $3)`,
    [conversationId, JSON.stringify([ME_USER_ID]), companyId],
  )
  await pool.query(
    `INSERT INTO messages (id, conversation_id, author_id, kind, body, sequence, company_id)
     VALUES ($1, $2, $3, 'email', 'body text', 1, $4)`,
    ['m-email-1', conversationId, ME_USER_ID, companyId],
  )
  await pool.query(
    `INSERT INTO email_messages
       (message_id, conversation_id, company_id, direction, transport_status,
        subject, from_addr, to_addrs)
     VALUES ($1, $2, $3, 'in', 'received', 'Re: contract draft', 'ada@example.com', $4::jsonb)`,
    ['m-email-1', conversationId, companyId, JSON.stringify(['me@example.com'])],
  )

  const rows = await listConversations(companyId)
  const thread = rows.find((r) => r.id === conversationId)
  // The envelope is a subquery nested inside the lateral now; the sidebar
  // renders "↓ Re: contract draft" from it instead of a raw body excerpt.
  assert.equal(thread?.lastMessage?.email?.subject, 'Re: contract draft')
})
