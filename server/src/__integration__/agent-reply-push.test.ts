/**
 * A phone must hear an agent's reply.
 *
 * Push dispatch lived in exactly one place — the fire-and-forget block in
 * `POST /conversations/:id/messages` — and that route is gated by
 * `requireCompany(req)`, a human session. Agents never traverse it: `cumora
 * reply` runs server-side through `runCli`, and `cmdReply` committed the row
 * and enqueued the realtime broadcast, nothing more.
 *
 * So the exact case push exists for was the case it missed. A human asks an
 * agent a question on their phone and locks the screen; the socket drops, their
 * status goes 'resting'. The agent answers two minutes later and the phone
 * stays silent. In an agent-first workspace that is most inbound messages.
 *
 * The in-app surface never made this distinction: NotificationToasts fires on
 * any `message.new` that is not yours and not a system row, and resolves the
 * author out of the participants roster, which holds agents too. Desktop
 * notified, phone did not.
 *
 * Author name is the other half. Agents have no `users` row, so the old
 * users-only lookup would push with a raw agent id as the notification title.
 *
 * Run: INTEGRATION_DATABASE_URL=… npm run test:integration
 */
import { test, before, beforeEach, afterEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { pool } from '../db/pool.js'
import { ensureSchemaOnce, resetAllTables, seedCompanyWithAgent, teardownAll } from './_helpers.js'
import { runCli } from '../agents/cli.js'
import { startPrivateChat } from '../agents/private_chat.js'
import { startPulledGroup } from '../agents/scanner_helper.js'
import { __setNotifyHookForTesting } from '../push.js'

interface Captured {
  authorId: string
  authorName: string
  conversationId: string
  conversationTitle: string | null
  body: string
  recipientUserIds: string[]
}

let sent: Captured[] = []

before(async () => { await ensureSchemaOnce() })
beforeEach(async () => {
  await resetAllTables()
  sent = []
  __setNotifyHookForTesting((a) => { sent.push(a as unknown as Captured) })
})
afterEach(() => { __setNotifyHookForTesting(null) })
after(async () => { await teardownAll() })

/** A human who is offline — exactly the person push is for. */
async function seedOfflineHuman(companyId: string, userId: string): Promise<void> {
  await pool.query(
    `INSERT INTO users (id, email, display_name) VALUES ($1, $2, $3)`,
    [userId, `${userId}@test.local`, `Human ${userId}`],
  )
  await pool.query(
    `INSERT INTO company_members (company_id, user_id, role) VALUES ($1, $2, 'owner')`,
    [companyId, userId],
  )
  await pool.query(
    `INSERT INTO participants (id, company_id, kind, name, role, initial, avatar_bg, status)
     VALUES ($1, $2, 'human', $3, 'owner', 'H', '#123456', 'resting')`,
    [userId, companyId, `Human ${userId}`],
  )
}

async function seedRoom(companyId: string, convoId: string, memberIds: string[], kind = 'group'): Promise<void> {
  await pool.query(
    `INSERT INTO conversations (id, company_id, kind, title, members)
     VALUES ($1, $2, $4, 'Launch room', $3::jsonb)`,
    [convoId, companyId, JSON.stringify(memberIds), kind],
  )
  for (const [i, id] of memberIds.entries()) {
    await pool.query(
      `INSERT INTO conversation_members (conversation_id, company_id, participant_id, ordinal)
       VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
      [convoId, companyId, id, i],
    )
  }
}

test('[integration] an agent reply reaches the push path', async () => {
  const { companyId, agentId } = await seedCompanyWithAgent()
  const humanId = 'u-offline'
  await seedOfflineHuman(companyId, humanId)
  await seedRoom(companyId, 'c-launch', [agentId, humanId])

  const res = await runCli(['--as', agentId, 'reply', 'c-launch', 'Q3 numbers are up 12%'])
  assert.equal(res.ok, true, res.text)

  // The dispatch is fire-and-forget; give the microtask queue a turn.
  await new Promise((r) => setTimeout(r, 150))

  assert.equal(sent.length, 1, 'the agent reply produced no push')
  assert.deepEqual(sent[0].recipientUserIds, [humanId])
  assert.match(sent[0].body, /Q3 numbers are up 12%/)
})

test('[integration] the notification is titled with the agent name, not its id', async () => {
  // Agents have no `users` row; a users-only lookup would show `a-1f2e3d4c`.
  const { companyId, agentId } = await seedCompanyWithAgent()
  const humanId = 'u-offline-2'
  await seedOfflineHuman(companyId, humanId)
  await seedRoom(companyId, 'c-launch', [agentId, humanId])

  await runCli(['--as', agentId, 'reply', 'c-launch', 'done'])
  await new Promise((r) => setTimeout(r, 150))

  assert.equal(sent.length, 1)
  assert.equal(sent[0].authorName, `Agent ${agentId}`)
  assert.notEqual(sent[0].authorName, agentId)
})

test('[integration] the notification names the people a message mentions', async () => {
  const { companyId, agentId } = await seedCompanyWithAgent()
  const humanId = 'u-27c9522d-3b7'
  await seedOfflineHuman(companyId, humanId)
  await seedRoom(companyId, 'c-launch', [agentId, humanId])

  await runCli(['--as', agentId, 'reply', 'c-launch', `@${humanId} done, see ops@${humanId} and @nobody`])
  await new Promise((r) => setTimeout(r, 150))

  assert.equal(sent.length, 1)
  assert.equal(sent[0].body, `@Human ${humanId} done, see ops@${humanId} and @nobody`)
  assert.equal(sent[0].conversationTitle, 'Launch room')
})

test('[integration] a 1:1 notification is titled with the author alone', async () => {
  const { companyId, agentId } = await seedCompanyWithAgent()
  const humanId = 'u-dm'
  await seedOfflineHuman(companyId, humanId)
  await seedRoom(companyId, 'd-1', [agentId, humanId], 'direct')

  await runCli(['--as', agentId, 'reply', 'd-1', 'done'])
  await new Promise((r) => setTimeout(r, 150))

  assert.equal(sent.length, 1)
  assert.equal(sent[0].conversationTitle, null)
})

test('[integration] a human already looking at the app is still skipped', async () => {
  // The recipient filters are unchanged — this must not become a broadcast.
  const { companyId, agentId } = await seedCompanyWithAgent()
  const humanId = 'u-online'
  await seedOfflineHuman(companyId, humanId)
  await pool.query(`UPDATE participants SET status = 'avail' WHERE id = $1`, [humanId])
  await seedRoom(companyId, 'c-launch', [agentId, humanId])

  await runCli(['--as', agentId, 'reply', 'c-launch', 'hello'])
  await new Promise((r) => setTimeout(r, 150))

  const withRecipients = sent.filter((s) => s.recipientUserIds.length > 0)
  assert.equal(withRecipients.length, 0, 'pushed to someone who is on the app')
})

test('[integration] a muted conversation is still muted', async () => {
  const { companyId, agentId } = await seedCompanyWithAgent()
  const humanId = 'u-muted'
  await seedOfflineHuman(companyId, humanId)
  await seedRoom(companyId, 'c-launch', [agentId, humanId])
  await pool.query(
    `INSERT INTO conversation_mutes (user_id, conversation_id, muted_until) VALUES ($1, 'c-launch', NULL)`,
    [humanId],
  )

  await runCli(['--as', agentId, 'reply', 'c-launch', 'hello'])
  await new Promise((r) => setTimeout(r, 150))

  const withRecipients = sent.filter((s) => s.recipientUserIds.length > 0)
  assert.equal(withRecipients.length, 0, 'pushed into a muted conversation')
})

// ─── an agent can also START the conversation ───────────────────────────────
//
// A reply lands in a thread the human already knows about. The `dm_with` and
// `pull_group` tools open a brand-new one, so their opening line is the message
// a human has the least other way to discover — and both wrote the row and
// enqueued the broadcast without ever dispatching a push. In-app they toast
// like anything else (NotificationToasts skips only system rows); the phone was
// the one surface that stayed quiet, which is the same asymmetry the reply
// fix above was about.

test('[integration] an agent opening a DM reaches the phone', async () => {
  const { companyId, agentId } = await seedCompanyWithAgent()
  const humanId = 'u-dm-target'
  await seedOfflineHuman(companyId, humanId)

  const { messageId } = await startPrivateChat({
    instigatorId: agentId,
    partnerId: humanId,
    topic: 'the migration window',
    opening: 'I need ten minutes on the migration window before Friday.',
  })
  await new Promise((r) => setTimeout(r, 150))

  assert.equal(sent.length, 1, 'an agent-opened DM produced no push')
  assert.deepEqual(sent[0].recipientUserIds, [humanId])
  assert.match(sent[0].body, /migration window/)
  assert.equal(sent[0].authorName, `Agent ${agentId}`, 'pushed with a raw agent id as the title')
  assert.ok(messageId)
})

test('[integration] an agent pulling a group reaches the phone', async () => {
  // A pull exists to interrupt someone — there is a six-hour cooldown on it for
  // that reason — so it reaching every surface except the phone was backwards.
  const { companyId, agentId } = await seedCompanyWithAgent()
  const humanId = 'u-pulled'
  await seedOfflineHuman(companyId, humanId)

  await startPulledGroup({
    instigatorId: agentId,
    title: 'Friday migration',
    members: [humanId],
    reason: 'two teams are about to touch the same table',
    opening: 'Pulling you in: two teams are about to touch the same table.',
  })
  await new Promise((r) => setTimeout(r, 150))

  assert.equal(sent.length, 1, 'an agent-pulled group produced no push')
  assert.deepEqual(sent[0].recipientUserIds, [humanId])
  assert.match(sent[0].body, /same table/)
})

test('[integration] an agent-only conversation still pushes to nobody', async () => {
  // The guard rail: this must not become "push on every agent write". Recipients
  // are computed by joining `users`, and agents have no row there.
  const { companyId, agentId } = await seedCompanyWithAgent()
  const { agentId: peerId } = await seedCompanyWithAgent({ companyId })

  await startPrivateChat({
    instigatorId: agentId, partnerId: peerId, topic: 'handoff', opening: 'taking the deploy',
  })
  await startPulledGroup({
    instigatorId: agentId, members: [peerId], title: 'deploy', reason: 'handoff', opening: 'ditto',
  })
  await new Promise((r) => setTimeout(r, 150))

  const withRecipients = sent.filter((s) => s.recipientUserIds.length > 0)
  assert.deepEqual(withRecipients, [], 'pushed for a conversation with no humans in it')
})

// ─── a poll is a message too ────────────────────────────────────────────────
//
// `createPoll` commits a kind='poll' row and enqueues the same message.new
// broadcast every other sender enqueues, and then stopped: it was the one
// human-visible message kind that never reached dispatchMessagePush.
//
// Not a missing feature, an asymmetry. NotificationToasts skips only
// `kind === 'system'`, so a poll already toasts on desktop and in the Electron
// notification window, and Message.tsx renders the poll bubble on both shells —
// so a phone-only member could see and vote on a poll nobody told them about.
// polls.ts says what the shadow body is for in its own comment: "notifications,
// search index, plain-text logs".

test('[integration] a poll reaches the phone', async () => {
  const { companyId, agentId } = await seedCompanyWithAgent()
  const humanId = 'u-poll-target'
  await seedOfflineHuman(companyId, humanId)
  await seedRoom(companyId, 'c-poll', [agentId, humanId])

  const { createPoll } = await import('../polls.js')
  const { messageId } = await createPoll({
    conversationId: 'c-poll',
    companyId,
    authorId: agentId,
    question: 'Ship Friday?',
    mode: 'single',
    options: ['yes', 'no'],
  })
  assert.ok(messageId)
  await new Promise((r) => setTimeout(r, 150))

  assert.equal(sent.length, 1, 'a poll produced no push — the phone is never told')
  assert.deepEqual(sent[0].recipientUserIds, [humanId])
  assert.match(sent[0].body, /Ship Friday\?/, 'the notification body does not name the question')
})

test('[integration] a poll obeys the same recipient filters', async () => {
  // The guard rail: adding a dispatch must not add a delivery path that ignores
  // mute or the "currently looking at the app" rule.
  const { companyId, agentId } = await seedCompanyWithAgent()
  const muted = 'u-poll-muted'
  await seedOfflineHuman(companyId, muted)
  await seedRoom(companyId, 'c-poll-muted', [agentId, muted])
  await pool.query(
    `INSERT INTO conversation_mutes (user_id, conversation_id, muted_until) VALUES ($1, 'c-poll-muted', NULL)`,
    [muted],
  )

  const { createPoll } = await import('../polls.js')
  await createPoll({
    conversationId: 'c-poll-muted',
    companyId,
    authorId: agentId,
    question: 'Ship Friday?',
    mode: 'single',
    options: ['yes', 'no'],
  })
  await new Promise((r) => setTimeout(r, 150))

  const withRecipients = sent.filter((s) => s.recipientUserIds.length > 0)
  assert.deepEqual(withRecipients, [], 'pushed a poll into a muted conversation')
})
