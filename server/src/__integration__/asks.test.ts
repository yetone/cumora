import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { pool } from '../db/pool.js'
import { runCli } from '../agents/cli.js'
import { shouldDeliverToMutedAgent } from '../agents/scheduler.js'
import { openCounts, PUBLIC_ASK, type PublicAsk } from '../asks.js'
import { resolveWhisperFrame, resolveWsEventRecipientUserIds } from '../ws.js'
import { buildApiTestApp, ensureSchemaOnce, resetAllTables, seedUserMembership, teardownAll } from './_helpers.js'

const run = randomUUID().slice(0, 8)
const ME = `u-asks-me-${run}`
const PEER = `u-asks-peer-${run}`
const OUTSIDER = `u-asks-outsider-${run}`
const FOREIGN = `u-asks-foreign-${run}`
const COMPANY = `c-asks-${run}`
const OTHER = `c-asks-other-${run}`
const AGENT = `a-asker-${run}`
const AGENT_PEER = `a-peer-${run}`
const OTHER_AGENT = `a-other-${run}`
const ROOM = `g-asks-${run}`
const OTHER_ROOM = `g-asks-other-${run}`

const servers: Server[] = []
const base: Record<string, string> = {}

before(async () => {
  await ensureSchemaOnce()
  for (const userId of [ME, PEER, OUTSIDER, FOREIGN]) {
    const app = await buildApiTestApp(userId)
    await new Promise<void>((resolve) => {
      const server = createServer(app).listen(0, () => {
        const address = server.address()
        assert.ok(address && typeof address === 'object')
        base[userId] = `http://127.0.0.1:${address.port}`
        servers.push(server)
        resolve()
      })
    })
  }
})

beforeEach(async () => {
  await resetAllTables()
  for (const companyId of [COMPANY, OTHER]) {
    await pool.query(
      `INSERT INTO companies (id, name, slug, owner_user_id) VALUES ($1, $1, $1, $2)`,
      [companyId, ME],
    )
  }
  for (const userId of [ME, PEER, OUTSIDER]) await seedUserMembership(userId, COMPANY)
  await seedUserMembership(FOREIGN, OTHER)
  for (const [agentId, companyId] of [[AGENT, COMPANY], [AGENT_PEER, COMPANY], [OTHER_AGENT, OTHER]]) {
    await addAgent(agentId, companyId)
  }
  await addRoom(ROOM, COMPANY, [ME, PEER, AGENT, AGENT_PEER])
  await addRoom(OTHER_ROOM, OTHER, [FOREIGN, OTHER_AGENT])
})

after(async () => {
  await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))))
  await teardownAll()
})

async function addAgent(agentId: string, companyId: string): Promise<void> {
  await pool.query(
    `INSERT INTO participants (id, company_id, kind, name, role, initial, avatar_bg, status, system_prompt)
     VALUES ($1, $2, 'agent', $1, 'ops', 'A', '#abcdef', 'avail', 'test')`,
    [agentId, companyId],
  )
}

async function addRoom(roomId: string, companyId: string, members: string[]): Promise<void> {
  await pool.query(
    `INSERT INTO conversations (id, kind, title, members, tag, company_id)
     VALUES ($1, 'group', $1, $2::jsonb, 'group', $3)`,
    [roomId, JSON.stringify(members), companyId],
  )
}

async function addMessage(messageId: string, roomId: string, companyId: string, authorId: string, body: string): Promise<void> {
  const { rows } = await pool.query<{ seq: number }>(
    `INSERT INTO conversation_counters (conversation_id, next_sequence) VALUES ($1, 2)
     ON CONFLICT (conversation_id) DO UPDATE SET next_sequence = conversation_counters.next_sequence + 1
     RETURNING next_sequence - 1 AS seq`,
    [roomId],
  )
  await pool.query(
    `INSERT INTO messages (id, conversation_id, author_id, kind, body, sequence, company_id)
     VALUES ($1, $2, $3, 'text', $4, $5, $6)`,
    [messageId, roomId, authorId, body, rows[0].seq, companyId],
  )
}

