import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { pool } from '../db/pool.js'
import { runCli } from '../agents/cli.js'
import { answerAsk, PUBLIC_ASK, type PublicAsk } from '../asks.js'
import { ensureSchemaOnce, resetAllTables, seedUserMembership, teardownAll } from './_helpers.js'

const run = randomUUID().slice(0, 8)
const ME = `u-askcli-me-${run}`
const GONE = `u-askcli-gone-${run}`
const COMPANY = `c-askcli-${run}`
const AGENT = `a-askcli-${run}`
const OTHER_AGENT = `a-askcli-other-${run}`
const ROOM = `g-askcli-${run}`
const PAIR = `g-askcli-pair-${run}`
const WHISPER = `g-askcli-whisper-${run}`
const LEFT_BY_PEOPLE = `g-askcli-gone-${run}`
const EMAIL = `e-askcli-${run}`

before(async () => { await ensureSchemaOnce() })

beforeEach(async () => {
  await resetAllTables()
  await pool.query(`INSERT INTO companies (id, name, slug, owner_user_id) VALUES ($1, $1, $1, $2)`, [COMPANY, ME])
  for (const userId of [ME, GONE]) await seedUserMembership(userId, COMPANY)
  await pool.query(`UPDATE participants SET departed_at = NOW() WHERE id = $1`, [GONE])
  for (const agentId of [AGENT, OTHER_AGENT]) {
    await pool.query(
      `INSERT INTO participants (id, company_id, kind, name, role, initial, avatar_bg, status, system_prompt)
       VALUES ($1, $2, 'agent', $1, 'ops', 'A', '#abcdef', 'avail', 'test')`,
      [agentId, COMPANY],
    )
  }
  for (const [roomId, kind, members] of [
    [ROOM, 'group', [ME, AGENT, OTHER_AGENT]],
    [PAIR, 'group', [ME, AGENT]],
    [WHISPER, 'group', [AGENT, OTHER_AGENT]],
    [LEFT_BY_PEOPLE, 'group', [GONE, AGENT]],
    [EMAIL, 'email', [ME, AGENT]],
  ] as const) {
    await pool.query(
      `INSERT INTO conversations (id, kind, title, members, company_id) VALUES ($1, $2, $1, $3::jsonb, $4)`,
      [roomId, kind, JSON.stringify(members), COMPANY],
    )
  }
})

after(async () => { await teardownAll() })

const cli = (as: string, ...argv: string[]) => runCli(['--as', as, ...argv])
const askedId = (text: string) => text.match(/^asked · (\S+)/)?.[1] ?? ''
const listedIds = (text: string) => [...text.matchAll(/^- (\S+) in /gm)].map((m) => m[1])

type Body = any

async function messagesBy(authorId: string, roomId: string) {
  const { rows } = await pool.query<{ id: string; body: string }>(
    `SELECT id, body FROM messages WHERE author_id = $1 AND conversation_id = $2 ORDER BY sequence`, [authorId, roomId],
  )
  return rows
}

async function card(messageId: string): Promise<PublicAsk | undefined> {
  const { rows } = await pool.query<{ ask: PublicAsk }>(
    `SELECT ${PUBLIC_ASK} AS ask FROM message_asks a WHERE a.message_id = $1`, [messageId],
  )
  return rows[0]?.ask
}

async function outbox(channel: string, where: string, id: string) {
  const { rows } = await pool.query<{ payload: Body; created_at: Date }>(
    `SELECT payload, created_at FROM realtime_outbox WHERE channel = $1 AND ${where} = $2 ORDER BY created_at, id`, [channel, id],
  )
  return rows
}
const askEvents = (messageId: string) => outbox('cumora:asks', `payload->>'messageId'`, messageId)
const messageEvents = (messageId: string) => outbox('cumora:msg.new', `payload->'message'->>'id'`, messageId)

