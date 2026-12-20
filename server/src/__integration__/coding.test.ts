import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { after, before, beforeEach, test } from 'node:test'
import type { CodingWork } from '../../../shared/coding.js'
import { runCli } from '../agents/cli.js'
import { answerAsk, closeAsk, dismissAsk, openCounts, openQuestions } from '../asks.js'
import { pool } from '../db/pool.js'
import { buildApiTestApp, ensureSchemaOnce, resetAllTables, teardownAll } from './_helpers.js'

const COMPANY_ID = 'co-coding'
const OWNER_ID = 'u-coding-owner'
const MEMBER_ID = 'u-coding-member'
const AGENT_ID = 'agent-coding'
const COMPUTER_ID = 'comp-coding'
const DEVICE_TOKEN = 'dev-coding-token-secret'
const DEVICE_HASH = createHash('sha256').update(DEVICE_TOKEN).digest('base64url')
const ROOM_A = 'room-coding-a'
const ROOM_B = 'room-coding-b'
const BINDING = 'b'.repeat(64)
const SHA_1 = '1'.repeat(40)
const SHA_2 = '2'.repeat(40)

let ownerServer: Server
let memberServer: Server
let ownerBase = ''
let memberBase = ''

function listen(server: Server): Promise<string> {
  return new Promise((resolve) => {
    server.listen(0, () => {
      const addr = server.address()
      assert.ok(addr && typeof addr === 'object')
      resolve(`http://127.0.0.1:${addr.port}`)
    })
  })
}

before(async () => {
  await ensureSchemaOnce()
  ownerServer = createServer(await buildApiTestApp(OWNER_ID))
  memberServer = createServer(await buildApiTestApp(MEMBER_ID))
  ownerBase = await listen(ownerServer)
  memberBase = await listen(memberServer)
})

beforeEach(async () => { await resetAllTables() })
after(async () => {
  memberServer?.closeAllConnections?.()
  if (memberServer?.listening) await new Promise<void>((r) => memberServer.close(() => r()))
  ownerServer?.closeAllConnections?.()
  await teardownAll(ownerServer)
})

async function seedWorkspace(): Promise<void> {
  await pool.query(
    `INSERT INTO users (id, email, display_name, tier, is_admin) VALUES
       ($1, 'owner@test.local', 'Owner', 'pro', true),
       ($2, 'member@test.local', 'Member', 'pro', false)`,
    [OWNER_ID, MEMBER_ID],
  )
  await pool.query(
    `INSERT INTO companies (id, name, slug, owner_user_id) VALUES ($1, 'Coding Co', $1, $2)`,
    [COMPANY_ID, OWNER_ID],
  )
  await pool.query(
    `INSERT INTO company_members (company_id, user_id, role) VALUES
       ($1, $2, 'owner'),
       ($1, $3, 'member')`,
    [COMPANY_ID, OWNER_ID, MEMBER_ID],
  )
  await pool.query(
    `INSERT INTO participants (id, company_id, kind, name, role, initial, avatar_bg, status) VALUES
       ($1, $3, 'human', 'Owner', 'owner', 'O', '#111111', 'avail'),
       ($2, $3, 'human', 'Member', 'member', 'M', '#222222', 'avail')`,
    [OWNER_ID, MEMBER_ID, COMPANY_ID],
  )
  await pool.query(
    `INSERT INTO computers (id, company_id, owner_user_id, name, kind, available_engines, status, credential_hash, paired_at, coding_projects)
     VALUES ($1, $2, $3, 'Dev Mac', 'local', '["claude","codex"]'::jsonb, 'online', $4, NOW(), $5::jsonb)`,
    [COMPUTER_ID, COMPANY_ID, OWNER_ID, DEVICE_HASH, JSON.stringify([{ key: 'app', label: 'App', binding: BINDING }])],
  )
  await pool.query(
    `INSERT INTO participants
       (id, company_id, kind, name, role, initial, avatar_bg, status, system_prompt, computer_id, engine, provider_profile, model, fast_model)
     VALUES ($1, $2, 'agent', 'Coder', 'engineer', 'C', '#abcdef', 'avail', 'test', $3, 'claude', 'ai-proxy', 'claude-opus-5-5', 'claude-haiku-5-5')`,
    [AGENT_ID, COMPANY_ID, COMPUTER_ID],
  )
  await pool.query(
    `INSERT INTO conversations (id, kind, title, members, company_id) VALUES
       ($1, 'group', 'Room A', $3::jsonb, $5),
       ($2, 'group', 'Room B', $4::jsonb, $5)`,
    [ROOM_A, ROOM_B, JSON.stringify([OWNER_ID, MEMBER_ID, AGENT_ID]), JSON.stringify([OWNER_ID, MEMBER_ID, AGENT_ID]), COMPANY_ID],
  )
}