async function ask(opts: {
  kind?: 'choice' | 'secret' | 'agent'
  options?: string[]
  roomId?: string
  companyId?: string
  agentId?: string
  withMessage?: boolean
  ago?: number
} = {}): Promise<string> {
  const {
    kind = 'choice', options = ['Deploy', 'Wait'], roomId = ROOM, companyId = COMPANY, agentId = AGENT, withMessage = true, ago = 0,
  } = opts
  const messageId = `m-ask-${randomUUID()}`
  if (withMessage) await addMessage(messageId, roomId, companyId, agentId, 'Ship it today?')
  await pool.query(
    `INSERT INTO message_asks (message_id, company_id, conversation_id, agent_id, kind, question, options, change_request, created_at)
     VALUES ($1, $2, $3, $4, $5, 'Ship it today?', $6::jsonb, $7::jsonb, NOW() - $8 * interval '1 minute')`,
    [messageId, companyId, roomId, agentId, kind, JSON.stringify(kind === 'choice' ? options : []),
      kind === 'agent' ? JSON.stringify({ action: 'create', after: { name: 'Builder' } }) : null, ago],
  )
  return messageId
}

function hasChangeRequest(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasChangeRequest)
  if (!value || typeof value !== 'object') return false
  return Object.entries(value).some(([key, inner]) => /^change_?request$/i.test(key) || hasChangeRequest(inner))
}

type Body = any

