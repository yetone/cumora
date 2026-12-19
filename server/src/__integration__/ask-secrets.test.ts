import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import { SECRET_TAKE_WINDOW_MS, SECRET_TTL_MS } from '../../../shared/askSecret.js'
import { AgentAttachmentCache, renderCachedAttachments } from '../agents/computer/attachment-cache.js'
import { signAgentToken } from '../agents/runtime/jwt.js'
import { askSecretAttachmentKey, openSecret, sealSecret, storeSentSecret, takeRefusal } from '../askSecrets.js'
import { pool } from '../db/pool.js'
import { redis } from '../redis.js'
import { ensureSchemaOnce, resetAllTables, seedUserMembership, teardownAll } from './_helpers.js'

const run = randomUUID().slice(0, 8)
const COMPANY = `c-secrets-${run}`
const ME = `u-secrets-${run}`
const AGENT = `a-secret-asker-${run}`
const PEER = `a-secret-peer-${run}`
const ROOM = `g-secrets-${run}`

let server: Server
let baseUrl = ''
const entries = new Set<string>()
const entry = (messageId: string) => {
  const key = `cumora:ask-secret:${messageId}`
  entries.add(key)
  return key
}

before(async () => {
  await ensureSchemaOnce()
  const express = (await import('express')).default
  const { runtimeRouter } = await import('../agents/runtime/server.js')
  const app = express()
  app.use('/runtime', runtimeRouter)
  await new Promise<void>((resolve) => {
    server = createServer(app).listen(0, '127.0.0.1', () => {
      const address = server.address()
      assert.ok(address && typeof address === 'object')
      baseUrl = `http://127.0.0.1:${address.port}`
      resolve()
    })
  })
})

beforeEach(async () => {
  await resetAllTables()
  await pool.query(
    `INSERT INTO companies (id, name, slug, owner_user_id) VALUES ($1, $1, $1, $2)`,
    [COMPANY, ME],
  )
  await seedUserMembership(ME, COMPANY)
  for (const agentId of [AGENT, PEER]) await addAgent(agentId)
  await pool.query(
    `INSERT INTO conversations (id, kind, title, members, tag, company_id)
     VALUES ($1, 'group', $1, $2::jsonb, 'group', $3)`,
    [ROOM, JSON.stringify([ME, AGENT, PEER]), COMPANY],
  )
})

after(async () => {
  if (entries.size) await redis.del(...entries)
  await teardownAll(server)
})

async function addAgent(agentId: string): Promise<void> {
  const computerId = `cmp-${agentId}`
  await pool.query(
    `INSERT INTO computers (id, company_id, name, kind, available_engines, status, daemon_version)
     VALUES ($1, $2, 'Laptop', 'local', '["claude"]'::jsonb, 'online', '0.18.11')`,
    [computerId, COMPANY],
  )
  await pool.query(
    `INSERT INTO participants (id, company_id, kind, name, role, initial, avatar_bg, status, system_prompt, computer_id, engine)
     VALUES ($1, $2, 'agent', $1, 'ops', 'A', '#abcdef', 'avail', 'test', $3, 'claude')`,
    [agentId, COMPANY, computerId],
  )
}

async function token(agentId: string): Promise<string> {
  const { rows: [p] } = await pool.query<{ computer_id: string | null; runtime_assignment_id: string }>(
    `SELECT computer_id, runtime_assignment_id FROM participants WHERE id = $1 AND company_id = $2`,
    [agentId, COMPANY],
  )
  return signAgentToken({ agentId, companyId: COMPANY, computerId: p.computer_id, assignmentId: p.runtime_assignment_id })
}

async function secretCard(): Promise<string> {
  const messageId = `m-secret-${randomUUID()}`
  const { rows: [{ seq }] } = await pool.query<{ seq: number }>(
    `INSERT INTO conversation_counters (conversation_id, next_sequence) VALUES ($1, 2)
     ON CONFLICT (conversation_id) DO UPDATE SET next_sequence = conversation_counters.next_sequence + 1
     RETURNING next_sequence - 1 AS seq`,
    [ROOM],
  )
  await pool.query(
    `INSERT INTO messages (id, conversation_id, author_id, kind, body, sequence, company_id)
     VALUES ($1, $2, $3, 'text', 'Please send the deploy key.', $4, $5)`,
    [messageId, ROOM, AGENT, seq, COMPANY],
  )
  await pool.query(
    `INSERT INTO message_asks (message_id, company_id, conversation_id, agent_id, kind, question)
     VALUES ($1, $2, $3, $4, 'secret', 'Deploy key')`,
    [messageId, COMPANY, ROOM, AGENT],
  )
  return messageId
}

