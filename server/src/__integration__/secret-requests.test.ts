import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { after, before, beforeEach, test } from 'node:test'
import express from 'express'
import { MAX_SECRET_BYTES, SECRET_TAKE_WINDOW_MS } from '../../../shared/askSecret.js'
import { runCli } from '../agents/cli.js'
import { signAgentToken } from '../agents/runtime/jwt.js'
import { runtimeRouter } from '../agents/runtime/server.js'
import { api } from '../api/router.js'
import { openSecret } from '../askSecrets.js'
import { PUBLIC_ASK, type PublicAsk } from '../asks.js'
import { pool } from '../db/pool.js'
import { DEV_AGENT_RUNTIME_SECRET, env } from '../env.js'
import { __setNotifyHookForTesting } from '../push.js'
import { redis } from '../redis.js'
import { ensureSchemaOnce, resetAllTables, seedUserMembership, teardownAll } from './_helpers.js'

const run = randomUUID().slice(0, 8)
const COMPANY = `c-secreq-${run}`
const ME = `u-secreq-me-${run}`
const PEER = `u-secreq-peer-${run}`
const OUTSIDER = `u-secreq-out-${run}`
const AGENT = `a-secreq-${run}`
const OTHER_AGENT = `a-secreq-other-${run}`
const ROOM = `g-secreq-${run}`
const WHISPER = `g-secreq-whisper-${run}`
const EMAIL = `e-secreq-${run}`
const COMPUTER = `cmp-${AGENT}`
const ENTRY = 'cumora:ask-secret:'
const USAGE = 'usage: secret request <convo_id> "<what it is for>" [--body "<text above it>"]\n       secret take <message_id>'

type Body = any

let server: Server
let base = ''
const entries = new Set<string>()
const logged: string[] = []
const writes = { out: process.stdout.write, err: process.stderr.write }

function tee(stream: NodeJS.WriteStream, write: typeof process.stdout.write): void {
  stream.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
    logged.push(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'))
    return (write as (...args: unknown[]) => boolean).call(stream, chunk, ...rest)
  }) as typeof stream.write
}