const count = async (sql: string) => (await pool.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM ${sql}`)).rows[0].n

async function seedAsk(
  roomId: string,
  { agentId = AGENT, kind = 'choice' }: { agentId?: string; kind?: 'choice' | 'secret' } = {},
): Promise<string> {
  const messageId = `m-askcli-${randomUUID()}`
  const { rows } = await pool.query<{ seq: number }>(
    `INSERT INTO conversation_counters (conversation_id, next_sequence) VALUES ($1, 2)
     ON CONFLICT (conversation_id) DO UPDATE SET next_sequence = conversation_counters.next_sequence + 1
     RETURNING next_sequence - 1 AS seq`,
    [roomId],
  )
  await pool.query(
    `INSERT INTO messages (id, conversation_id, author_id, kind, body, sequence, company_id)
     VALUES ($1, $2, $3, 'text', 'Deploy?', $4, $5)`,
    [messageId, roomId, agentId, rows[0].seq, COMPANY],
  )
  await pool.query(
    `INSERT INTO message_asks (message_id, company_id, conversation_id, agent_id, kind, question, options)
     VALUES ($1, $2, $3, $4, $5, 'Deploy?', $6::jsonb)`,
    [messageId, COMPANY, roomId, agentId, kind, JSON.stringify(kind === 'choice' ? ['Now', 'Later'] : [])],
  )
  return messageId
}

test('[integration] ask posts one message with its card in one transaction', async () => {
  const res = await cli(AGENT, 'ask', ROOM, 'Ship it today?', 'Ship', 'Wait')
  assert.equal(res.ok, true, res.text)
  const id = askedId(res.text)
  assert.match(res.text, new RegExp(`comes back as a person's reply quoting ${id}`))
  assert.deepEqual(res.sideEffects?.map((e) => [e.event, e.messageId]), [['message.posted', id]])

  assert.deepEqual(await messagesBy(AGENT, ROOM), [{ id, body: 'Ship it today?' }])
  const ask = await card(id)
  assert.deepEqual(
    { agentId: ask?.agentId, kind: ask?.kind, question: ask?.question, options: ask?.options, conversationId: ask?.conversationId, rev: ask?.rev },
    { agentId: AGENT, kind: 'choice', question: 'Ship it today?', options: ['Ship', 'Wait'], conversationId: ROOM, rev: 0 },
  )

  const [messageEvent, ...extraMessages] = await messageEvents(id)
  const [askEvent, ...extraAsks] = await askEvents(id)
  assert.ok(messageEvent && askEvent && extraMessages.length === 0 && extraAsks.length === 0, 'one event of each')
  assert.deepEqual(messageEvent.payload.message.ask, ask)
  assert.deepEqual(askEvent.payload.ask, ask)
  const askedAt = [new Date(String(ask?.createdAt)).toISOString()]
  assert.deepEqual(askEvent.payload.open, { members: 1, deciders: 1, firstMember: id, firstDecider: id, memberTimes: askedAt, deciderTimes: askedAt })
  assert.equal(askEvent.created_at.getTime(), messageEvent.created_at.getTime(), 'both rows carry one transaction time')

  const plain = await cli(AGENT, 'reply', PAIR, 'a plain reply')
  assert.equal(plain.ok, true, plain.text)
  const plainId = String(plain.sideEffects?.[0]?.messageId)
  assert.equal('ask' in (await messageEvents(plainId))[0].payload.message, false, 'a plain reply carries no ask key')
})