async function inTransaction<T>(work: (client: import('pg').PoolClient) => Promise<T>, commit = true): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    const result = await work(client)
    await client.query(commit ? 'COMMIT' : 'ROLLBACK')
    return result
  } catch (e) {
    await client.query('ROLLBACK')
    throw e
  } finally {
    client.release()
  }
}

async function send(messageId: string, value: string, minutesAgo = 0): Promise<void> {
  entry(messageId)
  await inTransaction(async (client) => {
    await client.query(`SELECT 1 FROM message_asks WHERE message_id = $1 FOR UPDATE`, [messageId])
    await storeSentSecret(client, messageId, value)
    await client.query(
      `UPDATE message_asks
          SET answered_by = $2, answered_at = NOW() - $3 * interval '1 minute', rev = rev + 1
        WHERE message_id = $1`,
      [messageId, ME, minutesAgo],
    )
  })
}

async function sentCard(value: string, minutesAgo = 0): Promise<string> {
  const messageId = await secretCard()
  await send(messageId, value, minutesAgo)
  return messageId
}

async function take(messageId: string, agentId = AGENT, readFor: string | null = messageId) {
  const key = encodeURIComponent(askSecretAttachmentKey(messageId))
  const query = readFor === null ? '' : `&messageId=${encodeURIComponent(readFor)}`
  const res = await fetch(`${baseUrl}/runtime/attachment?key=${key}${query}`, {
    headers: { authorization: `Bearer ${await token(agentId)}` },
    redirect: 'manual',
  })
  const bytes = Buffer.from(await res.arrayBuffer())
  const json = res.headers.get('content-type')?.startsWith('application/json') ? JSON.parse(bytes.toString('utf8')) : null
  return { status: res.status, headers: res.headers, bytes, code: json?.code as string | undefined }
}

async function card(messageId: string) {
  const { rows: [row] } = await pool.query<{ taken_at: Date | null; rev: number }>(
    `SELECT taken_at, rev FROM message_asks WHERE message_id = $1`, [messageId],
  )
  return row
}

async function askEvents(messageId: string) {
  const { rows } = await pool.query<{ payload: { ask: { takenAt: string | null; rev: number } } }>(
    `SELECT payload FROM realtime_outbox WHERE channel = 'cumora:asks' AND payload->>'messageId' = $1`, [messageId],
  )
  return rows.map((r) => r.payload)
}

async function assertRefused(
  messageId: string, value: string, agentId: string, status: number, code?: string, readFor: string | null = messageId,
) {
  const got = await take(messageId, agentId, readFor)
  assert.equal(got.status, status)
  if (code) assert.equal(got.code, code)
  assert.ok(!got.bytes.includes(value))
  assert.equal((await card(messageId)).taken_at, null)
  assert.ok(await redis.pttl(entry(messageId)) > SECRET_TAKE_WINDOW_MS, 'the entry keeps its 24 h lifetime')
}

const refusal = async (messageId: string, agentId = AGENT) =>
  (await takeRefusal(pool, { companyId: COMPANY, agentId, messageId }))?.code ?? null