before(async () => {
  await ensureSchemaOnce()
  tee(process.stdout, writes.out)
  tee(process.stderr, writes.err)
  const app = express()
  app.use((req, _res, next) => {
    const user = req.headers['x-test-user']
    if (typeof user === 'string') (req as unknown as { authUserId: string }).authUserId = user
    next()
  })
  app.use('/api', api)
  app.use('/runtime', runtimeRouter)
  server = await new Promise<Server>((resolve) => {
    const s = createServer(app).listen(0, '127.0.0.1', () => resolve(s))
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  base = `http://127.0.0.1:${address.port}`
})

beforeEach(async () => {
  await resetAllTables()
  await pool.query(`INSERT INTO companies (id, name, slug, owner_user_id) VALUES ($1, $1, $1, $2)`, [COMPANY, ME])
  for (const userId of [ME, PEER, OUTSIDER]) await seedUserMembership(userId, COMPANY)
  for (const agentId of [AGENT, OTHER_AGENT]) {
    await pool.query(
      `INSERT INTO computers (id, company_id, name, kind, available_engines, status, daemon_version)
       VALUES ($1, $2, 'Laptop', 'local', '["claude"]'::jsonb, 'online', '0.18.11')`,
      [`cmp-${agentId}`, COMPANY],
    )
    await pool.query(
      `INSERT INTO participants (id, company_id, kind, name, role, initial, avatar_bg, status, system_prompt, computer_id, engine)
       VALUES ($1, $2, 'agent', $1, 'ops', 'A', '#abcdef', 'avail', 'test', $3, 'claude')`,
      [agentId, COMPANY, `cmp-${agentId}`],
    )
  }
  for (const [roomId, kind, members] of [
    [ROOM, 'group', [ME, PEER, AGENT, OTHER_AGENT]],
    [WHISPER, 'group', [AGENT, OTHER_AGENT]],
    [EMAIL, 'email', [ME, AGENT]],
  ] as const) {
    await pool.query(
      `INSERT INTO conversations (id, kind, title, members, company_id) VALUES ($1, $2, $1, $3::jsonb, $4)`,
      [roomId, kind, JSON.stringify(members), COMPANY],
    )
  }
})

after(async () => {
  process.stdout.write = writes.out
  process.stderr.write = writes.err
  if (entries.size) await redis.del(...entries)
  await teardownAll(server)
})

const entry = (messageId: string) => {
  const key = `${ENTRY}${messageId}`
  entries.add(key)
  return key
}

const cli = (as: string, ...argv: string[]) => runCli(['--as', as, ...argv])
const requestedId = (text: string) => text.match(/^asked for a secret · (\S+)/)?.[1] ?? ''
const count = async (table: string) => (await pool.query<{ n: number }>(`SELECT COUNT(*)::int AS n FROM ${table}`)).rows[0].n

async function seedCard(kind: 'secret' | 'choice' | 'agent' = 'secret'): Promise<string> {
  const messageId = `m-secreq-${randomUUID()}`
  entry(messageId)
  const { rows: [{ seq }] } = await pool.query<{ seq: number }>(
    `INSERT INTO conversation_counters (conversation_id, next_sequence) VALUES ($1, 2)
     ON CONFLICT (conversation_id) DO UPDATE SET next_sequence = conversation_counters.next_sequence + 1
     RETURNING next_sequence - 1 AS seq`,
    [ROOM],
  )
  await pool.query(
    `INSERT INTO messages (id, conversation_id, author_id, kind, body, sequence, company_id)
     VALUES ($1, $2, $3, 'text', '🔑 Deploy key', $4, $5)`,
    [messageId, ROOM, AGENT, seq, COMPANY],
  )
  await pool.query(
    `INSERT INTO message_asks (message_id, company_id, conversation_id, agent_id, kind, question, options, change_request)
     VALUES ($1, $2, $3, $4, $5, 'Deploy key', $6::jsonb, $7::jsonb)`,
    [messageId, COMPANY, ROOM, AGENT, kind, JSON.stringify(kind === 'choice' ? ['Now', 'Later'] : []),
      kind === 'agent' ? JSON.stringify({ action: 'create', after: { name: 'Builder' } }) : null],
  )
  return messageId
}

async function card(messageId: string): Promise<PublicAsk> {
  const { rows } = await pool.query<{ ask: PublicAsk }>(`SELECT ${PUBLIC_ASK} AS ask FROM message_asks a WHERE a.message_id = $1`, [messageId])
  return rows[0].ask
}

async function replies(messageId: string) {
  const { rows } = await pool.query<{ id: string; author_id: string; body: string }>(
    `SELECT id, author_id, body FROM messages WHERE quoted_message_id = $1 ORDER BY sequence`, [messageId],
  )
  return rows
}

async function events(channel: string, where: string, id: string): Promise<Body[]> {
  const { rows } = await pool.query<{ payload: Body }>(
    `SELECT payload FROM realtime_outbox WHERE channel = $1 AND ${where} = $2 ORDER BY created_at, id`, [channel, id],
  )
  return rows.map((r) => r.payload)
}

async function post(as: string, path: string, body: unknown = {}): Promise<{ status: number; body: Body }> {
  const res = await fetch(`${base}/api${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-company-id': COMPANY, 'x-test-user': as },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: await res.json().catch(() => null) }
}

const send = (as: string, messageId: string, value: unknown) => post(as, `/asks/${messageId}/secret`, { value })

async function listed(as: string) {
  const res = await fetch(`${base}/api/conversations`, { headers: { 'x-company-id': COMPANY, 'x-test-user': as } })
  assert.equal(res.status, 200)
  const row = (await res.json() as Body[]).find((c) => c.id === ROOM)
  return { unread: row.unreadCount, mentions: row.unreadMentions, last: row.lastMessage?.id ?? null, at: row.updatedAt }
}

async function until(done: () => boolean): Promise<void> {
  for (const end = Date.now() + 5_000; !done(); await new Promise((r) => setTimeout(r, 25))) {
    if (Date.now() > end) throw new Error('timed out')
  }
}

async function sent(messageId: string, value: string): Promise<void> {
  const res = await send(ME, messageId, value)
  assert.equal(res.status, 200, JSON.stringify(res.body))
}

async function take(messageId: string): Promise<{ status: number; bytes: Buffer }> {
  const { rows: [p] } = await pool.query<{ computer_id: string | null; runtime_assignment_id: string }>(
    `SELECT computer_id, runtime_assignment_id FROM participants WHERE id = $1`, [AGENT],
  )
  const token = await signAgentToken({ agentId: AGENT, companyId: COMPANY, computerId: p.computer_id, assignmentId: p.runtime_assignment_id })
  const key = encodeURIComponent(`attachments/ask-secret/${messageId}`)
  const res = await fetch(`${base}/runtime/attachment?key=${key}&messageId=${encodeURIComponent(messageId)}`, {
    headers: { authorization: `Bearer ${token}` },
    redirect: 'manual',
  })
  return { status: res.status, bytes: Buffer.from(await res.arrayBuffer()) }
}

const sealedValue = async (messageId: string) => {
  const sealed = await redis.get(entry(messageId))
  return sealed === null ? null : openSecret(sealed, messageId)?.toString('utf8') ?? null
}

async function withDevSecret<T>(work: () => Promise<T>): Promise<T> {
  const kept = env.AGENT_RUNTIME_SECRET
  env.AGENT_RUNTIME_SECRET = DEV_AGENT_RUNTIME_SECRET
  try {
    return await work()
  } finally {
    env.AGENT_RUNTIME_SECRET = kept
  }
}

async function redisText(key: string): Promise<string> {
  switch (await redis.type(key)) {
    case 'string': return (await redis.get(key)) ?? ''
    case 'hash': return JSON.stringify(await redis.hgetall(key))
    case 'list': return JSON.stringify(await redis.lrange(key, 0, -1))
    case 'set': return JSON.stringify(await redis.smembers(key))
    case 'zset': return JSON.stringify(await redis.zrange(key, 0, -1))
    case 'stream': return JSON.stringify(await redis.xrange(key, '-', '+'))
    default: return ''
  }
}

/** Every place that holds `value`: each table as text, each Redis key (and
 *  what each sealed entry opens to) and everything this process logged. */
async function holders(value: string): Promise<string[]> {
  const forms = [value, Buffer.from(value).toString('hex'), Buffer.from(value).toString('base64')]
  const found: string[] = []
  const { rows: tables } = await pool.query<{ name: string }>(
    `SELECT format('%I.%I', table_schema, table_name) AS name FROM information_schema.tables
      WHERE table_type = 'BASE TABLE' AND table_schema NOT IN ('pg_catalog', 'information_schema')`,
  )
  assert.ok(tables.some((t) => t.name.endsWith('.realtime_outbox')) && tables.some((t) => t.name.endsWith('.message_asks')))
  for (const { name } of tables) {
    const { rowCount } = await pool.query(
      `SELECT 1 FROM ${name} t
        WHERE position($1 in t::text) > 0 OR position($2 in t::text) > 0 OR position($3 in t::text) > 0
        LIMIT 1`,
      forms,
    )
    if (rowCount) found.push(`table ${name}`)
  }
  let cursor = '0'
  do {
    const [next, keys] = await redis.scan(cursor, 'COUNT', 1000)
    cursor = next
    for (const key of keys) {
      const text = await redisText(key)
      if (forms.some((form) => text.includes(form))) found.push(`redis ${key}`)
      if (key.startsWith(ENTRY) && openSecret(text, key.slice(ENTRY.length))?.toString('utf8') === value) found.push(`sealed ${key}`)
    }
  } while (cursor !== '0')
  const log = logged.join('')
  if (forms.some((form) => log.includes(form))) found.push('log')
  return found
}

test('[integration] secret request posts one message and its secret card in one transaction', async () => {
  const res = await cli(AGENT, 'secret', 'request', ROOM, 'Deploy key for staging', '--body', 'The build needs it.')
  assert.equal(res.ok, true, res.text)
  const id = requestedId(res.text)
  entry(id)
  assert.equal(res.text, `asked for a secret · ${id}\nWhen a person sends it, their reply quotes ${id}. Then run: cumora secret take ${id}`)
  assert.deepEqual(res.sideEffects?.map((e) => [e.event, e.messageId]), [['message.posted', id]])

  const { rows } = await pool.query<{ id: string; body: string }>(`SELECT id, body FROM messages WHERE author_id = $1`, [AGENT])
  assert.deepEqual(rows, [{ id, body: 'The build needs it.\n\n🔑 Deploy key for staging' }])
  const ask = await card(id)
  assert.deepEqual(
    [ask.kind, ask.agentId, ask.question, ask.options, ask.answer, ask.dismissed, ask.takenAt, ask.rev],
    ['secret', AGENT, 'Deploy key for staging', [], null, null, null, 0],
  )
  const [message, ...moreMessages] = await events('cumora:msg.new', `payload->'message'->>'id'`, id)
  const [created, ...moreAsks] = await events('cumora:asks', `payload->>'messageId'`, id)
  assert.ok(message && created && moreMessages.length === 0 && moreAsks.length === 0, 'one event of each')
  assert.deepEqual(message.message.ask, ask)
  assert.deepEqual(created.ask, ask)
  const askedAt = [new Date(ask.createdAt).toISOString()]
  assert.deepEqual(created.open, { members: 1, deciders: 1, firstMember: id, firstDecider: id, memberTimes: askedAt, deciderTimes: askedAt })
})

test('[integration] a HELD secret request leaves neither a message nor a card, names cumora secret request, and a rerun asks', async () => {
  assert.equal((await cli(AGENT, 'reply', ROOM, 'Looking at the deploy')).ok, true)
  assert.equal((await cli(OTHER_AGENT, 'reply', ROOM, 'CI is red')).ok, true)
  const outbox = await count('realtime_outbox')

  const held = await cli(AGENT, 'secret', 'request', ROOM, 'Deploy key')
  assert.equal(held.ok, false)
  assert.equal(held.exitCode, 2)
  assert.match(held.text, /^not asked\. HELD/)
  assert.match(held.text, /CI is red/)
  assert.match(held.text, /a plain `cumora secret request <convo_id> "<what it is for>"` will go through/)
  assert.match(held.text, /\nTo ask after all, rerun cumora secret request; its --continue and --send-anyway work as in reply\.$/)
  assert.doesNotMatch(held.text, /cumora reply|cumora ask/)
  assert.equal(await count('message_asks'), 0)
  assert.equal(await count('realtime_outbox'), outbox)
  const { rows } = await pool.query<{ body: string }>(`SELECT body FROM messages WHERE author_id = $1`, [AGENT])
  assert.deepEqual(rows.map((r) => r.body), ['Looking at the deploy'])

  const again = await cli(AGENT, 'secret', 'request', ROOM, 'Deploy key')
  assert.equal(again.ok, true, again.text)
  entry(requestedId(again.text))
  assert.equal((await card(requestedId(again.text))).kind, 'secret')
})

test('[integration] fix 5: secret request refuses bad input, an email room, a room with no person, and a cloud, old or unsandboxed computer before anything is written', async () => {
  const cases: Array<[string, string[], string | RegExp]> = [
    [AGENT, ['secret'], USAGE],
    [AGENT, ['secret', 'request', ROOM], USAGE],
    [AGENT, ['secret', 'request', ROOM, 'Deploy key', 'extra'], USAGE],
    [AGENT, ['secret', 'request', ROOM, 'x'.repeat(281)], 'the question must be at most 280 characters'],
    [AGENT, ['secret', 'request', EMAIL, 'Deploy key'], 'secret requests work in chat rooms, not in email threads'],
    [AGENT, ['secret', 'request', WHISPER, 'Deploy key'], `nobody in ${WHISPER} is a person who could send it; ask in a room with people in it`],
    [AGENT, ['secret', 'request', `g-missing-${run}`, 'Deploy key'], `conversation g-missing-${run} not found or no longer authorized`],
    [ME, ['secret', 'request', ROOM, 'Deploy key'], `unknown agent ${ME} (no company)`],
  ]
  for (const [as, argv, refusal] of cases) {
    const res = await cli(as, ...argv)
    assert.equal(res.ok, false, argv.join(' '))
    if (typeof refusal === 'string') assert.equal(res.text, refusal)
    else assert.match(res.text, refusal)
  }

  const computers: Array<[string, unknown[], string]> = [
    [`UPDATE participants SET computer_id = NULL WHERE id = $1`, [AGENT], 'secrets reach only agents on a computer of their own'],
    [`UPDATE computers SET daemon_version = '0.18.9' WHERE id = $1`, [COMPUTER], "secrets need cumora 0.18.10 or later on the agent's computer"],
    [`UPDATE computers SET unsandboxed_active = true WHERE id = $1`, [COMPUTER], 'secrets do not reach an agent whose computer runs unsandboxed'],
  ]
  for (const [change, params, refusal] of computers) {
    await pool.query(change, params)
    const res = await cli(AGENT, 'secret', 'request', ROOM, 'Deploy key')
    assert.equal(res.ok, false)
    assert.equal(res.text, refusal)
    await pool.query(`UPDATE participants SET computer_id = $2 WHERE id = $1`, [AGENT, COMPUTER])
    await pool.query(`UPDATE computers SET daemon_version = '0.18.10', unsandboxed_active = false WHERE id = $1`, [COMPUTER])
  }

  assert.equal(await count('messages'), 0)
  assert.equal(await count('message_asks'), 0)
  assert.equal(await count('realtime_outbox'), 0)
  assert.equal((await cli(AGENT, 'secret', 'request', ROOM, 'x'.repeat(280))).ok, true, '280 characters and cumora 0.18.10 sandboxed fit')
})

test('[integration] the help names secret request and take, and secret --help explains them', async () => {
  const help = (await runCli(['help'])).text
  assert.match(help, /\n {2}secret request <convo_id> "<what it is for>" {2}— ask the room's people for a secret/)
  assert.match(help, /\n {2}secret take <message_id> {10}— save the secret a person sent you as a file in your Agent home\n/)
  const own = await cli(AGENT, 'secret', '--help')
  assert.equal(own.ok, true)
  assert.ok(own.text.startsWith(`${USAGE}\n\nNever ask for a secret`), own.text)
  assert.match(own.text, /A take works again for\n10 minutes after your first one/)
  assert.match(own.text, /never print it\.$/)
})

test('[integration] secret take answers the daemon\'s read for the card id: the descriptor names the card, and only the daemon\'s read takes it', async () => {
  const id = await seedCard()
  const value = `sk-take-${randomUUID()}`
  await sent(id, value)

  const res = await cli(AGENT, 'secret', 'take', id)
  assert.equal(res.ok, true, res.text)
  assert.equal(res.text, `secret for ${id}: your daemon saved it as the file named below. Move it with mv into a folder of your own now; never print it.`)
  assert.deepEqual(res.attachmentReads, [{
    messageId: id,
    attachments: [{ kind: 'file', name: 'secret', mime: 'application/octet-stream', key: `attachments/ask-secret/${id}` }],
  }])
  assert.equal((await card(id)).takenAt, null, 'the command itself takes nothing')

  const read = await take(id)
  assert.equal(read.status, 200)
  assert.equal(read.bytes.toString('utf8'), value)
  assert.ok((await card(id)).takenAt)
  assert.equal((await cli(AGENT, 'secret', 'take', id)).ok, true, 'a retry inside the window still names the file')
})

test('[integration] secret take refuses up front with each reason\'s text and no descriptor', async () => {
  const open = await seedCard()
  const ready = await seedCard()
  await sent(ready, `sk-ready-${randomUUID()}`)
  const stale = await seedCard()
  await sent(stale, `sk-stale-${randomUUID()}`)
  await pool.query(`UPDATE message_asks SET answered_at = NOW() - interval '25 hours' WHERE message_id = $1`, [stale])
  const late = await seedCard()
  await sent(late, `sk-late-${randomUUID()}`)
  await pool.query(`UPDATE message_asks SET taken_at = NOW() - interval '11 minutes' WHERE message_id = $1`, [late])
  const choice = await seedCard('choice')

  const refused = async (as: string, argv: string[], text: string) => {
    const res = await cli(as, 'secret', 'take', ...argv)
    assert.equal(res.ok, false, argv.join(' '))
    assert.equal(res.text, text)
    assert.equal(res.attachmentReads, undefined)
  }
  await refused(AGENT, [], USAGE)
  await refused(AGENT, [ready, 'extra'], USAGE)
  await refused(AGENT, [`m-missing-${run}`], 'no such secret request')
  await refused(AGENT, [choice], 'that card is not a secret request')
  await refused(OTHER_AGENT, [ready], 'only the agent that asked can take this secret')
  await refused(AGENT, [open], 'nobody has sent this secret yet')
  await refused(AGENT, [stale], 'this secret expired or was already taken')
  await refused(AGENT, [late], 'this secret expired or was already taken')

  await pool.query(`UPDATE participants SET computer_id = NULL WHERE id = $1`, [AGENT])
  await refused(AGENT, [ready], 'secrets reach only agents on a computer of their own')
  await pool.query(`UPDATE participants SET computer_id = $2 WHERE id = $1`, [AGENT, COMPUTER])
  await pool.query(`UPDATE computers SET daemon_version = '0.18.9' WHERE id = $1`, [COMPUTER])
  await refused(AGENT, [ready], "secrets need cumora 0.18.10 or later on the agent's computer")
  await pool.query(`UPDATE computers SET daemon_version = '0.18.11', unsandboxed_active = true WHERE id = $1`, [COMPUTER])
  await refused(AGENT, [ready], 'secrets do not reach an agent whose computer runs unsandboxed')
  await pool.query(`UPDATE computers SET unsandboxed_active = false WHERE id = $1`, [COMPUTER])

  await pool.query(`DELETE FROM conversation_members WHERE conversation_id = $1 AND participant_id = $2`, [ROOM, AGENT])
  await refused(AGENT, [ready], 'this agent has left the room')
  await pool.query(`UPDATE participants SET departed_at = NOW() WHERE id = $1`, [AGENT])
  await refused(AGENT, [ready], `unknown agent ${AGENT} (no company)`)
  assert.equal((await card(ready)).takenAt, null)
})

test('[integration] fix 1: with the development default AGENT_RUNTIME_SECRET, secret request, secret take and the send route refuse with secrets_disabled', async () => {
  const id = await seedCard()
  const ready = await seedCard()
  await sent(ready, `sk-ready-${randomUUID()}`)
  await withDevSecret(async () => {
    const request = await cli(AGENT, 'secret', 'request', ROOM, 'Deploy key')
    assert.deepEqual([request.ok, request.text], [false, 'secret requests are disabled on this server'])
    const taken = await cli(AGENT, 'secret', 'take', ready)
    assert.deepEqual([taken.ok, taken.text, taken.attachmentReads], [false, 'secret requests are disabled on this server', undefined])
    assert.deepEqual(await send(ME, id, 'sk-disabled'), {
      status: 503, body: { error: 'secret requests are disabled on this server', code: 'secrets_disabled' },
    })
  })
  assert.equal((await card(id)).answer, null)
  assert.equal(await redis.exists(entry(id)), 0)
  assert.equal(await count('message_asks'), 2)
})

test('[integration] a send posts one reply quoting the card, marks it sent, trims the value and ends a multi-line one with a newline', async () => {
  const id = await seedCard()
  const value = `sk-send-${randomUUID()}`
  const res = await send(PEER, id, `  ${value} \n`)
  assert.equal(res.status, 200, JSON.stringify(res.body))
  const ask = await card(id)
  const replyId = res.body.replyId
  assert.deepEqual(res.body, { ask, replyId })
  assert.deepEqual(ask.answer && [ask.answer.by, ask.answer.option, ask.answer.text, ask.answer.messageId], [PEER, null, null, replyId])
  assert.equal(ask.rev, 1)
  assert.deepEqual(await replies(id), [{ id: replyId, author_id: PEER, body: `🔑 Sent securely. @${AGENT} takes it with cumora secret take ${id}.` }])
  const [message] = await events('cumora:msg.new', `payload->'message'->>'id'`, replyId)
  assert.deepEqual(message.message.answersAsk, { questionId: id, kind: 'secret' })
  assert.equal(message.message.quotedMessageId, id)
  const [updated] = await events('cumora:asks', `payload->>'messageId'`, id)
  assert.deepEqual(updated.ask, ask)
  assert.equal((await take(id)).bytes.toString('utf8'), value)

  const key = await seedCard()
  await sent(key, '\n  -----BEGIN KEY-----\nabc\n-----END KEY-----  \n\n')
  assert.equal((await take(key)).bytes.toString('utf8'), '-----BEGIN KEY-----\nabc\n-----END KEY-----\n')
})

test('[integration] people never see the reply a send posts: another person\'s room row keeps its preview, unread, mentions and time, and no push goes out for it, while the asking agent gets its message.new and reads it in its inbox; a plain message with the same body and a question\'s answer still count', async () => {
  const pushed: string[] = []
  __setNotifyHookForTesting((args) => { pushed.push(args.messageId) })
  try {
    await pool.query(`UPDATE participants SET status = 'resting' WHERE id = $1`, [PEER])
    const id = await seedCard()
    const question = await seedCard('choice')
    const before = await listed(PEER)
    assert.deepEqual([before.unread, before.mentions, before.last], [2, 0, question])

    const res = await send(ME, id, `sk-hidden-${randomUUID()}`)
    assert.equal(res.status, 200, JSON.stringify(res.body))
    const replyId: string = res.body.replyId
    assert.deepEqual(await listed(PEER), before)
    const [message, ...more] = await events('cumora:msg.new', `payload->'message'->>'id'`, replyId)
    assert.deepEqual([message.message.authorId, message.message.answersAsk, more.length], [ME, { questionId: id, kind: 'secret' }, 0])
    const inbox = await cli(AGENT, 'inbox', ROOM, '--json')
    assert.equal(inbox.ok, true, inbox.text)
    assert.ok((JSON.parse(inbox.text) as { id: string }[]).some((m) => m.id === replyId), inbox.text)

    const plain = await post(ME, `/conversations/${ROOM}/messages`, { body: `🔑 Sent securely. @${AGENT} takes it with cumora secret take ${id}.` })
    assert.equal(plain.status, 202, JSON.stringify(plain.body))
    const counted = await listed(PEER)
    assert.deepEqual([counted.unread, counted.mentions, counted.last], [3, 0, plain.body.id])
    assert.ok(counted.at > before.at, `a plain message moves the room up: ${counted.at} after ${before.at}`)
    const answered = await post(ME, `/asks/${question}/answer`, { option: 0 })
    assert.equal(answered.status, 200, JSON.stringify(answered.body))
    const after = await listed(PEER)
    assert.deepEqual([after.unread, after.mentions, after.last], [4, 0, answered.body.replyId])

    await until(() => pushed.includes(plain.body.id) && pushed.includes(answered.body.replyId))
    assert.ok(!pushed.includes(replyId), `pushed ${pushed.join(', ')}`)
  } finally {
    __setNotifyHookForTesting(null)
  }
})

test('[integration] the send route refuses with each code, its status and text, and changes nothing', async () => {
  const id = await seedCard()
  const choice = await seedCard('choice')
  const request = await seedCard('agent')
  const notFound = { error: 'no such secret request', code: 'not_found' }
  const wrongKind = { error: 'that card is not a secret request', code: 'wrong_kind' }
  const empty = { error: 'the secret is empty', code: 'empty' }
  const tooLong = { error: `the secret must be at most ${MAX_SECRET_BYTES} bytes`, code: 'too_long' }
  const left = { error: 'the agent that asked has left this room', code: 'agent_left' }
  const cases: Array<[string, string, unknown, number, Body]> = [
    [ME, `m-missing-${run}`, 'sk-x', 404, notFound],
    [OUTSIDER, id, 'sk-x', 404, notFound],
    [ME, choice, 'sk-x', 400, wrongKind],
    [ME, request, 'sk-x', 400, wrongKind],
    [ME, id, undefined, 400, empty],
    [ME, id, ' \n\t ', 400, empty],
    [ME, id, 42, 400, empty],
    [ME, id, 'x'.repeat(MAX_SECRET_BYTES + 1), 400, tooLong],
    [ME, id, `a\n${'x'.repeat(MAX_SECRET_BYTES - 2)}`, 400, tooLong],
    [ME, id, 'é'.repeat(MAX_SECRET_BYTES / 2 + 1), 400, tooLong],
  ]
  for (const [as, messageId, value, status, body] of cases) {
    assert.deepEqual(await send(as, messageId, value), { status, body }, `${as} ${messageId} ${String(value).slice(0, 20)}`)
  }
  await pool.query(`UPDATE participants SET departed_at = NOW() WHERE id = $1`, [AGENT])
  assert.deepEqual(await send(ME, id, 'sk-x'), { status: 410, body: left })
  await pool.query(`UPDATE participants SET departed_at = NULL WHERE id = $1`, [AGENT])
  for (const messageId of [id, choice, request]) {
    assert.equal((await card(messageId)).answer, null)
    assert.deepEqual(await replies(messageId), [])
  }
  assert.equal(await redis.exists(entry(id)), 0)
  assert.equal(await count('realtime_outbox'), 0)

  assert.equal((await send(ME, id, 'x'.repeat(MAX_SECRET_BYTES))).status, 200, '16 KiB fits')
  const again = await send(PEER, id, 'sk-again')
  assert.deepEqual(again, { status: 409, body: { error: 'someone sent it first', code: 'decided', ask: await card(id) } })
  assert.equal(again.body.ask.answer?.by, ME)
  assert.equal((await replies(id)).length, 1)

  const leaving = await seedCard()
  await pool.query(`DELETE FROM conversation_members WHERE conversation_id = $1 AND participant_id = $2`, [ROOM, AGENT])
  assert.deepEqual(await send(ME, leaving, 'sk-x'), { status: 410, body: left })
  assert.equal((await card(leaving)).answer, null)
  assert.equal(await redis.exists(entry(leaving)), 0)
})

test('[integration] dismiss closes an open secret request, which still takes a send; a sent one is not dismissed', async () => {
  const id = await seedCard()
  const dismissed = await post(ME, `/asks/${id}/dismiss`)
  assert.equal(dismissed.status, 200, JSON.stringify(dismissed.body))
  assert.equal(dismissed.body.ask.dismissed.by, ME)
  const value = `sk-dismissed-${randomUUID()}`
  const res = await send(PEER, id, value)
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.ok(res.body.ask.dismissed && res.body.ask.answer)
  assert.equal((await take(id)).bytes.toString('utf8'), value)

  const answered = await seedCard()
  await sent(answered, `sk-answered-${randomUUID()}`)
  const late = await post(ME, `/asks/${answered}/dismiss`)
  assert.equal(late.status, 409)
  assert.equal(late.body.ask.dismissed, null)
})

test('[integration] fix 8 leak test: a sent value is only in its sealed entry until the take window ends (fix 2), and a refused, second or rolled-back send (fix 3) leaves its value nowhere', async () => {
  const id = await seedCard()
  const value = `sk-leak-${randomUUID()}`
  const tooLong = `sk-long-${randomUUID()}`
  const second = `sk-second-${randomUUID()}`
  const rolledBack = `sk-rolled-${randomUUID()}`

  const refusedLong = await send(ME, id, tooLong.padEnd(MAX_SECRET_BYTES + 1, 'x'))
  assert.equal(refusedLong.status, 400)
  const accepted = await send(ME, id, value)
  assert.equal(accepted.status, 200)
  const refusedSecond = await send(PEER, id, second)
  assert.equal(refusedSecond.status, 409)
  for (const res of [refusedLong, accepted, refusedSecond]) {
    for (const v of [value, tooLong, second]) assert.ok(!JSON.stringify(res.body).includes(v), 'no response carries a value')
  }
  assert.deepEqual(await holders(value), [`sealed ${entry(id)}`])
  assert.deepEqual(await holders(tooLong), [])
  assert.deepEqual(await holders(second), [])

  const first = await take(id)
  assert.equal(first.bytes.toString('utf8'), value)
  assert.deepEqual(await holders(value), [`sealed ${entry(id)}`], 'inside the window only the sealed entry holds it')
  const left = await redis.pttl(entry(id))
  assert.ok(left > 0 && left <= SECRET_TAKE_WINDOW_MS)
  await pool.query(
    `UPDATE message_asks SET taken_at = NOW() - $2 * interval '1 millisecond' WHERE message_id = $1`,
    [id, SECRET_TAKE_WINDOW_MS - 5000],
  )
  assert.equal((await take(id)).status, 200)
  for (let waited = 0; await redis.exists(entry(id)) && waited < 15_000; waited += 100) {
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  assert.equal(await redis.exists(entry(id)), 0, 'the entry is gone when the window ends')
  assert.deepEqual(await holders(value), [])

  const broken = await seedCard()
  const fail = `fail_reply_${run}`
  await pool.query(`CREATE FUNCTION ${fail}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'the reply insert failed'; END $$`)
  await pool.query(
    `CREATE TRIGGER ${fail} BEFORE INSERT ON messages FOR EACH ROW
       WHEN (NEW.quoted_message_id = '${broken}') EXECUTE FUNCTION ${fail}()`,
  )
  let failed: { status: number; body: Body }
  try {
    failed = await send(ME, broken, rolledBack)
  } finally {
    await pool.query(`DROP TRIGGER ${fail} ON messages`)
    await pool.query(`DROP FUNCTION ${fail}()`)
  }
  assert.equal(failed.status, 500)
  assert.ok(!JSON.stringify(failed.body).includes(rolledBack))
  assert.match(logged.join(''), /the reply insert failed/, 'the log was captured')
  assert.equal((await card(broken)).answer, null)
  assert.deepEqual(await replies(broken), [])
  assert.equal(await redis.exists(entry(broken)), 0)
  assert.deepEqual(await holders(rolledBack), [])
  await sent(broken, `sk-after-${randomUUID()}`)
})

test('[integration] two sends at once: one 200 and one 409, one reply, and only the winner\'s value is sealed (race not proven on PGlite)', async () => {
  const id = await seedCard()
  const values = [`sk-race-a-${randomUUID()}`, `sk-race-b-${randomUUID()}`]
  const results = await Promise.all([send(ME, id, values[0]), send(PEER, id, values[1])])
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409])
  const winner = results.findIndex((r) => r.status === 200)
  const loser = results[1 - winner]
  assert.equal(loser.body.code, 'decided')
  assert.ok(loser.body.ask.answer)
  assert.equal((await replies(id)).length, 1)
  assert.equal(await sealedValue(id), values[winner])
  assert.deepEqual(await holders(values[1 - winner]), [])
})