test('[integration] a HELD ask leaves neither a message nor a card, and a rerun asks', async () => {
  assert.equal((await cli(AGENT, 'reply', ROOM, 'Looking at the release')).ok, true)
  assert.equal((await cli(OTHER_AGENT, 'reply', ROOM, 'CI is red')).ok, true)
  const before = await count('realtime_outbox')

  const held = await cli(AGENT, 'ask', ROOM, 'Ship anyway?', 'Ship', 'Wait')
  assert.equal(held.ok, false)
  assert.equal(held.exitCode, 2, 'HELD keeps its exit code')
  assert.match(held.text, /^not asked\. HELD/)
  assert.match(held.text, /CI is red/)
  assert.match(held.text, /rerun cumora ask/)
  assert.match(held.text, /a plain `cumora ask <convo_id> "<question>"/, 'the hold names the card command to send again')
  assert.doesNotMatch(held.text, /cumora reply/, 'a plain reply would post the question without its card')
  assert.deepEqual((await messagesBy(AGENT, ROOM)).map((m) => m.body), ['Looking at the release'])
  assert.equal(await count('message_asks'), 0)
  assert.equal(await count('realtime_outbox'), before)

  const again = await cli(AGENT, 'ask', ROOM, 'Ship anyway?', 'Ship', 'Wait')
  assert.equal(again.ok, true, again.text)
  assert.ok(await card(askedId(again.text)))
  assert.equal(await count('message_asks'), 1)
})

test('[integration] bad options, a long question, an email room and a room with no person are refused before anything is written', async () => {
  const nine = Array.from({ length: 9 }, (_, i) => `option ${i}`)
  const cases: Array<[string[], RegExp]> = [
    [['ask', ROOM, 'Pick one?', 'Only'], /^give 2 to 8 options/],
    [['ask', ROOM, 'Pick one?', ...nine], /^give 2 to 8 options/],
    [['ask', ROOM, 'Pick one?', 'Ship', ' ship '], /^the options must differ$/],
    [['ask', ROOM, 'Pick one?', 'Ship', 'x'.repeat(121)], /^each option must be 1 to 120 characters$/],
    [['ask', ROOM, 'x'.repeat(281), 'Ship', 'Wait'], /^the question must be at most 280 characters$/],
    [['ask', EMAIL, 'Pick one?', 'Ship', 'Wait'], /^questions work in chat rooms, not in email threads$/],
    [['ask', WHISPER, 'Pick one?', 'Ship', 'Wait'], /^nobody in \S+ is a person who could answer/],
    [['ask', LEFT_BY_PEOPLE, 'Pick one?', 'Ship', 'Wait'], /^nobody in \S+ is a person who could answer/],
  ]
  for (const [argv, refusal] of cases) {
    const res = await cli(AGENT, ...argv)
    assert.equal(res.ok, false, argv.join(' '))
    assert.match(res.text, refusal)
  }
  assert.equal(await count('messages'), 0)
  assert.equal(await count('message_asks'), 0)
  assert.equal(await count('realtime_outbox'), 0)
  assert.equal((await cli(AGENT, 'ask', ROOM, 'x'.repeat(280), 'Ship', 'Wait')).ok, true, '280 characters fit')

  assert.match((await runCli(['help'])).text, /ask list \[<convo_id>\]/)
  assert.match((await cli(AGENT, 'ask', '--help')).text, /^usage: ask <convo_id>[\s\S]*Nothing is posted/)
})

test('[integration] a person cannot ask, list or close questions', async () => {
  const questionId = askedId((await cli(AGENT, 'ask', ROOM, 'Pick one?', 'Ship', 'Wait')).text)
  for (const argv of [['ask', ROOM, 'Pick one?', 'Ship', 'Wait'], ['ask', 'list'], ['ask', 'close', questionId]]) {
    const res = await cli(ME, ...argv)
    assert.equal(res.ok, false, argv.join(' '))
    assert.match(res.text, /^unknown agent /)
  }
  assert.equal(await count('message_asks'), 1)
  assert.equal((await card(questionId))?.dismissed, null)
})

test('[integration] ask list shows only the caller\'s open questions in rooms it is still in', async () => {
  const inRoom = askedId((await cli(AGENT, 'ask', ROOM, 'Deploy main now?', 'Now', 'Later')).text)
  const inPair = askedId((await cli(AGENT, 'ask', PAIR, 'Roll back?', 'Yes', 'No')).text)
  const theirs = askedId((await cli(OTHER_AGENT, 'ask', ROOM, 'Who reviews?', 'Me', 'You')).text)
  assert.ok(inRoom && inPair && theirs)
  const answered = await seedAsk(ROOM)
  await answerAsk({ messageId: answered, companyId: COMPANY, personId: ME, input: { option: 0 } })
  const closed = await seedAsk(ROOM)
  assert.equal((await cli(AGENT, 'ask', 'close', closed)).ok, true)
  await seedAsk(ROOM, { kind: 'secret' })

  const all = await cli(AGENT, 'ask', 'list')
  assert.deepEqual(listedIds(all.text), [inRoom, inPair])
  assert.match(all.text, /cumora ask close <message_id> --reason/)
  assert.deepEqual(listedIds((await cli(AGENT, 'ask', 'list', ROOM)).text), [inRoom])
  assert.deepEqual(listedIds((await cli(OTHER_AGENT, 'ask', 'list')).text), [theirs])

  await pool.query(`DELETE FROM conversation_members WHERE conversation_id = $1 AND participant_id = $2`, [PAIR, AGENT])
  assert.deepEqual(listedIds((await cli(AGENT, 'ask', 'list')).text), [inRoom])
  const left = await cli(AGENT, 'ask', 'list', PAIR)
  assert.deepEqual([left.ok, left.text], [false, `you are not in ${PAIR}`])
  assert.equal((await cli(AGENT, 'ask', 'list', ROOM, PAIR)).ok, false, 'one room at most')

  await pool.query(`DELETE FROM conversation_members WHERE conversation_id = $1 AND participant_id = $2`, [ROOM, AGENT])
  assert.equal((await cli(AGENT, 'ask', 'list')).text, 'no open questions of yours')
})

test('[integration] ask close folds only the caller\'s own open choice, stores a redacted reason and posts nothing', async () => {
  const id = askedId((await cli(AGENT, 'ask', ROOM, 'Deploy main now?', 'Now', 'Later')).text)
  const messages = await count('messages')

  const theirs = await cli(OTHER_AGENT, 'ask', 'close', id, '--reason', 'tidying up')
  assert.equal(theirs.ok, false)
  assert.match(theirs.text, /is not a question of yours in a room you are still in/)
  assert.equal((await card(id))?.dismissed, null)

  const token = ['ghp', '_', 'a1B2c3D4e5F6g7H8i9J0k1L2'].join('')
  const closed = await cli(AGENT, 'ask', 'close', id, '--reason', `deployed with ${token}`)
  assert.equal(closed.ok, true, closed.text)
  assert.match(closed.text, /^closed · \S+\nIt folds for everyone in its room with your reason\. Nothing is posted/)
  assert.equal(await count('messages'), messages, 'nothing posted')
  const folded = await card(id)
  assert.equal(folded?.dismissed?.by, AGENT)
  assert.equal(folded?.dismissed?.reason, 'deployed with [redacted]')
  assert.equal(folded?.answer, null)
  const events = await askEvents(id)
  assert.equal(events.length, 2, 'one ask.updated for the question, one for the close')
  assert.deepEqual(events[1].payload.ask, folded)
  assert.deepEqual(events[1].payload.open, { members: 0, deciders: 0, firstMember: null, firstDecider: null, memberTimes: [], deciderTimes: [] })

  const again = await cli(AGENT, 'ask', 'close', id, '--reason', 'second reason')
  assert.equal(again.ok, true, 'closing twice ends where the agent wanted')
  assert.match(again.text, new RegExp(`closed already, by ${AGENT}`))
  assert.equal((await card(id))?.dismissed?.reason, 'deployed with [redacted]', 'the first reason stays')
  assert.equal((await askEvents(id)).length, 2)

  await answerAsk({ messageId: id, companyId: COMPANY, personId: ME, input: { option: 1 } })
  const late = await cli(AGENT, 'ask', 'close', id)
  assert.equal(late.ok, false)
  assert.match(late.text, /was answered already; the answer comes back as a person's reply quoting it/)

  const secret = await seedAsk(ROOM, { kind: 'secret' })
  assert.match((await cli(AGENT, 'ask', 'close', secret)).text, /is not a question of yours/)
  const elsewhere = await seedAsk(PAIR)
  await pool.query(`DELETE FROM conversation_members WHERE conversation_id = $1 AND participant_id = $2`, [PAIR, AGENT])
  assert.match((await cli(AGENT, 'ask', 'close', elsewhere)).text, /is not a question of yours in a room you are still in/)
  assert.equal((await card(elsewhere))?.dismissed, null)

  const open = await seedAsk(ROOM)
  for (const argv of [[], [open, 'answered in their message'], [open, '--reason'], [open, '--reason', 'a', '--', 'b']]) {
    const res = await cli(AGENT, 'ask', 'close', ...argv)
    assert.equal(res.ok, false, argv.join(' '))
    assert.match(res.text, /^usage: ask close <message_id>/)
  }
  const long = await cli(AGENT, 'ask', 'close', open, '--reason', 'x'.repeat(201))
  assert.deepEqual([long.ok, long.text], [false, 'the reason must be at most 200 characters'])
  assert.equal((await card(open))?.dismissed, null)
})

test('[integration] an agent that asks again hears of its older open question', async () => {
  const first = await cli(AGENT, 'ask', ROOM, 'Deploy main now?', 'Now', 'Later')
  assert.equal(first.ok, true, first.text)
  assert.ok(!first.text.includes('still open'), 'nothing older yet')
  const firstId = askedId(first.text)

  const refused = await cli(AGENT, 'ask', ROOM, 'Deploy main tonight?', 'Tonight', 'Tomorrow')
  assert.equal(refused.ok, false)
  assert.match(refused.text, /^not asked\. you already posted/)
  assert.equal(await count('message_asks'), 1, 'a refused reply inserts nothing')
  assert.equal((await messagesBy(AGENT, ROOM)).length, 1)

  const second = await cli(AGENT, 'ask', ROOM, 'Deploy main tonight?', 'Tonight', 'Tomorrow', '--continue')
  assert.equal(second.ok, true, second.text)
  assert.match(second.text, /Your older questions in this room are still open:/)
  assert.deepEqual(listedIds(second.text), [firstId])
  assert.match(second.text, /cumora ask close <message_id> --reason/)
})

test('[integration] --body takes text above the question as a flag, a flag with =, or after a final --', async () => {
  const body = async (...argv: string[]) => {
    const res = await cli(AGENT, 'ask', PAIR, 'Pick a time?', 'Now', 'Later', ...argv)
    assert.equal(res.ok, true, res.text)
    const [message] = (await messagesBy(AGENT, PAIR)).filter((m) => m.id === askedId(res.text))
    assert.equal((await card(message.id))?.question, 'Pick a time?')
    return message.body
  }
  assert.equal(await body('--body', 'Release is ready.\\nTwo fixes left.'), 'Release is ready.\nTwo fixes left.\n\nPick a time?')
  assert.equal(await body('--body', 'real\nnewline'), 'real\nnewline\n\nPick a time?')
  assert.equal(await body('--body', '--- notes'), '--- notes\n\nPick a time?', 'no flag starts with three dashes')
  assert.equal(await body('--body=--- notes ---'), '--- notes ---\n\nPick a time?')
  assert.equal(await body('--', '--- heading\\n`code` $(x)', 'more'), '--- heading\\n`code` $(x) more\n\nPick a time?')
  assert.equal(await body('--continue', '--', 'after flags'), 'after flags\n\nPick a time?')

  const bare = await cli(AGENT, 'ask', PAIR, 'Pick a time?', 'Now', 'Later', '--body', '--continue')
  assert.equal(bare.ok, false)
  assert.match(bare.text, /^--body needs its text right after it/)
  const twice = await cli(AGENT, 'ask', PAIR, 'Pick a time?', 'Now', 'Later', '--body', 'one', '--', 'two')
  assert.equal(twice.ok, false)
  assert.match(twice.text, /^give the text above the question once/)
})