test('[integration] fix 2: the first take sets taken_at and sends ask.updated, and a retry inside the window gets the same bytes', async () => {
  const value = `sk-test-${randomUUID()}`
  const id = await sentCard(value)

  const first = await take(id)
  assert.equal(first.status, 200)
  assert.equal(first.bytes.toString('utf8'), value)
  assert.equal(first.headers.get('content-type'), 'application/octet-stream')
  assert.equal(first.headers.get('cache-control'), 'private, no-store')
  assert.equal(first.headers.get('etag'), null)
  assert.equal(first.headers.get('location'), null)
  const taken = await card(id)
  assert.ok(taken.taken_at)
  assert.equal(taken.rev, 2)
  const events = await askEvents(id)
  assert.equal(events.length, 1)
  assert.ok(events[0].ask.takenAt)
  assert.equal(events[0].ask.rev, 2)
  assert.ok(!JSON.stringify(events[0]).includes(value))
  const left = await redis.pttl(entry(id))
  assert.ok(left > 0 && left <= SECRET_TAKE_WINDOW_MS, `the entry lives ${left} ms after the first take, taken at ${taken.taken_at}`)

  const retry = await take(id)
  assert.equal(retry.status, 200)
  assert.equal(retry.bytes.toString('utf8'), value)
  assert.deepEqual(await card(id), taken)
  assert.equal((await askEvents(id)).length, 1)
  assert.ok(await redis.pttl(entry(id)) <= left)

  await redis.pexpire(entry(id), SECRET_TTL_MS)
  assert.equal((await take(id)).status, 200)
  assert.ok(await redis.pttl(entry(id)) <= left, 'a retry re-anchors an entry whose shortening was lost')
})

test('[integration] a read for another message, or for none, does not take the secret', async () => {
  const value = `sk-test-${randomUUID()}`
  const id = await sentCard(value)
  await assertRefused(id, value, AGENT, 404, 'not_found', `m-row-${randomUUID()}`)
  await assertRefused(id, value, AGENT, 404, 'not_found', null)
})

test('[integration] fix 2: a take after the window answers 410 while the entry is still in Redis', async () => {
  const id = await sentCard(`sk-test-${randomUUID()}`)
  assert.equal((await take(id)).status, 200)
  await pool.query(`UPDATE message_asks SET taken_at = NOW() - interval '11 minutes' WHERE message_id = $1`, [id])
  assert.equal(await redis.exists(entry(id)), 1)
  const late = await take(id)
  assert.equal(late.status, 410)
  assert.equal(late.code, 'expired')
})

test('[integration] a take after the 24 h expiry, or with no entry left, answers 410 and leaves the card untaken', async () => {
  const stale = await sentCard(`sk-test-${randomUUID()}`, 25 * 60)
  assert.equal(await redis.exists(entry(stale)), 1)
  assert.equal((await take(stale)).code, 'expired')
  assert.equal((await card(stale)).taken_at, null)

  const lost = await sentCard(`sk-test-${randomUUID()}`)
  await redis.del(entry(lost))
  const got = await take(lost)
  assert.equal(got.status, 410)
  assert.equal(got.code, 'expired')
  assert.equal((await card(lost)).taken_at, null)
})

test('[integration] fix 6: an entry that does not open answers 410, not 500', async () => {
  const value = `sk-test-${randomUUID()}`
  const id = await sentCard(value)
  await redis.set(entry(id), sealSecret(value, `m-another-${randomUUID()}`), 'PX', SECRET_TTL_MS)
  const got = await take(id)
  assert.equal(got.status, 410)
  assert.equal(got.code, 'expired')
  assert.equal((await card(id)).taken_at, null)
})

test('[integration] another agent of the room cannot take the secret', async () => {
  const value = `sk-test-${randomUUID()}`
  const id = await sentCard(value)
  await assertRefused(id, value, PEER, 403, 'not_asker')
})

test('[integration] the asking agent cannot take it once it left the room or departed', async () => {
  const value = `sk-test-${randomUUID()}`
  const id = await sentCard(value)
  await pool.query(`DELETE FROM conversation_members WHERE conversation_id = $1 AND participant_id = $2`, [ROOM, AGENT])
  await assertRefused(id, value, AGENT, 404)
  assert.equal(await refusal(id), 'not_member')
  const departingToken = await token(AGENT)
  await pool.query(`UPDATE participants SET departed_at = NOW() WHERE id = $1`, [AGENT])
  const got = await fetch(`${baseUrl}/runtime/attachment?key=${encodeURIComponent(askSecretAttachmentKey(id))}`, {
    headers: { authorization: `Bearer ${departingToken}` },
  })
  assert.equal(got.status, 403)
  assert.equal((await card(id)).taken_at, null)
  assert.equal(await refusal(id), 'departed')
})

