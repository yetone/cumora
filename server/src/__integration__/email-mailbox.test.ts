/**
 * Integration test: what the app's mailbox reads besides the messages.
 *
 *   - GET /api/email/address names the address a person's mail leaves from,
 *     which is also where outside mail reaches them. The composer shows it
 *     as From, so it must be the address /email/send uses, not the
 *     person's sign-in email.
 *   - GET /api/conversations carries an email thread's latest mail, so a
 *     mailbox row can say who it came from or went to, even when an agent's
 *     notice follows it.
 */
import { test, before, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import {
  buildApiTestApp, ensureSchemaOnce, resetAllTables, seedCompanyWithAgent,
  seedUserMembership, teardownAll,
} from './_helpers.js'
import { pool } from '../db/pool.js'
import { env } from '../env.js'
import { findOrCreateEmailConversation, persistEmailMessage } from '../email.js'

const ME_USER_ID = 'u-test-mailbox'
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

async function getJson<T>(path: string, companyId: string): Promise<T> {
  const res = await fetch(`${baseUrl}/api${path}`, { headers: { 'x-company-id': companyId } })
  assert.equal(res.status, 200, `${path} answered ${res.status}`)
  return res.json() as Promise<T>
}

test('[integration] GET /email/address is the address mail is sent from, minted once', async () => {
  const { companyId } = await seedCompanyWithAgent()
  await seedUserMembership(ME_USER_ID, companyId, { email: 'person@example.com' })
  const want = `${ME_USER_ID}.${companyId}@${env.EMAIL_DOMAIN}`

  const first = await getJson<{ address: string | null }>('/email/address', companyId)
  assert.equal(first.address, want)
  const { rows } = await pool.query<{ email: string | null }>(
    `SELECT email FROM participants WHERE id = $1 AND company_id = $2`, [ME_USER_ID, companyId],
  )
  assert.equal(rows[0]?.email, want, 'the address is stored, so inbound mail resolves to it')
  const again = await getJson<{ address: string | null }>('/email/address', companyId)
  assert.equal(again.address, want)
})

test('[integration] GET /email/address is null when the server has no mail domain', async () => {
  const { companyId } = await seedCompanyWithAgent()
  await seedUserMembership(ME_USER_ID, companyId)
  const previousDomain = env.EMAIL_DOMAIN
  env.EMAIL_DOMAIN = ''
  try {
    const res = await getJson<{ address: string | null }>('/email/address', companyId)
    assert.equal(res.address, null)
  } finally {
    env.EMAIL_DOMAIN = previousDomain
  }
})

test('[integration] GET /conversations names an email thread\'s latest mail, past a notice after it', async () => {
  const { companyId, agentId } = await seedCompanyWithAgent()
  await seedUserMembership(ME_USER_ID, companyId)
  const conv = await findOrCreateEmailConversation({
    companyId, inReplyTo: null, references: [], subject: 'quarterly numbers', memberIds: [ME_USER_ID, agentId],
  })
  const from = `Me <${ME_USER_ID}.${companyId}@cumora.local>`
  await persistEmailMessage({
    conversationId: conv.conversationId, companyId, authorId: ME_USER_ID,
    direction: 'out', transportStatus: 'sent',
    smtpMessageId: `mailbox-out-${Date.now()}@cumora.local`,
    inReplyTo: null, references: [], subject: 'quarterly numbers',
    fromAddr: from,
    toAddrs: ['Pat <pat@example.org>', 'sam@example.org'],
    body: 'the draft is attached',
  })
  // A failed agent turn posts a notice into the room it was answering.
  await pool.query(
    `INSERT INTO messages (id, conversation_id, author_id, kind, body, sequence, company_id)
     VALUES ('m-mailbox-notice', $1, $2, 'system', $3, 1000, $4)`,
    [conv.conversationId, agentId, JSON.stringify({ kind: 'notice', noticeKind: 'agent_turn_failed', text: 'failed' }), companyId],
  )

  type Row = { id: string; lastMessage: { kind: string } | null; lastEmail: unknown }
  const list = await getJson<Row[]>('/conversations', companyId)
  const row = list.find((c) => c.id === conv.conversationId)
  assert.ok(row, 'the email thread is listed')
  assert.equal(row.lastMessage?.kind, 'system')
  assert.deepEqual(row.lastEmail, {
    authorId: ME_USER_ID, direction: 'out', from, to: ['Pat <pat@example.org>', 'sam@example.org'],
  })
})
