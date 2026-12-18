import { after, afterEach, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { pool } from '../db/pool.js'
import { redis } from '../redis.js'
import { runCli } from '../agents/cli.js'
import { bringUpQuestions } from '../askAgain.js'
import { ensureDirectConversation } from '../agents/private_chat.js'
import { postDispatchMessage } from '../calendar.js'
import { __setNotifyHookForTesting } from '../push.js'
import { buildApiTestApp, ensureSchemaOnce, resetAllTables, seedUserMembership, teardownAll } from './_helpers.js'

const run = randomUUID().slice(0, 8)
const OWNER = `u-askagain-owner-${run}`
const MEMBER = `u-askagain-member-${run}`
const COMPANY = `c-askagain-${run}`
const AGENT = `a-askagain-${run}`
const LEFT = `a-askagain-left-${run}`
const DEPARTED = `a-askagain-departed-${run}`
const SECOND = `a-askagain-second-${run}`
const HIDDEN = `g-askagain-hidden-${run}`
const HIDDEN_TITLE = `Hidden plans ${run}`
const AGENTS = [AGENT, SECOND, LEFT, DEPARTED]
const HOUR = 60 * 60_000
const DAY = 24 * HOUR

let pushed: { recipientUserIds: string[] }[] = []
let server: Server
let baseUrl = ''

async function dropKeys() {
  const keys = await redis.keys(`cumora:ask-again:*${run}*`)
  if (keys.length) await redis.del(...keys)
}

before(async () => {
  await ensureSchemaOnce()
  const app = await buildApiTestApp(OWNER)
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
  await dropKeys()
  pushed = []
  __setNotifyHookForTesting((args) => { pushed.push(args) })
  await pool.query(`INSERT INTO companies (id, name, slug, owner_user_id) VALUES ($1, $1, $1, $2)`, [COMPANY, OWNER])
  for (const userId of [OWNER, MEMBER]) await seedUserMembership(userId, COMPANY)
  await pool.query(`UPDATE company_members SET role = 'member' WHERE user_id = $1`, [MEMBER])
  await pool.query(`UPDATE participants SET status = 'resting' WHERE id = $1`, [OWNER])
  for (const agentId of AGENTS) {
    await pool.query(
      `INSERT INTO participants (id, company_id, kind, name, role, initial, avatar_bg, status, system_prompt)
       VALUES ($1, $2, 'agent', $1, 'ops', 'A', '#abcdef', 'avail', 'test')`,
      [agentId, COMPANY],
    )
  }
  await pool.query(
    `INSERT INTO conversations (id, kind, title, members, company_id) VALUES ($1, 'group', $2, $3::jsonb, $4)`,
    [HIDDEN, HIDDEN_TITLE, JSON.stringify([MEMBER, ...AGENTS]), COMPANY],
  )
})

afterEach(() => { __setNotifyHookForTesting(null) })

after(async () => {
  await dropKeys()
  await teardownAll(server)
})

async function seedAsk(agentId: string, ageMs: number, question = `Ship it ${run}?`): Promise<string> {
  const messageId = `m-askagain-${run}-${randomUUID()}`
  const createdAt = new Date(Date.now() - ageMs)
  const { rows } = await pool.query<{ seq: number }>(
    `INSERT INTO conversation_counters (conversation_id, next_sequence) VALUES ($1, 2)
     ON CONFLICT (conversation_id) DO UPDATE SET next_sequence = conversation_counters.next_sequence + 1
     RETURNING next_sequence - 1 AS seq`,
    [HIDDEN],
  )
  await pool.query(
    `INSERT INTO messages (id, conversation_id, author_id, kind, body, sequence, company_id, created_at)
     VALUES ($1, $2, $3, 'text', $4, $5, $6, $7)`,
    [messageId, HIDDEN, agentId, question, rows[0].seq, COMPANY, createdAt],
  )
  await pool.query(
    `INSERT INTO message_asks (message_id, company_id, conversation_id, agent_id, kind, question, options, created_at)
     VALUES ($1, $2, $3, $4, 'choice', $5, '["Now", "Later"]'::jsonb, $6)`,
    [messageId, COMPANY, HIDDEN, agentId, question, createdAt],
  )
  return messageId
}

async function sweepAll(now = new Date()): Promise<string[]> {
  const woke: string[] = []
  for (let i = 0; i < AGENTS.length + 1; i++) {
    const wake = await bringUpQuestions(now)
    if (!wake) return woke
    woke.push(wake.agentId)
  }
  throw new Error(`the sweep kept waking agents: ${woke.join(', ')}`)
}

type Wake = { kind: string; eventKind: string; title: string; agentPrompt: string; assigneeId: string; targetConversationId: string }

async function wakes() {
  const { rows } = await pool.query<{ id: string; conversation_id: string; author_id: string; kind: string; body: string }>(
    `SELECT id, conversation_id, author_id, kind, body FROM messages WHERE author_id = 'calendar' ORDER BY created_at, id`,
  )
  return rows
}

async function ownerList() {
  const res = await fetch(`${baseUrl}/api/conversations`, { headers: { 'x-company-id': COMPANY } })
  assert.equal(res.status, 200)
  const rows = await res.json() as {
    id: string; unreadCount: number; unreadMentions: number; lastMessage: { id: string; body: string } | null; updatedAt: string
  }[]
  return rows.map((r) => ({ id: r.id, unread: r.unreadCount, mentions: r.unreadMentions, last: r.lastMessage, at: r.updatedAt }))
}

async function membersOf(roomId: string) {
  const { rows } = await pool.query<{ participant_id: string }>(
    `SELECT participant_id FROM conversation_members WHERE conversation_id = $1`, [roomId],
  )
  return rows.map((r) => r.participant_id).sort()
}

test('[integration] an open question older than 6 h wakes its agent once in its 1:1 room with the owner', async () => {
  const question = `Secret launch date ${run}?`
  const due = await seedAsk(AGENT, 7 * HOUR, question)
  const young = await seedAsk(AGENT, 5 * HOUR)
  await seedAsk(SECOND, 5 * HOUR)
  const { rows: [{ since }] } = await pool.query<{ since: Date }>(
    `SELECT MIN(joined_at) AS since FROM conversation_members WHERE company_id = $1 AND participant_id = $2`, [COMPANY, AGENT],
  )

  const woke = await bringUpQuestions()
  assert.equal(woke?.agentId, AGENT)
  assert.equal(await bringUpQuestions(), null)

  const gap = await redis.pttl(`cumora:ask-again:a:${COMPANY}:${AGENT}`)
  const mark = await redis.pttl(`cumora:ask-again:q:${due}`)
  assert.ok(gap > 3 * HOUR - 60_000 && gap <= 3 * HOUR, `gap ${gap} ms`)
  assert.ok(mark > DAY - 60_000 && mark <= DAY, `mark ${mark} ms`)
  assert.equal(await redis.exists(`cumora:ask-again:q:${young}`), 0)

  const [wake, ...extra] = await wakes()
  assert.deepEqual(extra, [])
  assert.equal(wake.id, woke?.messageId)
  assert.equal(wake.kind, 'system')
  const { rows: [room] } = await pool.query<{ kind: string }>(`SELECT kind FROM conversations WHERE id = $1`, [wake.conversation_id])
  assert.equal(room.kind, 'direct')
  assert.deepEqual(await membersOf(wake.conversation_id), [AGENT, OWNER].sort())

  const body = JSON.parse(wake.body) as Wake
  assert.deepEqual(
    { kind: body.kind, eventKind: body.eventKind, title: body.title, assigneeId: body.assigneeId, target: body.targetConversationId },
    { kind: 'calendar_event', eventKind: 'questions', title: '1 open question', assigneeId: AGENT, target: wake.conversation_id },
  )
  assert.match(body.agentPrompt, /cumora ask list/)
  for (const secret of [question, HIDDEN_TITLE, HIDDEN]) assert.ok(!wake.body.includes(secret), `the wake shows ${secret}`)

  const list = await ownerList()
  const entry = list.find((c) => c.id === wake.conversation_id)
  assert.deepEqual({ unread: entry?.unread, mentions: entry?.mentions, last: entry?.last }, { unread: 0, mentions: 0, last: null })
  assert.equal(entry?.at, since.toISOString(), 'the room the wake opened takes the agent\'s first join as its time, so it does not jump up the list')
  assert.ok(!list.some((c) => c.id === HIDDEN))

  const inbox = await runCli(['--as', AGENT, 'inbox', wake.conversation_id, '--json'])
  assert.equal(inbox.ok, true, inbox.text)
  assert.deepEqual((JSON.parse(inbox.text) as { id: string }[]).map((m) => m.id), [wake.id])

  await new Promise((r) => setTimeout(r, 150))
  assert.equal(pushed.length, 0)
  const reply = await runCli(['--as', AGENT, 'reply', wake.conversation_id, 'On it'])
  assert.equal(reply.ok, true, reply.text)
  await new Promise((r) => setTimeout(r, 150))
  assert.deepEqual(pushed.map((p) => p.recipientUserIds), [[OWNER]])
  const replied = (await ownerList()).find((c) => c.id === wake.conversation_id)
  assert.deepEqual({ unread: replied?.unread, body: replied?.last?.body }, { unread: 1, body: 'On it' })
})

test('[integration] a wake leaves the owner\'s preview, unread count and room time as they were; a routine\'s row still counts and moves the room up', async () => {
  const room = await ensureDirectConversation({ companyId: COMPANY, firstId: OWNER, secondId: AGENT })
  const morning = await runCli(['--as', AGENT, 'reply', room, `Morning ${run}`])
  assert.equal(morning.ok, true, morning.text)
  const earlier = (await ownerList()).find((c) => c.id === room)
  assert.deepEqual({ unread: earlier?.unread, body: earlier?.last?.body }, { unread: 1, body: `Morning ${run}` })

  await seedAsk(AGENT, 7 * HOUR)
  const wake = await bringUpQuestions()
  assert.equal((await wakes()).find((w) => w.id === wake?.messageId)?.conversation_id, room)
  assert.deepEqual((await ownerList()).find((c) => c.id === room), earlier)

  const routine = await postDispatchMessage({
    event: { company_id: COMPANY, assignee_id: AGENT },
    conversationId: room,
    body: JSON.stringify({
      kind: 'calendar_event', eventId: `ce-askagain-${run}`, eventKind: 'agent_task',
      title: 'Standup "eventKind":"questions"', assigneeId: AGENT, targetConversationId: room,
    }),
  })
  const counted = (await ownerList()).find((c) => c.id === room)
  assert.deepEqual({ unread: counted?.unread, last: counted?.last?.id }, { unread: 2, last: routine })
  assert.ok(counted && earlier && counted.at > earlier.at, `a routine moves the room up: ${counted?.at} after ${earlier?.at}`)
})

test('[integration] the gap holds a new question back; after it, a question that came up stays down for a day', async () => {
  await seedAsk(AGENT, 7 * HOUR)
  assert.equal((await bringUpQuestions())?.agentId, AGENT)
  await seedAsk(AGENT, 6 * HOUR + 60_000)
  assert.equal(await bringUpQuestions(), null)

  await redis.del(`cumora:ask-again:a:${COMPANY}:${AGENT}`)
  assert.equal((await bringUpQuestions())?.agentId, AGENT)
  await redis.del(`cumora:ask-again:a:${COMPANY}:${AGENT}`)
  assert.equal(await bringUpQuestions(), null)

  const titles = (await wakes()).map((w) => (JSON.parse(w.body) as Wake).title)
  assert.deepEqual(titles, ['1 open question', '2 open questions'])
})

test('[integration] an agent inside its gap does not hold back another agent', async () => {
  await seedAsk(AGENT, 9 * HOUR)
  await seedAsk(SECOND, 7 * HOUR)
  await redis.set(`cumora:ask-again:a:${COMPANY}:${AGENT}`, '1', 'PX', 3 * HOUR)
  assert.equal((await bringUpQuestions())?.agentId, SECOND)
  assert.deepEqual((await wakes()).map((w) => (JSON.parse(w.body) as Wake).assigneeId), [SECOND])
})

test('[integration] two sweeps at once post one wake', async () => {
  await seedAsk(AGENT, 7 * HOUR)
  const results = await Promise.all([bringUpQuestions(), bringUpQuestions()])
  assert.deepEqual(results.filter(Boolean).map((r) => r?.agentId), [AGENT])
  assert.equal((await wakes()).length, 1)
})

test('[integration] an agent that left the room or departed is not woken about its question', async () => {
  await seedAsk(AGENT, 7 * HOUR)
  await seedAsk(LEFT, 8 * HOUR)
  await seedAsk(DEPARTED, 9 * HOUR)
  await pool.query(`DELETE FROM conversation_members WHERE conversation_id = $1 AND participant_id = $2`, [HIDDEN, LEFT])
  await pool.query(`UPDATE participants SET departed_at = NOW() WHERE id = $1`, [DEPARTED])
  assert.deepEqual(await membersOf(HIDDEN), [MEMBER, ...AGENTS.filter((a) => a !== LEFT)].sort())

  assert.deepEqual(await sweepAll(), [AGENT])
})

test('[integration] an answered or dismissed question does not come back', async () => {
  await seedAsk(AGENT, 7 * HOUR)
  const answered = await seedAsk(SECOND, 8 * HOUR)
  const dismissed = await seedAsk(SECOND, 9 * HOUR)
  await pool.query(`UPDATE message_asks SET answered_by = $2, answered_at = NOW(), answer_option = 0 WHERE message_id = $1`, [answered, MEMBER])
  await pool.query(`UPDATE message_asks SET dismissed_by = $2, dismissed_at = NOW() WHERE message_id = $1`, [dismissed, MEMBER])

  assert.deepEqual(await sweepAll(), [AGENT])
})

test('[integration] a question stops coming back 8 days after it was asked', async () => {
  await seedAsk(AGENT, 7 * DAY + 6 * HOUR)
  await seedAsk(AGENT, 8 * DAY + 60_000)
  await seedAsk(SECOND, 8 * DAY + 60_000)

  assert.deepEqual(await sweepAll(), [AGENT])
  assert.deepEqual((await wakes()).map((w) => (JSON.parse(w.body) as Wake).title), ['1 open question'])
  await redis.del(`cumora:ask-again:a:${COMPANY}:${AGENT}`)
  assert.deepEqual(await sweepAll(), [])

  const { rows } = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM message_asks WHERE answered_at IS NULL AND dismissed_at IS NULL`,
  )
  assert.equal(rows[0].n, 3)
})