test('[integration] fix 3: Postgres decides: an entry for a card nobody sent is refused', async () => {
  const value = `sk-test-${randomUUID()}`
  const id = await secretCard()
  entry(id)
  await inTransaction((client) => storeSentSecret(client, id, value))
  await assertRefused(id, value, AGENT, 409, 'not_sent')
})

test('[integration] fix 3: a rolled-back send leaves no entry, and its undo spares a newer send', async () => {
  const lone = await secretCard()
  const undoLone = await inTransaction((client) => storeSentSecret(client, lone, 'sk-test-rolled-back'), false)
  await undoLone()
  assert.equal(await redis.exists(entry(lone)), 0)

  const value = `sk-test-${randomUUID()}`
  const raced = await secretCard()
  const undoFirst = await inTransaction((client) => storeSentSecret(client, raced, 'sk-test-first'), false)
  await send(raced, value)
  await undoFirst()
  assert.equal(openSecret((await redis.get(entry(raced)))!, raced)?.toString('utf8'), value)

  await assert.rejects(inTransaction((client) => storeSentSecret(client, raced, 'sk-test-again')), /not an open secret request/)
  assert.equal(openSecret((await redis.get(entry(raced)))!, raced)?.toString('utf8'), value)
})

test('[integration] fix 5: a cloud computer, an old daemon and an unsandboxed computer cannot take; 0.18.10 sandboxed can', async () => {
  const value = `sk-test-${randomUUID()}`
  const id = await sentCard(value)
  const computerId = `cmp-${AGENT}`

  await pool.query(`UPDATE participants SET computer_id = NULL WHERE id = $1`, [AGENT])
  await assertRefused(id, value, AGENT, 403, 'cloud_computer')
  await pool.query(
    `INSERT INTO computers (id, company_id, name, kind, available_engines, status)
     VALUES ($1, $2, 'Cumora Cloud', 'cloud', '["managed"]'::jsonb, 'online')`,
    [`cmp-cloud-${run}`, COMPANY],
  )
  await pool.query(`UPDATE participants SET computer_id = $2 WHERE id = $1`, [AGENT, `cmp-cloud-${run}`])
  await assertRefused(id, value, AGENT, 403, 'cloud_computer')
  await pool.query(`UPDATE participants SET computer_id = $2 WHERE id = $1`, [AGENT, computerId])

  for (const version of ['0.18.9', null, 'dev']) {
    await pool.query(`UPDATE computers SET daemon_version = $2 WHERE id = $1`, [computerId, version])
    await assertRefused(id, value, AGENT, 403, 'old_daemon')
  }

  await pool.query(`UPDATE computers SET daemon_version = '0.18.10', unsandboxed_active = true WHERE id = $1`, [computerId])
  await assertRefused(id, value, AGENT, 403, 'unsandboxed')

  await pool.query(`UPDATE computers SET unsandboxed_active = false WHERE id = $1`, [computerId])
  const got = await take(id)
  assert.equal(got.status, 200)
  assert.equal(got.bytes.toString('utf8'), value)
})

test('[integration] the real attachment cache writes a 0600 file whose path is the only text it renders', async () => {
  const value = `sk-test-${randomUUID()}`
  const id = await sentCard(value)
  const home = await mkdtemp(join(tmpdir(), 'ask-secret-cache-'))
  try {
    const cache = new AgentAttachmentCache(home, baseUrl, () => token(AGENT))
    const result = await cache.materialize(id, [
      { kind: 'file', name: 'secret', mime: 'application/octet-stream', key: askSecretAttachmentKey(id) },
    ])
    assert.deepEqual(result.failures, [])
    assert.equal(result.files.length, 1)
    const [file] = result.files
    assert.equal(file.text, undefined)
    assert.equal(await readFile(file.path, 'utf8'), value)
    assert.equal((await stat(file.path)).mode & 0o777, 0o600)
    assert.equal((await stat(dirname(file.path))).mode & 0o777, 0o700)
    assert.equal(renderCachedAttachments(result, 'unknown'), `Attachment "secret": ${file.path}`)
    assert.ok((await card(id)).taken_at)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
