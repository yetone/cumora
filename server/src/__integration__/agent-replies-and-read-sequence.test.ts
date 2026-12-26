/**
 * Integration regression tests for:
 *   1. Concurrent same-room `cumora reply` serialization without deadlocking
 *      (`FOR UPDATE OF c` instead of `FOR SHARE OF c` -> `UPDATE conversations`
 *      lock upgrade `40P01`).
 *   2. Commit-time `clock_timestamp()` stamping on `messages.created_at` and
 *      `conversations.updated_at` so transactions waiting on locks never date
 *      their committed rows before peer messages that committed while waiting.
 *   3. Bounded `conversation_reads` advances on `cumora reply` + `runAgentTurn`
 *      `recordSeen()` so messages arriving mid-turn (and never shown to the
 *      agent) remain unread in `loadInbox`.
 *   4. Nullable `conversation_reads.last_read_sequence` human unread tracking
 *      (`markHumanConversationRead` + `GET /conversations` `UNION ALL` over
 *      committed sequence vs legacy `NULL` timestamp receipts).
 */
import { test, before, beforeEach, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { ResponseInputItem, ResponseStreamEvent } from 'openai/resources/responses/responses'
import { pool } from '../db/pool.js'
import { redis } from '../redis.js'
import {
  buildApiTestApp, ensureSchemaOnce, resetAllTables, seedUserMembership, teardownAll,
} from './_helpers.js'
import { runCli } from '../agents/cli.js'
import { getSeen, recordSeen } from '../agents/seen-boundary.js'
import { inprocClient } from '../agents/runtime/inproc-client.js'
import { runAgentTurn } from '../agents/turn.js'
import { __setLlmClientOverrideForTesting } from '../llm.js'
import { __setPodToolOverrideForTesting } from '../agents/runtime/pod-tools.js'
import type { ToolResult } from '../agents/tools-shared.js'
import { insertTextMessage, lockAuthorAndRoom } from '../messages.js'

const READER_USER_ID = 'u-reader'
const WRITER_USER_ID = 'u-writer'

let server: Server
let baseUrl = ''
let activeUserId = READER_USER_ID

before(async () => {
  await ensureSchemaOnce()
  const expressMod = await import('express')
  const app = expressMod.default()
  app.use((req, _res, next) => {
    ;(req as unknown as { authUserId: string }).authUserId = activeUserId
    next()
  })
  const { api } = await import('../api/router.js')
  app.use('/api', api)
  void buildApiTestApp
  await new Promise<void>((resolve) => {
    server = createServer(app).listen(0, () => {
      const addr = server.address()
      if (addr && typeof addr === 'object') baseUrl = `http://127.0.0.1:${addr.port}`
      resolve()
    })
  })
})

beforeEach(async () => {
  activeUserId = READER_USER_ID
  await resetAllTables()
  await redis.flushdb()
  __setLlmClientOverrideForTesting(null)
  __setPodToolOverrideForTesting(null)
})

after(async () => {
  __setLlmClientOverrideForTesting(null)
  __setPodToolOverrideForTesting(null)
  await teardownAll(server)
})

async function seedWorkspaceRoom(opts: {
  kind: 'direct' | 'group'
  agentCount?: number
  includeSecondHuman?: boolean
}): Promise<{
  companyId: string
  conversationId: string
  humanId: string
  secondHumanId: string | null
  agentIds: string[]
}> {
  const companyId = `c-${randomUUID().slice(0, 8)}`
  const conversationId = `${opts.kind}-${randomUUID().slice(0, 8)}`
  const agentCount = opts.agentCount ?? 2
  const agentIds = Array.from({ length: agentCount }, (_, idx) => `agent-${idx + 1}-${randomUUID().slice(0, 6)}`)

  await pool.query(
    `INSERT INTO companies (id, name, slug, owner_user_id)
     VALUES ($1, $2, $3, $4)`,
    [companyId, `Test ${companyId}`, companyId, READER_USER_ID],
  )
  await seedUserMembership(READER_USER_ID, companyId, {
    email: `${READER_USER_ID}@test.local`,
    displayName: 'Reader',
  })
  let secondHumanId: string | null = null
  if (opts.includeSecondHuman) {
    secondHumanId = WRITER_USER_ID
    await seedUserMembership(WRITER_USER_ID, companyId, {
      email: `${WRITER_USER_ID}@test.local`,
      displayName: 'Writer',
    })
  }
  for (const agentId of agentIds) {
    await pool.query(
      `INSERT INTO participants (id, company_id, kind, name, role, initial, avatar_bg, status)
       VALUES ($1, $2, 'agent', $3, 'engineer', $4, '#446688', 'avail')`,
      [agentId, companyId, `Agent ${agentId}`, 'A'],
    )
  }

  const members = [
    READER_USER_ID,
    ...(secondHumanId ? [secondHumanId] : []),
    ...agentIds,
  ]
  await pool.query(
    `INSERT INTO conversations (id, kind, title, members, tag, company_id)
     VALUES ($1, $2, $3, $4::jsonb, 'human', $5)`,
    [conversationId, opts.kind, `Room ${conversationId}`, JSON.stringify(members), companyId],
  )
  return { companyId, conversationId, humanId: READER_USER_ID, secondHumanId, agentIds }
}

async function waitForLockWaiter(pidToExclude?: number): Promise<void> {
  const deadline = Date.now() + 3_000
  while (Date.now() < deadline) {
    const { rowCount } = await pool.query(
      `SELECT 1 FROM pg_stat_activity
        WHERE datname = current_database()
          AND wait_event_type = 'Lock'
          AND ($1::int IS NULL OR pid <> $1)`,
      [pidToExclude ?? null],
    )
    if (rowCount && rowCount > 0) return
    await new Promise((r) => setTimeout(r, 15))
  }
  throw new Error('timed out waiting for transaction to block on PostgreSQL row lock')
}

test('[integration] concurrent same-room agent replies serialize cleanly without 40P01 deadlock', async () => {
  // Seed a 4-agent group room and fire concurrent reply bursts. Under the
  // former `FOR SHARE OF c` + `conversation_counters` + `UPDATE conversations`
  // lock upgrade, two agents entering the transaction together both acquired
  // `FOR SHARE OF c`, one took `conversation_counters` and blocked upgrading
  // `c` while the other waited on `conversation_counters`, failing with 40P01.
  const { conversationId, agentIds } = await seedWorkspaceRoom({
    kind: 'group',
    agentCount: 4,
  })

  for (let round = 0; round < 5; round++) {
    // Clear seen cursors between rounds so every agent enters the DB write
    // critical section concurrently instead of stopping in pre-INSERT preflight.
    // Rounds > 0 pass `--continue` so whichever agent won the tail sequence of
    // the previous round isn't short-circuited by the anti-monologue check
    // before hitting the `conversations` + `conversation_counters` lock path.
    await redis.flushdb()
    const results = await Promise.all(
      agentIds.map((agentId, idx) =>
        runCli([
          '--as', agentId,
          'reply', conversationId, `round-${round}-agent-${idx}`,
          ...(round > 0 ? ['--continue'] : []),
        ]),
      ),
    )
    for (const [idx, res] of results.entries()) {
      assert.equal(res.ok, true, `round ${round} agent ${idx} failed: ${res.text}`)
    }
  }

  const { rows } = await pool.query<{ sequence: number; created_at: Date; body: string }>(
    `SELECT sequence, created_at, body
       FROM messages
      WHERE conversation_id = $1
      ORDER BY sequence ASC`,
    [conversationId],
  )
  assert.equal(rows.length, 20)
  for (let i = 0; i < rows.length; i++) {
    assert.equal(rows[i].sequence, i + 1, 'sequences must be contiguous 1..20')
    if (i > 0) {
      assert.ok(
        rows[i].created_at.getTime() >= rows[i - 1].created_at.getTime(),
        `created_at at seq=${rows[i].sequence} (${rows[i].created_at.toISOString()}) ` +
        `must not precede seq=${rows[i - 1].sequence} (${rows[i - 1].created_at.toISOString()})`,
      )
    }
  }
})

test('[integration] a reply transaction whose BEGIN precedes a peer commit still gets created_at > peer.created_at via clock_timestamp()', async () => {
  const { companyId, conversationId, agentIds } = await seedWorkspaceRoom({
    kind: 'group',
    agentCount: 3,
  })
  const [delayedAgent, peerAgent, watcherAgent] = agentIds

  // Hold FOR UPDATE on delayedAgent's participants row so delayedAgent's
  // cmdReply executes BEGIN (freezing transaction NOW() at T0) and blocks on
  // `participants FOR SHARE` BEFORE acquiring the conversation lock.
  const blocker = await pool.connect()
  let delayedReplyPromise: Promise<Awaited<ReturnType<typeof runCli>>> | null = null
  try {
    await blocker.query('BEGIN')
    const { rows: [{ pid: blockerPid }] } = await blocker.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')
    await blocker.query(
      `SELECT id FROM participants WHERE id = $1 AND company_id = $2 FOR UPDATE`,
      [delayedAgent, companyId],
    )

    delayedReplyPromise = runCli(['--as', delayedAgent, 'reply', conversationId, 'delayed reply after BEGIN'])
    await waitForLockWaiter(blockerPid)

    // Ensure measurable wall-clock separation after delayedAgent's BEGIN (T0).
    await new Promise((r) => setTimeout(r, 30))

    // Peer posts and commits seq=1 at T1 > T0 while delayedAgent waits.
    const peerRes = await runCli(['--as', peerAgent, 'reply', conversationId, 'peer reply committed first'])
    assert.equal(peerRes.ok, true, `peer reply failed: ${peerRes.text}`)

    const { rows: [peerMsg] } = await pool.query<{ id: string; sequence: number; created_at: Date }>(
      `SELECT id, sequence, created_at FROM messages WHERE conversation_id = $1`,
      [conversationId],
    )
    assert.equal(peerMsg.sequence, 1)

    // Watcher reads up to peerMsg (seq=1) before delayedAgent unblocks.
    await inprocClient.markConversationRead({
      agentId: watcherAgent,
      companyId,
      conversationId,
      upToMessageId: peerMsg.id,
    })
    assert.equal((await inprocClient.loadInbox(watcherAgent)).length, 0)

    await new Promise((r) => setTimeout(r, 30))
    await blocker.query('ROLLBACK')

    const delayedRes = await delayedReplyPromise
    assert.equal(delayedRes.ok, true, `delayed reply failed: ${delayedRes.text}`)

    const { rows: msgs } = await pool.query<{ id: string; sequence: number; author_id: string; created_at: Date }>(
      `SELECT id, sequence, author_id, created_at
         FROM messages
        WHERE conversation_id = $1
        ORDER BY sequence ASC`,
      [conversationId],
    )
    assert.equal(msgs.length, 2)
    assert.equal(msgs[0].author_id, peerAgent)
    assert.equal(msgs[0].sequence, 1)
    assert.equal(msgs[1].author_id, delayedAgent)
    assert.equal(msgs[1].sequence, 2)
    assert.ok(
      msgs[1].created_at.getTime() > msgs[0].created_at.getTime(),
      `delayed commit seq=2 created_at (${msgs[1].created_at.toISOString()}) must exceed ` +
      `earlier peer commit seq=1 created_at (${msgs[0].created_at.toISOString()})`,
    )

    // Because created_at reflects commit-phase clock_timestamp() > T1, watcher's
    // ROW(created_at, id) inbox cursor still surfaces seq=2 instead of dropping it.
    const watcherInbox = await inprocClient.loadInbox(watcherAgent)
    assert.deepEqual(watcherInbox.map((m) => m.sequence), [2])
  } finally {
    await blocker.query('ROLLBACK').catch(() => {})
    blocker.release()
    if (delayedReplyPromise) await delayedReplyPromise.catch(() => {})
  }
})

test('[integration] human POST /conversations/:id/read tracks committed last_read_sequence without hiding late-committing messages, and preserves NULL legacy receipts', async () => {
  const { companyId, conversationId, secondHumanId } = await seedWorkspaceRoom({
    kind: 'group',
    agentCount: 0,
    includeSecondHuman: true,
  })
  assert.ok(secondHumanId)

  const listRoom = async () => {
    activeUserId = READER_USER_ID
    const res = await fetch(`${baseUrl}/api/conversations`, {
      headers: { 'x-company-id': companyId },
    })
    assert.equal(res.status, 200)
    const rooms = await res.json() as Array<{ id: string; unreadCount: number; unreadMentions: number }>
    const found = rooms.find((r) => r.id === conversationId)
    assert.ok(found, `room ${conversationId} must be returned`)
    return found
  }

  const markRead = async () => {
    activeUserId = READER_USER_ID
    const res = await fetch(`${baseUrl}/api/conversations/${conversationId}/read`, {
      method: 'POST',
      headers: { 'x-company-id': companyId },
    })
    assert.equal(res.status, 200)
    const { rows: [row] } = await pool.query<{ last_read_sequence: number | null; last_read_at: Date }>(
      `SELECT last_read_sequence, last_read_at
         FROM conversation_reads
        WHERE user_id = $1 AND conversation_id = $2`,
      [READER_USER_ID, conversationId],
    )
    return row
  }

  const postAsWriter = async (body: string) => {
    activeUserId = secondHumanId!
    const res = await fetch(`${baseUrl}/api/conversations/${conversationId}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-company-id': companyId },
      body: JSON.stringify({ body }),
    })
    assert.equal(res.status, 202)
    return await res.json() as { id: string; sequence: number }
  }

  // Empty room read records last_read_sequence = 0 while advancing last_read_at.
  const emptyReceipt = await markRead()
  assert.equal(emptyReceipt.last_read_sequence, 0)
  assert.equal((await listRoom()).unreadCount, 0)

  // Reset to a legacy NULL-sequence receipt and prove the timestamp fallback arm
  // still counts unread messages + mentions before the first sequence-aware read.
  await pool.query(`DELETE FROM conversation_reads WHERE user_id = $1 AND conversation_id = $2`, [READER_USER_ID, conversationId])
  await postAsWriter('first message before legacy read')
  await new Promise((r) => setTimeout(r, 15))
  await pool.query(
    `INSERT INTO conversation_reads (user_id, conversation_id, last_read_at)
     VALUES ($1, $2, clock_timestamp())`,
    [READER_USER_ID, conversationId],
  )
  const { rows: [legacyRow] } = await pool.query<{ last_read_sequence: number | null }>(
    `SELECT last_read_sequence FROM conversation_reads WHERE user_id = $1 AND conversation_id = $2`,
    [READER_USER_ID, conversationId],
  )
  assert.equal(legacyRow.last_read_sequence, null)
  assert.equal((await listRoom()).unreadCount, 0, 'legacy NULL receipt uses last_read_at fallback')

  await new Promise((r) => setTimeout(r, 15))
  await postAsWriter(`second message pinging @${READER_USER_ID}`)
  const afterSecond = await listRoom()
  assert.equal(afterSecond.unreadCount, 1)
  assert.equal(afterSecond.unreadMentions, 1)

  // Now open an uncommitted writer transaction that has already inserted seq=3
  // (and even backdated its created_at earlier than the upcoming /read) before
  // committing. A concurrent human POST /read can only see committed seq <= 2.
  const writerTx = await pool.connect()
  try {
    await writerTx.query('BEGIN')
    const draft = {
      conversationId,
      companyId,
      authorId: secondHumanId!,
      body: `late-committing message for @${READER_USER_ID}`,
      attachments: [],
      quotedMessageId: null,
      clientId: null,
    }
    await lockAuthorAndRoom(writerTx, draft)
    const inserted = await insertTextMessage(writerTx, draft)
    assert.equal(inserted.persisted.sequence, 3)

    // Backdate seq=3 before the read timestamp so a timestamp-only unread check
    // would wrongly report 0 unread once writerTx commits.
    await writerTx.query(
      `UPDATE messages SET created_at = NOW() - interval '10 seconds' WHERE id = $1`,
      [inserted.persisted.id],
    )

    // Human marks the room read BEFORE writerTx commits.
    const preCommitReceipt = await markRead()
    assert.equal(preCommitReceipt.last_read_sequence, 2, 'uncommitted seq=3 must not be marked read')
    assert.equal((await listRoom()).unreadCount, 0)

    await writerTx.query('COMMIT')
  } catch (err) {
    await writerTx.query('ROLLBACK').catch(() => {})
    throw err
  } finally {
    writerTx.release()
  }

  // Once seq=3 commits, GET /conversations MUST surface it as unread via
  // `m.sequence > cr.last_read_sequence` even though its created_at < last_read_at.
  const afterLateCommit = await listRoom()
  assert.equal(afterLateCommit.unreadCount, 1, 'late-committing message must remain unread')
  assert.equal(afterLateCommit.unreadMentions, 1, 'late-committing mention must remain counted')

  // Subsequent human read advances last_read_sequence to 3 and clears unread.
  const finalReceipt = await markRead()
  assert.equal(finalReceipt.last_read_sequence, 3)
  const afterFinalRead = await listRoom()
  assert.equal(afterFinalRead.unreadCount, 0)
  assert.equal(afterFinalRead.unreadMentions, 0)
})

test('[integration] cmdReply advances an agent read cursor only up to seenSeq so mid-turn messages stay in loadInbox', async () => {
  const { companyId, conversationId, humanId, agentIds } = await seedWorkspaceRoom({
    kind: 'direct',
    agentCount: 1,
  })
  const [agentId] = agentIds

  // Human posts seq=1 and the agent sees seq=1 (via recordSeen / messages).
  const msg1Id = `m-${randomUUID()}`
  await pool.query(
    `INSERT INTO conversation_counters (conversation_id, next_sequence) VALUES ($1, 2)`,
    [conversationId],
  )
  await pool.query(
    `INSERT INTO messages (id, conversation_id, author_id, kind, body, sequence, company_id, created_at)
     VALUES ($1, $2, $3, 'text', 'question one', 1, $4, clock_timestamp())`,
    [msg1Id, conversationId, humanId, companyId],
  )
  await recordSeen(agentId, conversationId, 1)

  await new Promise((r) => setTimeout(r, 15))

  // While the agent is composing, human posts seq=2 (not yet shown to the agent).
  const msg2Id = `m-${randomUUID()}`
  await pool.query(
    `UPDATE conversation_counters SET next_sequence = 3 WHERE conversation_id = $1`,
    [conversationId],
  )
  await pool.query(
    `INSERT INTO messages (id, conversation_id, author_id, kind, body, sequence, company_id, created_at)
     VALUES ($1, $2, $3, 'text', 'wait — question two!', 2, $4, clock_timestamp())`,
    [msg2Id, conversationId, humanId, companyId],
  )

  await new Promise((r) => setTimeout(r, 15))

  // Agent sends seq=3 (and even a follow-up seq=4 with --continue) without having seen seq=2.
  const reply1 = await runCli(['--as', agentId, 'reply', conversationId, 'answering question one'])
  assert.equal(reply1.ok, true, `reply1 failed: ${reply1.text}`)
  const reply2 = await runCli(['--as', agentId, 'reply', conversationId, 'one more detail', '--continue'])
  assert.equal(reply2.ok, true, `reply2 failed: ${reply2.text}`)

  const { rows: [readRow] } = await pool.query<{ last_read_message_id: string }>(
    `SELECT last_read_message_id FROM conversation_reads WHERE user_id = $1 AND conversation_id = $2`,
    [agentId, conversationId],
  )
  assert.equal(readRow.last_read_message_id, msg1Id, 'cursor must stop at seen seq=1, not jump to NOW()')
  assert.equal(await getSeen(agentId, conversationId), 1, 'Redis seen cursor must not jump past unshown peer seq=2')

  const remainingInbox = await inprocClient.loadInbox(agentId)
  assert.deepEqual(
    remainingInbox.map((m) => ({ id: m.id, sequence: m.sequence, body: m.body })),
    [{ id: msg2Id, sequence: 2, body: 'wait — question two!' }],
  )
})

test('[integration] runAgentTurn records seen sequences after triage passes (not on skipped wakes) and preserves mid-turn arrivals', async () => {
  // 1) Skipped triage wake must NOT call recordSeen.
  const groupRoom = await seedWorkspaceRoom({ kind: 'group', agentCount: 2 })
  const [targetAgent, peerAgent] = groupRoom.agentIds
  await pool.query(
    `INSERT INTO conversation_counters (conversation_id, next_sequence) VALUES ($1, 2)`,
    [groupRoom.conversationId],
  )
  await pool.query(
    `INSERT INTO messages (id, conversation_id, author_id, kind, body, sequence, company_id, created_at)
     VALUES ($1, $2, $3, 'text', 'background peer chatter', 1, $4, clock_timestamp())`,
    [`m-${randomUUID()}`, groupRoom.conversationId, peerAgent, groupRoom.companyId],
  )

  __setLlmClientOverrideForTesting(async () => ({
    responses: {
      create: async () => ({
        output_text: JSON.stringify({ actionable: false, reason: 'peer chatter with no open work', note: '' }),
        usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
      }),
    },
  }) as unknown as Awaited<ReturnType<typeof import('../llm.js').getLlmClient>>)

  await runAgentTurn(targetAgent)
  assert.equal(await getSeen(targetAgent, groupRoom.conversationId), 0, 'skipped triage wake must not advance seen boundary')

  // 2) Actionable wake records seenSeq=1 in turn.ts; when human posts seq=2 while
  //    the agent executes `cumora reply`, seq=2 stays unread for the next wake.
  const dm = await seedWorkspaceRoom({ kind: 'direct', agentCount: 1 })
  const [dmAgent] = dm.agentIds
  const dmMsg1 = `m-${randomUUID()}`
  const dmMsg2 = `m-${randomUUID()}`
  await pool.query(
    `INSERT INTO conversation_counters (conversation_id, next_sequence) VALUES ($1, 2)`,
    [dm.conversationId],
  )
  await pool.query(
    `INSERT INTO messages (id, conversation_id, author_id, kind, body, sequence, company_id, created_at)
     VALUES ($1, $2, $3, 'text', 'initial human request', 1, $4, clock_timestamp())`,
    [dmMsg1, dm.conversationId, dm.humanId, dm.companyId],
  )

  const replyArgs = JSON.stringify({ command: `cumora reply ${dm.conversationId} 'working answer'` })
  const doneArgs = JSON.stringify({ status: 'done', reason: 'answered initial request', next_step: '' })
  const streams: ResponseStreamEvent[][] = [
    [
      { type: 'response.created', response: { id: 'resp_1', status: 'in_progress' } } as unknown as ResponseStreamEvent,
      { type: 'response.output_item.added', item: { id: 'fc_1', type: 'function_call', call_id: 'call_1', name: 'bash', arguments: '' } } as unknown as ResponseStreamEvent,
      { type: 'response.function_call_arguments.done', item_id: 'fc_1', arguments: replyArgs } as unknown as ResponseStreamEvent,
      { type: 'response.completed', response: { status: 'completed', output: [{ id: 'fc_1', type: 'function_call', call_id: 'call_1', name: 'bash', arguments: replyArgs }], usage: { input_tokens: 100, output_tokens: 20 } } } as unknown as ResponseStreamEvent,
    ],
    [
      { type: 'response.created', response: { id: 'resp_2', status: 'in_progress' } } as unknown as ResponseStreamEvent,
      { type: 'response.output_item.added', item: { id: 'fc_2', type: 'function_call', call_id: 'call_2', name: 'set_turn_status', arguments: '' } } as unknown as ResponseStreamEvent,
      { type: 'response.function_call_arguments.done', item_id: 'fc_2', arguments: doneArgs } as unknown as ResponseStreamEvent,
      { type: 'response.completed', response: { status: 'completed', output: [{ id: 'fc_2', type: 'function_call', call_id: 'call_2', name: 'set_turn_status', arguments: doneArgs }], usage: { input_tokens: 120, output_tokens: 15 } } } as unknown as ResponseStreamEvent,
    ],
  ]
  let hopIdx = 0
  __setLlmClientOverrideForTesting(async () => ({
    responses: {
      create: async (req: unknown) => {
        const r = req as { input?: ResponseInputItem[]; stream?: boolean; text?: unknown }
        if (r.stream !== true && r.text) {
          return {
            output_text: JSON.stringify({ actionable: true, reason: 'human DM', note: 'Answer the human.' }),
            usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
          }
        }
        const evs = streams[hopIdx++]
        assert.ok(evs, `unexpected LLM hop ${hopIdx}`)
        return (async function *() {
          for (const ev of evs) yield ev
        })()
      },
    },
  }) as unknown as Awaited<ReturnType<typeof import('../llm.js').getLlmClient>>)

  let observedSeenBeforeReply = 0
  __setPodToolOverrideForTesting(async (args): Promise<ToolResult> => {
    const parsed = JSON.parse(args.argsJson || '{}') as Record<string, unknown>
    if (args.name === 'bash') {
      // turn.ts must already have recorded seq=1 as seen when building wakePrompt.
      observedSeenBeforeReply = await getSeen(dmAgent, dm.conversationId)
      // Simulate a second human message landing mid-turn right before cumora reply executes.
      await new Promise((r) => setTimeout(r, 15))
      await pool.query(
        `UPDATE conversation_counters SET next_sequence = 3 WHERE conversation_id = $1`,
        [dm.conversationId],
      )
      await pool.query(
        `INSERT INTO messages (id, conversation_id, author_id, kind, body, sequence, company_id, created_at)
         VALUES ($1, $2, $3, 'text', 'mid-turn follow-up', 2, $4, clock_timestamp())`,
        [dmMsg2, dm.conversationId, dm.humanId, dm.companyId],
      )
      await new Promise((r) => setTimeout(r, 15))
      const cliRes = await runCli(['--as', dmAgent, 'reply', dm.conversationId, 'working answer'])
      assert.equal(cliRes.ok, true, `cli reply failed: ${cliRes.text}`)
      return {
        ok: true,
        output: { stdout: cliRes.text, stderr: '', exitCode: 0, sideEffects: cliRes.sideEffects ?? [] },
        durationMs: 5,
        display: { name: 'bash', arg: String(parsed.command ?? ''), status: 'ok', detail: cliRes.text },
      }
    }
    if (args.name === 'set_turn_status') {
      return {
        ok: true,
        output: {
          status: String(parsed.status ?? 'done'),
          reason: String(parsed.reason ?? ''),
          nextStep: String(parsed.next_step ?? ''),
          assistantTextAction: 'none',
          replyConversationId: null,
        },
        durationMs: 1,
        display: { name: 'set_turn_status', arg: 'done', status: 'done', detail: '' },
      }
    }
    throw new Error(`unexpected tool ${args.name}`)
  })

  await runAgentTurn(dmAgent)
  assert.equal(observedSeenBeforeReply, 1, 'turn.ts must record seenSeq=1 before executing tools')

  const nextInbox = await inprocClient.loadInbox(dmAgent)
  assert.deepEqual(
    nextInbox.map((m) => ({ id: m.id, sequence: m.sequence, body: m.body })),
    [{ id: dmMsg2, sequence: 2, body: 'mid-turn follow-up' }],
  )
})

test('[integration] cmdReply with seenSeq === 0 bounds read cursor to --quote target and omits synthetic rows in empty rooms', async () => {
  const { companyId, conversationId, humanId, agentIds } = await seedWorkspaceRoom({
    kind: 'direct',
    agentCount: 1,
  })
  const [agentId] = agentIds

  // 1) Empty room + seenSeq === 0: replying inserts seq=1 without fabricating a
  //    synthetic NOW() conversation_reads row.
  const opening = await runCli(['--as', agentId, 'reply', conversationId, 'hello first'])
  assert.equal(opening.ok, true, `opening reply failed: ${opening.text}`)
  const { rowCount: emptyReadRows } = await pool.query(
    `SELECT 1 FROM conversation_reads WHERE user_id = $1 AND conversation_id = $2`,
    [agentId, conversationId],
  )
  assert.equal(emptyReadRows, 0, 'no synthetic read row should be created when no prior message existed')

  // 2) Clear Redis seen cursor, insert human seq=2 and seq=3, and reply quoting seq=2.
  //    With seenSeq === 0 && resolvedQuotedId !== null, cursor advances only to seq=2.
  await redis.flushdb()
  const msg2Id = `m-${randomUUID()}`
  const msg3Id = `m-${randomUUID()}`
  await pool.query(`UPDATE conversation_counters SET next_sequence = 4 WHERE conversation_id = $1`, [conversationId])
  await pool.query(
    `INSERT INTO messages (id, conversation_id, author_id, kind, body, sequence, company_id, created_at)
     VALUES ($1, $2, $3, 'text', 'human msg 2', 2, $4, clock_timestamp())`,
    [msg2Id, conversationId, humanId, companyId],
  )
  await new Promise((r) => setTimeout(r, 15))
  await pool.query(
    `INSERT INTO messages (id, conversation_id, author_id, kind, body, sequence, company_id, created_at)
     VALUES ($1, $2, $3, 'text', 'human msg 3', 3, $4, clock_timestamp())`,
    [msg3Id, conversationId, humanId, companyId],
  )

  const quotedReply = await runCli(['--as', agentId, 'reply', conversationId, 'quoting msg 2', '--quote', msg2Id, '--continue'])
  assert.equal(quotedReply.ok, true, `quoted reply failed: ${quotedReply.text}`)

  const inboxAfterQuote = await inprocClient.loadInbox(agentId)
  assert.deepEqual(inboxAfterQuote.map((m) => m.id), [msg3Id])
})