async function devicePost(path: string, body: object): Promise<{ status: number; body: { work?: CodingWork | null; ok?: boolean } }> {
  const res = await fetch(`${ownerBase}/api${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${DEVICE_TOKEN}` },
    body: JSON.stringify(body),
  })
  return { status: res.status, body: await res.json() as { work?: CodingWork | null; ok?: boolean } }
}

test('[integration] BYOA launch, claim with providerProfile, atomic approval+trust, scoping boundaries, cancel, and cascade delete', async () => {
  await seedWorkspace()

  // 1. Agent launches a BYOA coding session in Room A.
  const launched = await runCli(['coding', 'launch', ROOM_A, 'app', '--title', 'Fix auth', '--as', AGENT_ID, '--', 'Fix login bug'])
  assert.equal(launched.ok, true, launched.text)
  const { id: sessionId } = JSON.parse(launched.text) as { id: string }

  // 2. Daemon claims work and receives agent's providerProfile & model pins.
  const claimed = await devicePost('/computers/me/coding/claim', {
    projects: [{ key: 'app', label: 'App', binding: BINDING }],
  })
  assert.equal(claimed.status, 200)
  const launchWork = claimed.body.work
  assert.ok(launchWork)
  assert.equal(launchWork.sessionId, sessionId)
  assert.equal(launchWork.providerProfile, 'ai-proxy')
  assert.equal(launchWork.model, 'claude-opus-5-5')
  assert.equal(launchWork.fastModel, 'claude-haiku-5-5')

  // 3. Daemon reports result (and verifies idempotent retry).
  const reportBody = { ok: true, detail: 'Fixed and tested', headSha: SHA_1, resumeId: 'sess_1' }
  const r1 = await devicePost(`/computers/me/coding/work/${launchWork.id}/result`, reportBody)
  assert.equal(r1.status, 200)
  const r2 = await devicePost(`/computers/me/coding/work/${launchWork.id}/result`, reportBody)
  assert.equal(r2.status, 200)

  // 4. Agent requests push approval -> creates choice card embedded on message.new outbox event.
  const pub = await runCli(['coding', 'publish', sessionId, 'push', '--as', AGENT_ID])
  assert.equal(pub.ok, true, pub.text)
  const { messageId } = JSON.parse(pub.text) as { id: string; messageId: string }
  assert.ok(messageId)

  const { rows: [outboxMsg] } = await pool.query<{ payload: { message?: { ask?: { messageId: string; options: string[] } } } }>(
    `SELECT payload FROM realtime_outbox WHERE channel = 'cumora:msg.new' AND payload->'message'->>'id' = $1`,
    [messageId],
  )
  assert.equal(outboxMsg?.payload?.message?.ask?.messageId, messageId, 'message.new must embed ask to avoid ask.updated race')
  assert.deepEqual(outboxMsg?.payload?.message?.ask?.options, ['Approve', 'Reject', 'Approve & always trust push/PR'])

  // 5. Open counts hide coding approval from members, keep it for deciders, and hide from openQuestions.
  const counts = await openCounts(pool, ROOM_A)
  assert.equal(counts.members, 0)
  assert.equal(counts.firstMember, null)
  assert.equal(counts.deciders, 1)
  assert.equal((await openQuestions(pool, COMPANY_ID, AGENT_ID, ROOM_A)).length, 0)

  // 6. Member vote -> 403, free-text -> 400, dismiss -> 400, agent close -> 404.
  await assert.rejects(answerAsk({ messageId, companyId: COMPANY_ID, personId: MEMBER_ID, input: { option: 0 } }), { status: 403 })
  await assert.rejects(answerAsk({ messageId, companyId: COMPANY_ID, personId: OWNER_ID, input: { text: 'Approve' } }), { status: 400 })
  await assert.rejects(dismissAsk({ messageId, companyId: COMPANY_ID, personId: OWNER_ID }), { status: 400 })
  await assert.rejects(closeAsk({ messageId, companyId: COMPANY_ID, agentId: AGENT_ID, reason: null }), { status: 404 })

  // 7. Owner chooses option 2 ("Approve & always trust push/PR") -> ATOMIC transition inside answerAsk!
  await answerAsk({ messageId, companyId: COMPANY_ID, personId: OWNER_ID, input: { option: 2 } })
  const pushClaim = await devicePost('/computers/me/coding/claim', {
    projects: [{ key: 'app', label: 'App', binding: BINDING }],
  })
  assert.ok(pushClaim.body.work)
  assert.equal(pushClaim.body.work.operation.kind, 'push')
  assert.equal(pushClaim.body.work.operation.approvedHeadSha, SHA_1)
  await devicePost(`/computers/me/coding/work/${pushClaim.body.work.id}/result`, { ok: true, detail: 'Pushed' })

  // 8. Standing trust auto-approves `pr` in Room A without creating an approval card.
  const prPub = await runCli(['coding', 'publish', sessionId, 'pr', '--as', AGENT_ID])
  assert.equal(prPub.ok, true, prPub.text)
  const prClaim = await devicePost('/computers/me/coding/claim', {
    projects: [{ key: 'app', label: 'App', binding: BINDING }],
  })
  assert.ok(prClaim.body.work)
  assert.equal(prClaim.body.work.operation.kind, 'pr')
  await devicePost(`/computers/me/coding/work/${prClaim.body.work.id}/result`, {
    ok: true, detail: 'PR created', link: 'https://github.com/org/repo/pull/42',
  })

  // 9. `delete_branch` NEVER uses standing trust and forbids option 2.
  const delPub = await runCli(['coding', 'publish', sessionId, 'delete_branch', '--as', AGENT_ID])
  assert.equal(delPub.ok, true, delPub.text)
  const { messageId: delMsgId } = JSON.parse(delPub.text) as { messageId: string }
  assert.ok(delMsgId)
  await assert.rejects(answerAsk({ messageId: delMsgId, companyId: COMPANY_ID, personId: OWNER_ID, input: { option: 2 } }), { status: 400 })

  // 10. Cancelling the session dismisses the pending approval card so deciders returns to 0.
  const cancelRes = await fetch(`${ownerBase}/api/coding/sessions/${sessionId}/cancel`, {
    method: 'POST',
    headers: { 'x-company-id': COMPANY_ID },
  })
  assert.equal(cancelRes.status, 200)
  assert.equal((await openCounts(pool, ROOM_A)).deciders, 0)
  const cleanupClaim = await devicePost('/computers/me/coding/claim', {
    projects: [{ key: 'app', label: 'App', binding: BINDING }],
  })
  assert.ok(cleanupClaim.body.work)
  assert.equal(cleanupClaim.body.work.operation.kind, 'cleanup')
  await devicePost(`/computers/me/coding/work/${cleanupClaim.body.work.id}/result`, { ok: true, detail: 'Cleaned' })

  // 11. Standing trust in Room A must NOT auto-approve in Room B.
  const roomBLaunch = await runCli(['coding', 'launch', ROOM_B, 'app', '--title', 'Room B work', '--as', AGENT_ID, '--', 'Work in B'])
  const { id: sessionB } = JSON.parse(roomBLaunch.text) as { id: string }
  const bClaim = await devicePost('/computers/me/coding/claim', {
    projects: [{ key: 'app', label: 'App', binding: BINDING }],
  })
  assert.ok(bClaim.body.work)
  await devicePost(`/computers/me/coding/work/${bClaim.body.work.id}/result`, {
    ok: true, detail: 'Done B', headSha: SHA_2, resumeId: 'sess_b',
  })
  const bPub = await runCli(['coding', 'publish', sessionB, 'push', '--as', AGENT_ID])
  const { messageId: bMsgId } = JSON.parse(bPub.text) as { messageId: string | null }
  assert.ok(bMsgId, 'Room B must require its own approval card instead of inheriting Room A trust')

  // 12. Re-pairing computer (changing credential_hash) invalidates Room A standing trust.
  await pool.query('UPDATE computers SET credential_hash = $2 WHERE id = $1', [COMPUTER_ID, 'f'.repeat(64)])
  const roomA2 = await runCli(['coding', 'launch', ROOM_A, 'app', '--title', 'After re-pair', '--as', AGENT_ID, '--', 'Edit'])
  const { id: sessionA2 } = JSON.parse(roomA2.text) as { id: string }
  await pool.query("UPDATE coding_work SET state = 'completed' WHERE session_id = $1", [sessionA2])
  await pool.query("UPDATE coding_sessions SET standing = 'completed', head_sha = $2 WHERE id = $1", [sessionA2, SHA_2])
  const afterRepair = await runCli(['coding', 'publish', sessionA2, 'push', '--as', AGENT_ID])
  const { messageId: repairMsgId } = JSON.parse(afterRepair.text) as { messageId: string | null }
  assert.ok(repairMsgId, 're-pairing a computer must invalidate old standing trust')

  // 13. Non-admin member cannot call GET /coding/trust or DELETE /coding/trust.
  const memberTrustRes = await fetch(`${memberBase}/api/coding/trust`, { headers: { 'x-company-id': COMPANY_ID } })
  assert.equal(memberTrustRes.status, 403)
  const delTrustRes = await fetch(`${ownerBase}/api/coding/trust`, {
    method: 'DELETE',
    headers: { 'content-type': 'application/json', 'x-company-id': COMPANY_ID },
    body: JSON.stringify({ conversationId: ROOM_A }),
  })
  assert.equal(delTrustRes.status, 200)
  assert.equal(((await delTrustRes.json()) as { revoked: number }).revoked, 1)

  // 13b. Ephemeral HTTPS URL session launches with zero pre-registered projects, claims with repoUrl,
  //      and computer network-mode persists across heartbeat.
  await pool.query("UPDATE computers SET coding_projects = '[]'::jsonb, credential_hash = $2 WHERE id = $1", [COMPUTER_ID, DEVICE_HASH])
  const ephemLaunch = await runCli([
    'coding', 'launch', ROOM_A, 'https://github.com/kargnas/skills', '--title', 'Ephemeral skills work', '--as', AGENT_ID, '--', 'Check skills',
  ])
  assert.equal(ephemLaunch.ok, true, ephemLaunch.text)
  const { id: ephemSessionId } = JSON.parse(ephemLaunch.text) as { id: string }
  const ephemClaim = await devicePost('/computers/me/coding/claim', { projects: [] })
  assert.equal(ephemClaim.status, 200)
  assert.ok(ephemClaim.body.work)
  assert.equal(ephemClaim.body.work.sessionId, ephemSessionId)
  assert.equal(ephemClaim.body.work.projectKey, 'kargnas-skills')
  assert.equal((ephemClaim.body.work as { repoUrl?: string | null }).repoUrl, 'https://github.com/kargnas/skills')
  const ephemReport = await devicePost(`/computers/me/coding/work/${ephemClaim.body.work.id}/result`, {
    ok: true, detail: 'Ephemeral done', headSha: SHA_1, resumeId: 'ephem_sess',
  })
  assert.equal(ephemReport.status, 200)
  const ephemCancel = await fetch(`${ownerBase}/api/coding/sessions/${ephemSessionId}/cancel`, {
    method: 'POST',
    headers: { 'x-company-id': COMPANY_ID },
  })
  assert.equal(ephemCancel.status, 200)
  const ephemCleanup = await devicePost('/computers/me/coding/claim', { projects: [] })
  assert.equal(ephemCleanup.body.work?.operation.kind, 'cleanup')
  assert.equal((ephemCleanup.body.work as { repoUrl?: string | null })?.repoUrl, 'https://github.com/kargnas/skills')

  // Computer network-mode toggle persists in DB and round-trips through device heartbeat.
  const netSetRes = await fetch(`${ownerBase}/api/computers/${COMPUTER_ID}/network-mode`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-company-id': COMPANY_ID },
    body: JSON.stringify({ enabled: true }),
  })
  assert.equal(netSetRes.status, 200)
  const netSetBody = await netSetRes.json() as { enabled: boolean; active: boolean }
  assert.equal(netSetBody.enabled, true)
  const hbRes = await devicePost('/computers/heartbeat', { version: '0.20.0', supervised: true, unsandboxed: false, networkAllowed: true })
  assert.equal(hbRes.status, 200)
  assert.equal((hbRes.body as unknown as { networkEnabled: boolean }).networkEnabled, true)
  const { rows: [netRow] } = await pool.query<{ network_enabled: boolean; network_active: boolean }>(
    'SELECT network_enabled, network_active FROM computers WHERE id = $1',
    [COMPUTER_ID],
  )
  assert.deepEqual(netRow, { network_enabled: true, network_active: true })

  // 14. Company deletion cascades every coding_* table cleanly.
  await pool.query('DELETE FROM companies WHERE id = $1', [COMPANY_ID])
  const { rows: [left] } = await pool.query<{ total: number }>(
    `SELECT (
       (SELECT count(*) FROM coding_sessions) +
       (SELECT count(*) FROM coding_publish_requests) +
       (SELECT count(*) FROM coding_work) +
       (SELECT count(*) FROM coding_trust) +
       (SELECT count(*) FROM coding_servers)
     )::int AS total`,
  )
  assert.equal(left.total, 0)
})