async function post(as: string, path: string, body: unknown, companyId = COMPANY): Promise<{ status: number; body: Body }> {
  const res = await fetch(`${base[as]}/api${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-company-id': companyId },
    body: JSON.stringify(body),
  })
  const json = await res.json().catch(() => null)
  assert.equal(hasChangeRequest(json), false, `${path} answered with a change_request key`)
  return { status: res.status, body: json }
}

async function get(as: string, path: string): Promise<{ status: number; body: Body }> {
  const res = await fetch(`${base[as]}/api${path}`, { headers: { 'x-company-id': COMPANY } })
  const json = await res.json().catch(() => null)
  assert.equal(hasChangeRequest(json), false, `${path} answered with a change_request key`)
  return { status: res.status, body: json }
}

const page = async (query = '') => {
  const res = await get(ME, `/conversations/${ROOM}/messages${query}`)
  assert.equal(res.status, 200, JSON.stringify(res.body))
  return res.body as Body[]
}
const thread = async (rootId: string) => {
  const res = await get(ME, `/conversations/${ROOM}/messages/${rootId}/replies`)
  assert.equal(res.status, 200, JSON.stringify(res.body))
  return res.body as Body[]
}
const row = (rows: Body[], id: string) => rows.find((m) => m.id === id)

const answer = (as: string, messageId: string, body: unknown, companyId = COMPANY) =>
  post(as, `/asks/${messageId}/answer`, body, companyId)
const dismiss = (as: string, messageId: string, companyId = COMPANY) =>
  post(as, `/asks/${messageId}/dismiss`, {}, companyId)

async function replies(questionId: string) {
  const { rows } = await pool.query<{ id: string; author_id: string; kind: string; body: string }>(
    `SELECT id, author_id, kind, body FROM messages WHERE quoted_message_id = $1`, [questionId],
  )
  return rows
}

async function card(messageId: string) {
  const { rows } = await pool.query<{ answered_by: string | null; dismissed_by: string | null; rev: number }>(
    `SELECT answered_by, dismissed_by, rev FROM message_asks WHERE message_id = $1`, [messageId],
  )
  return rows[0]
}

async function askedAt(...ids: string[]): Promise<Date[]> {
  const { rows } = await pool.query<{ at: Date }>(`SELECT created_at AS at FROM message_asks WHERE message_id = ANY($1) ORDER BY created_at`, [ids])
  return rows.map((r) => r.at)
}
/** What an event says is open when `id` is the only open question. */
async function onlyOpen(id: string) {
  const times = (await askedAt(id)).map((at) => at.toISOString())
  return { members: 1, deciders: 1, firstMember: id, firstDecider: id, memberTimes: times, deciderTimes: times }
}

async function outbox(channel: string, where: string, id: string) {
  const { rows } = await pool.query<{ payload: Body; created_at: Date }>(
    `SELECT payload, created_at FROM realtime_outbox WHERE channel = $1 AND ${where} = $2`, [channel, id],
  )
  return rows
}
const askEvents = (messageId: string) => outbox('cumora:asks', `payload->>'messageId'`, messageId)
const messageEvents = (messageId: string) => outbox('cumora:msg.new', `payload->'message'->>'id'`, messageId)

test('[integration] an answer posts one reply by the person quoting the question, with ask.updated and message.new from its transaction', async () => {
  const questionId = await ask()
  const otherId = await ask()

  const picked = await answer(ME, questionId, { option: 1 })
  assert.equal(picked.status, 200, JSON.stringify(picked.body))
  const { ask: answered, replyId } = picked.body as { ask: PublicAsk; replyId: string }
  assert.deepEqual(
    { by: answered.answer?.by, option: answered.answer?.option, text: answered.answer?.text, messageId: answered.answer?.messageId, rev: answered.rev },
    { by: ME, option: 1, text: null, messageId: replyId, rev: 1 },
  )
  assert.deepEqual(await replies(questionId), [{ id: replyId, author_id: ME, kind: 'text', body: 'Wait' }])

  const [askEvent, ...extraAsk] = await askEvents(questionId)
  const [messageEvent, ...extraMessage] = await messageEvents(replyId)
  assert.ok(askEvent && messageEvent && extraAsk.length === 0 && extraMessage.length === 0, 'one event of each')
  assert.deepEqual(askEvent.payload.ask, answered)
  assert.deepEqual(askEvent.payload.open, await onlyOpen(otherId), 'the other question is still open')
  assert.equal(askEvent.payload.conversationId, ROOM)
  assert.deepEqual(messageEvent.payload.message.answersAsk, { questionId, kind: 'choice' })
  assert.equal(messageEvent.payload.message.quotedMessageId, questionId)
  assert.equal(messageEvent.payload.message.authorId, ME)
  assert.equal(askEvent.created_at.getTime(), messageEvent.created_at.getTime(), 'both rows carry one transaction time')

  const ownWordsId = await ask()
  const words = await answer(PEER, ownWordsId, { text: '  after the release notes \n' })
  assert.equal(words.status, 200, JSON.stringify(words.body))
  assert.deepEqual([words.body.ask.answer.option, words.body.ask.answer.text], [null, 'after the release notes'])
  assert.deepEqual((await replies(ownWordsId)).map((r) => [r.author_id, r.body]), [[PEER, 'after the release notes']])
})

test('[integration] two people answer at once: one wins, the other gets 409, and one reply is posted', async () => {
  const questionId = await ask()
  const [mine, theirs] = await Promise.all([
    answer(ME, questionId, { option: 0 }),
    answer(PEER, questionId, { option: 1 }),
  ])
  assert.deepEqual([mine.status, theirs.status].sort(), [200, 409])
  const winner = mine.status === 200 ? ME : PEER
  const loser = mine.status === 200 ? theirs : mine
  assert.equal(loser.body.error, 'someone answered first')
  assert.equal(loser.body.ask.answer.by, winner, 'the 409 carries the winning answer')
  assert.equal((await card(questionId)).answered_by, winner)
  const posted = await replies(questionId)
  assert.deepEqual(posted.map((r) => r.author_id), [winner])
})

test('[integration] a 409 from /answer or /dismiss carries the current card, so a retry sees its own answer', async () => {
  const questionId = await ask()
  const first = await answer(ME, questionId, { option: 0 })
  assert.equal(first.status, 200, JSON.stringify(first.body))
  const retry = await answer(ME, questionId, { option: 0 })
  assert.deepEqual(retry, { status: 409, body: { error: 'someone answered first', ask: first.body.ask } })
  assert.equal(retry.body.ask.answer.by, ME)
  assert.deepEqual(await dismiss(PEER, questionId), {
    status: 409, body: { error: 'it was answered or dismissed first', ask: first.body.ask },
  })

  const dismissedId = await ask()
  const dismissed = await dismiss(PEER, dismissedId)
  assert.equal(dismissed.status, 200, JSON.stringify(dismissed.body))
  assert.deepEqual(await dismiss(ME, dismissedId), {
    status: 409, body: { error: 'it was answered or dismissed first', ask: dismissed.body.ask },
  })

  assert.equal((await askEvents(questionId)).length, 1, 'a 409 announces nothing')
  assert.equal((await askEvents(dismissedId)).length, 1, 'a 409 announces nothing')
  assert.equal((await replies(questionId)).length, 1)
})

test('[integration] ask.updated is routed to the room\'s people only', async () => {
  const questionId = await ask()
  assert.equal((await answer(ME, questionId, { option: 0 })).status, 200)
  const [event] = await askEvents(questionId)
  const recipients = await resolveWsEventRecipientUserIds(event.payload)
  assert.deepEqual([...recipients].sort(), [ME, PEER].sort())
  assert.equal(recipients.has(OUTSIDER), false, 'a workspace member outside the room')
  assert.equal(await resolveWhisperFrame(event.payload), null, 'no owner peek fallback')
})

test('[integration] the asking agent gets an answer the way it gets a typed quoting reply, in a muted room too', async () => {
  const muted = await runCli(['--as', AGENT, 'mute', ROOM, '--for', '1h'])
  assert.equal(muted.ok, true, muted.text)
  const questionId = await ask()
  await addMessage(`m-chatter-${randomUUID()}`, ROOM, COMPANY, PEER, 'ordinary chatter')

  const answered = await answer(ME, questionId, { text: 'after the release notes' })
  assert.equal(answered.status, 200, JSON.stringify(answered.body))
  const [answerEvent] = await messageEvents(answered.body.replyId)
  const typed = await post(PEER, `/conversations/${ROOM}/messages`, { body: 'typed reply', quotedMessageId: questionId })
  assert.equal(typed.status, 202, JSON.stringify(typed.body))
  const [typedEvent] = await messageEvents(typed.body.id)

  assert.equal(answerEvent.payload.message.quoted.authorId, AGENT)
  assert.deepEqual(answerEvent.payload.message.quoted, typedEvent.payload.message.quoted, 'the same quote as a typed reply')
  assert.equal(shouldDeliverToMutedAgent({
    agentId: AGENT,
    conversationKind: 'group',
    body: answerEvent.payload.message.body,
    quotedAuthorId: answerEvent.payload.message.quoted.authorId,
  }), true)

  const inbox = await runCli(['--as', AGENT, 'inbox'])
  assert.equal(inbox.ok, true, inbox.text)
  assert.match(inbox.text, /after the release notes/)
  assert.match(inbox.text, /typed reply/)
  assert.doesNotMatch(inbox.text, /ordinary chatter/, 'the mute holds back messages that quote nothing')
})

test('[integration] a person dismisses an open question once, nothing is posted, and it still takes an answer', async () => {
  const questionId = await ask()
  const otherId = await ask()
  const before = (await pool.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM messages`)).rows[0].n

  const first = await dismiss(ME, questionId)
  assert.equal(first.status, 200, JSON.stringify(first.body))
  assert.deepEqual([first.body.ask.dismissed?.by, first.body.ask.answer, first.body.ask.rev], [ME, null, 1])
  const [event, ...extra] = await askEvents(questionId)
  assert.ok(event && extra.length === 0)
  assert.deepEqual(event.payload.ask, first.body.ask)
  assert.deepEqual(event.payload.open, await onlyOpen(otherId))

  const again = await dismiss(PEER, questionId)
  assert.equal(again.status, 409)
  assert.equal((await pool.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM messages`)).rows[0].n, before, 'nothing posted')

  const late = await answer(PEER, questionId, { option: 0 })
  assert.equal(late.status, 200, JSON.stringify(late.body))
  assert.deepEqual([late.body.ask.answer.by, late.body.ask.dismissed.by, late.body.ask.rev], [PEER, ME, 2])
  assert.deepEqual((await replies(questionId)).map((r) => r.author_id), [PEER])
  assert.equal((await dismiss(ME, questionId)).status, 409, 'an answered card cannot be dismissed')
})

test('[integration] a missing ask, a person outside the room and a caller from another workspace all get the same 404', async () => {
  const questionId = await ask()
  const calls = [
    await answer(ME, `m-missing-${run}`, { option: 0 }),
    await dismiss(ME, `m-missing-${run}`),
    await answer(OUTSIDER, questionId, { option: 0 }),
    await dismiss(OUTSIDER, questionId),
    await answer(FOREIGN, questionId, { option: 0 }, OTHER),
    await dismiss(FOREIGN, questionId, OTHER),
  ]
  for (const call of calls) assert.deepEqual(call, { status: 404, body: { error: 'not found' } })
  assert.deepEqual(await card(questionId), { answered_by: null, dismissed_by: null, rev: 0 })
  assert.deepEqual(await replies(questionId), [])
})

test('[integration] /answer refuses secret and agent cards and /dismiss refuses agent cards, with 400, changing nothing', async () => {
  const secretId = await ask({ kind: 'secret' })
  const requestId = await ask({ kind: 'agent' })
  for (const [id, kind] of [[secretId, 'secret'], [requestId, 'agent']]) {
    for (const body of [{ text: 'sk-live-123' }, { option: 0 }]) {
      assert.deepEqual(await answer(ME, id, body), { status: 400, body: { error: `${kind} cards do not take an answer` } })
    }
    if (kind === 'agent') assert.deepEqual(await dismiss(ME, id), { status: 400, body: { error: 'agent cards cannot be dismissed' } })
    assert.deepEqual(await card(id), { answered_by: null, dismissed_by: null, rev: 0 })
    assert.deepEqual(await replies(id), [])
  }
  const leaked = await pool.query(`SELECT 1 FROM messages WHERE body LIKE '%sk-live-123%'`)
  assert.equal(leaked.rowCount, 0)
  assert.equal((await pool.query(`SELECT 1 FROM realtime_outbox WHERE channel = 'cumora:asks'`)).rowCount, 0)

  const { rows } = await pool.query<{ ask: PublicAsk }>(
    `SELECT ${PUBLIC_ASK} AS ask FROM message_asks a WHERE a.message_id = $1`, [requestId],
  )
  assert.equal(rows[0].ask.kind, 'agent')
  assert.equal(hasChangeRequest(rows[0].ask), false)
  assert.doesNotMatch(JSON.stringify(rows[0].ask), /Builder/, 'the public projection leaves the request out')
})

test('[integration] an answer that cannot quote its question rolls back with 500', async () => {
  const questionId = await ask({ withMessage: false })
  const res = await answer(ME, questionId, { option: 0 })
  assert.equal(res.status, 500)
  assert.deepEqual(await card(questionId), { answered_by: null, dismissed_by: null, rev: 0 })
  assert.equal((await pool.query(`SELECT 1 FROM messages WHERE conversation_id = $1`, [ROOM])).rowCount, 0)
  assert.equal((await pool.query(`SELECT 1 FROM realtime_outbox`)).rowCount, 0)
})

test('[integration] open counts take cards that are neither answered nor dismissed and whose agent is still in the room, and name the oldest for each audience', async () => {
  const leftAgent = `a-left-${run}`
  const departedAgent = `a-departed-${run}`
  await addAgent(leftAgent, COMPANY)
  await addAgent(departedAgent, COMPANY)
  await pool.query(
    `INSERT INTO conversation_members (conversation_id, company_id, participant_id, ordinal)
     VALUES ($1, $2, $3, 10), ($1, $2, $4, 11)`,
    [ROOM, COMPANY, leftAgent, departedAgent],
  )

  const answeredId = await ask({ ago: 70 })
  const dismissedId = await ask({ ago: 65 })
  await pool.query(`UPDATE message_asks SET answered_by = $2, answered_at = NOW() WHERE message_id = $1`, [answeredId, ME])
  await pool.query(`UPDATE message_asks SET dismissed_by = $2, dismissed_at = NOW() WHERE message_id = $1`, [dismissedId, ME])
  const leftId = await ask({ agentId: leftAgent, ago: 60 })
  const departedId = await ask({ agentId: departedAgent, ago: 55 })
  const requestId = await ask({ kind: 'agent', ago: 50 })
  const questionId = await ask({ ago: 40 })
  const secretId = await ask({ kind: 'secret', ago: 30 })
  const otherId = await ask({ roomId: OTHER_ROOM, companyId: OTHER, agentId: OTHER_AGENT })

  assert.deepEqual(
    await openCounts(pool, ROOM),
    {
      members: 4, deciders: 5, firstMember: leftId, firstDecider: leftId,
      memberTimes: await askedAt(leftId, departedId, questionId, secretId),
      deciderTimes: await askedAt(leftId, departedId, requestId, questionId, secretId),
    },
    'precondition: every agent is in the room',
  )
  await pool.query(`DELETE FROM conversation_members WHERE conversation_id = $1 AND participant_id = $2`, [ROOM, leftAgent])
  assert.deepEqual(await openCounts(pool, ROOM), {
    members: 3, deciders: 4, firstMember: departedId, firstDecider: departedId,
    memberTimes: await askedAt(departedId, questionId, secretId),
    deciderTimes: await askedAt(departedId, requestId, questionId, secretId),
  })
  await pool.query(`UPDATE participants SET departed_at = NOW() WHERE id = $1`, [departedAgent])

  assert.deepEqual(await openCounts(pool, ROOM), {
    members: 2, deciders: 3, firstMember: questionId, firstDecider: requestId,
    memberTimes: await askedAt(questionId, secretId),
    deciderTimes: await askedAt(requestId, questionId, secretId),
  })
  assert.deepEqual(await openCounts(pool, OTHER_ROOM), {
    members: 1, deciders: 1, firstMember: otherId, firstDecider: otherId, memberTimes: await askedAt(otherId), deciderTimes: await askedAt(otherId),
  })
  assert.deepEqual(await openCounts(pool, `g-empty-${run}`), { members: 0, deciders: 0, firstMember: null, firstDecider: null, memberTimes: [], deciderTimes: [] })
})

test('[integration] a page of messages carries the card on the question and answersAsk on the reply', async () => {
  const plainId = `m-plain-${randomUUID()}`
  await addMessage(plainId, ROOM, COMPANY, PEER, 'plain')
  const questionId = await ask()
  const answered = await answer(ME, questionId, { option: 1 })
  assert.equal(answered.status, 200, JSON.stringify(answered.body))
  const { replyId } = answered.body

  const rows = await page()
  assert.deepEqual([row(rows, plainId).ask, row(rows, plainId).answersAsk], [null, null])
  assert.deepEqual(row(rows, questionId).ask, answered.body.ask)
  assert.equal(row(rows, questionId).answersAsk, null)
  assert.equal(row(rows, replyId).ask, null)
  assert.deepEqual(row(rows, replyId).answersAsk, { questionId, kind: 'choice' })
  assert.equal(row(rows, replyId).quoted.question, 'Ship it today?')

  const newest = await page('?limit=1')
  assert.deepEqual(
    newest.map((m) => [m.id, m.answersAsk, m.quoted.question]),
    [[replyId, { questionId, kind: 'choice' }, 'Ship it today?']],
    'a page that holds the reply but not the question',
  )
})

test('[integration] a page with an agent card carries its public card and no change_request', async () => {
  const requestId = await ask({ kind: 'agent' })
  const rows = await page()
  assert.equal(row(rows, requestId).ask.kind, 'agent')
  assert.doesNotMatch(JSON.stringify(rows), /Builder/, 'the request stays on the server')
})

test('[integration] a thread carries the card on a question and answersAsk on its answer', async () => {
  const rootId = `m-root-${randomUUID()}`
  await addMessage(rootId, ROOM, COMPANY, ME, 'can we ship?')
  const questionId = await ask()
  await pool.query(`UPDATE messages SET quoted_message_id = $2 WHERE id = $1`, [questionId, rootId])
  const answered = await answer(PEER, questionId, { option: 0 })
  assert.equal(answered.status, 200, JSON.stringify(answered.body))

  const [question] = await thread(rootId)
  assert.deepEqual([question.id, question.ask, question.answersAsk, question.quoted.question],
    [questionId, answered.body.ask, null, null])
  const [reply] = await thread(questionId)
  assert.deepEqual([reply.id, reply.ask, reply.answersAsk, reply.quoted.question, reply.quoted.questionKind],
    [answered.body.replyId, null, { questionId, kind: 'choice' }, 'Ship it today?', 'choice'])
})

test('[integration] a message quoting a card or its answer carries its question and kind in quoted, from the route, cumora reply, a page and a thread', async () => {
  const questionId = await ask()
  const answered = await answer(ME, questionId, { option: 0 })
  assert.equal(answered.status, 200, JSON.stringify(answered.body))
  const { replyId } = answered.body
  const requestId = await ask({ kind: 'agent' })

  const posted: Array<[string, 'choice' | 'agent']> = []
  for (const [quotedMessageId, kind] of [[questionId, 'choice'], [replyId, 'choice'], [requestId, 'agent']] as const) {
    const typed = await post(PEER, `/conversations/${ROOM}/messages`, { body: `re ${quotedMessageId}`, quotedMessageId })
    assert.equal(typed.status, 202, JSON.stringify(typed.body))
    assert.deepEqual([typed.body.quoted.question, typed.body.quoted.questionKind], ['Ship it today?', kind])
    const [event] = await messageEvents(typed.body.id)
    assert.deepEqual([event.payload.message.quoted.question, event.payload.message.quoted.questionKind], ['Ship it today?', kind])
    posted.push([typed.body.id, kind])
  }
  for (const [agentId, quotedMessageId, kind] of [[AGENT_PEER, questionId, 'choice'], [AGENT, replyId, 'choice'], [AGENT, requestId, 'agent']] as const) {
    const sent = await runCli(['--as', agentId, 'reply', ROOM, `noted ${quotedMessageId}`, '--quote', quotedMessageId, '--continue'])
    assert.equal(sent.ok, true, sent.text)
    const id = sent.text.match(/sent \((m-[^,]+),/)?.[1]
    assert.ok(id, sent.text)
    const [event] = await messageEvents(id)
    assert.deepEqual([event.payload.message.quoted.question, event.payload.message.quoted.questionKind], ['Ship it today?', kind])
    posted.push([id, kind])
  }

  const plain = await post(PEER, `/conversations/${ROOM}/messages`, { body: 'plain quote', quotedMessageId: posted[0][0] })
  assert.deepEqual([plain.body.quoted.question, plain.body.quoted.questionKind], [null, null], 'a quote of a message that is neither')

  const rows = await page()
  for (const [id, kind] of posted) assert.deepEqual([row(rows, id).quoted.question, row(rows, id).quoted.questionKind], ['Ship it today?', kind])
  assert.deepEqual([row(rows, plain.body.id).quoted.question, row(rows, plain.body.id).quoted.questionKind], [null, null])
  const quotingRequest = await thread(requestId)
  assert.deepEqual(quotingRequest.map((m) => m.quoted.questionKind), ['agent', 'agent'], 'a thread under an agent card')
})

/** A coding approval: a choice card that a publish request waits on. */
async function codingApproval(): Promise<string> {
  const messageId = await ask({ options: ['Approve', 'Reject'] })
  const computerId = `cmp-${randomUUID()}`
  const sessionId = `cs-${randomUUID()}`
  await pool.query(`INSERT INTO computers (id, company_id, name, kind) VALUES ($1, $2, 'Bench', 'byoa')`, [computerId, COMPANY])
  await pool.query(
    `INSERT INTO coding_sessions
       (id, company_id, conversation_id, agent_id, computer_id, engine, project_binding, project_key, title, standing, branch, head_sha)
     VALUES ($1, $2, $3, $4, $5, 'claude', 'bound', 'proj', 'Push', 'waiting', 'feat/x', 'abc123')`,
    [sessionId, COMPANY, ROOM, AGENT, computerId],
  )
  await pool.query(
    `INSERT INTO coding_publish_requests (id, session_id, message_id, action, approved_head_sha, state)
     VALUES ($1, $2, $3, 'push', 'abc123', 'pending')`,
    [`cp-${randomUUID()}`, sessionId, messageId],
  )
  return messageId
}

const NONE_OPEN = { members: 0, deciders: 0, firstMember: null, firstDecider: null, memberTimes: [], deciderTimes: [] }
/** `through` is the time of the newest card the caller saw, as the chat list sends it. */
const closeCards = (as: string, through: unknown) => post(as, `/conversations/${ROOM}/asks/close`, { through })
const listed = async (as: string) => ((await get(as, '/conversations')).body as Body[]).find((c) => c.id === ROOM)

async function cardRows(ids: string[]) {
  const { rows } = await pool.query<{ id: string; dismissed_by: string | null; answered_by: string | null; answer_option: number | null }>(
    `SELECT message_id AS id, dismissed_by, answered_by, answer_option FROM message_asks WHERE message_id = ANY($1::text[])`, [ids],
  )
  return ids.map((id) => {
    const r = rows.find((x) => x.id === id)
    return [r?.dismissed_by ?? null, r?.answered_by ?? null, r?.answer_option ?? null]
  })
}

test('[integration] closing a room\'s cards dismisses its questions and secret requests and, for an owner, rejects its requests', async () => {
  const question = await ask()
  const secret = await ask({ kind: 'secret' })
  const request = await ask({ kind: 'agent' })
  const coding = await codingApproval()
  const answered = await ask()
  assert.equal((await answer(PEER, answered, { option: 0 })).status, 200)
  const before = await listed(ME)
  assert.deepEqual([before.openAsks, before.openRequests], [4, 2], 'the list tells the requests apart from what a dismissal closes')
  const cards = await page()
  assert.deepEqual([row(cards, coding).ask.coding, row(cards, question).ask.coding], [true, false], 'a page marks the coding approval')

  const res = await closeCards(ME, before.openAskTimes.at(-1))
  assert.deepEqual([res.status, res.body], [200, { open: NONE_OPEN, failed: 0 }])
  assert.deepEqual(await cardRows([question, secret, request, coding, answered]), [
    [ME, null, null],
    [ME, null, null],
    [null, ME, 1],
    [null, ME, 1],
    [null, PEER, 0],
  ])
  assert.deepEqual((await replies(question)).length + (await replies(secret)).length, 0, 'a dismissal posts nothing')
  assert.deepEqual((await replies(request)).map((m) => [m.author_id, m.body]), [[ME, 'Rejected.']])
  assert.deepEqual((await replies(coding)).map((m) => [m.author_id, m.body]), [[ME, 'Reject']])
  const { rows: [publish] } = await pool.query<{ state: string }>(`SELECT state FROM coding_publish_requests WHERE message_id = $1`, [coding])
  assert.equal(publish.state, 'rejected')
  const after = await listed(ME)
  assert.deepEqual([after.openAsks, after.openRequests], [0, 0])

  const again = await closeCards(ME, before.openAskTimes.at(-1))
  assert.deepEqual([again.status, again.body], [200, { open: NONE_OPEN, failed: 0 }], 'with nothing open it changes nothing')
})

test('[integration] a member\'s close leaves the requests an owner or admin decides, and nobody outside the room closes a card', async () => {
  await pool.query(`UPDATE company_members SET role = 'member' WHERE company_id = $1 AND user_id = $2`, [COMPANY, PEER])
  const request = await ask({ kind: 'agent' })
  const coding = await codingApproval()
  const question = await ask()
  const mine = await listed(PEER)
  assert.deepEqual([mine.openAsks, mine.openRequests], [1, 0])
  const through = mine.openAskTimes.at(-1)

  assert.equal((await closeCards(OUTSIDER, through)).status, 404)
  assert.equal((await post(FOREIGN, `/conversations/${ROOM}/asks/close`, { through }, OTHER)).status, 404)
  assert.deepEqual(await cardRows([question, request, coding]), [[null, null, null], [null, null, null], [null, null, null]])

  const res = await closeCards(PEER, through)
  assert.deepEqual([res.status, res.body.failed, res.body.open.members, res.body.open.deciders], [200, 0, 0, 2])
  assert.deepEqual(await cardRows([question, request, coding]), [[PEER, null, null], [null, null, null], [null, null, null]])
})

test('[integration] a close takes the cards asked up to the newest one the person saw: a later card stays open, and a call without that time is refused', async () => {
  const seen = await ask({ ago: 2 })
  const later = await ask()
  const [through] = await askedAt(seen)
  assert.equal((await closeCards(ME, undefined)).status, 400)
  assert.equal((await closeCards(ME, 'yesterday')).status, 400)
  assert.deepEqual(await cardRows([seen, later]), [[null, null, null], [null, null, null]])

  const res = await closeCards(ME, through.toISOString())
  assert.deepEqual([res.status, res.body.failed, res.body.open.deciders, res.body.open.firstDecider], [200, 0, 1, later])
  assert.deepEqual(await cardRows([seen, later]), [[ME, null, null], [null, null, null]])
})

test('[integration] a card that does not close is counted as failed and does not keep the next one open', async () => {
  // Its rejection has no message to quote, so it rolls back.
  const broken = await ask({ kind: 'agent', withMessage: false })
  const question = await ask()
  const res = await closeCards(ME, (await listed(ME)).openAskTimes.at(-1))
  assert.deepEqual([res.status, res.body.failed, res.body.open.deciders, res.body.open.firstDecider], [200, 1, 1, broken])
  assert.deepEqual(await cardRows([broken, question]), [[null, null, null], [ME, null, null]])
})
