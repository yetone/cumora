import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, before, beforeEach, test } from 'node:test'
import type { CodingWork } from '../../../shared/coding.js'
import { runCli } from '../agents/cli.js'
import { answerAsk, closeAsk, dismissAsk, openCounts, openQuestions } from '../asks.js'
import { codingProjectBinding, createCodingWorker, type LocalCodingProject } from '../agents/computer/coding-worker.js'
import { parseComputerControlEvent } from '../agents/computer/control-event.js'
import { CodingTurnAbortedError } from '../agents/computer/engine.js'
import {
  cancelGithubAuthJob, claimGithubPatSecret, getGithubAuthJob, GITHUB_AUTH_QUEUE_TIMEOUT_ERROR,
  reportGithubAuthJob, startGithubAuthJob,
} from '../agents/computer/github-auth-jobs.js'
import { COMPUTER_CAPABILITIES } from '../../../shared/host-info.js'
import { GITHUB_AUTH_QUEUE_TIMEOUT_MS } from '../../../shared/github-auth.js'
import { parseSseStream } from '../agents/runtime/sse-parse.js'
import { sweepCodingWork } from '../coding.js'
import { pool } from '../db/pool.js'
import { redis } from '../redis.js'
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
    `INSERT INTO computers (id, company_id, owner_user_id, name, kind, available_engines, status, credential_hash, paired_at, coding_projects, host_info)
     VALUES ($1, $2, $3, 'Dev Mac', 'local', '["claude","codex"]'::jsonb, 'online', $4, NOW(), $5::jsonb, $6::jsonb)`,
    [
      COMPUTER_ID, COMPANY_ID, OWNER_ID, DEVICE_HASH,
      JSON.stringify([{ key: 'app', label: 'App', binding: BINDING }]),
      JSON.stringify({ hostname: 'dev-mac.local', capabilities: [...COMPUTER_CAPABILITIES], restricted: false }),
    ],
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

  // 10b. Room listing immediately hides closed sessions once cleaned up,
  //      while direct read-by-ID still succeeds.
  const listAfterCloseRes = await fetch(`${ownerBase}/api/conversations/${ROOM_A}/coding`, {
    headers: { 'x-company-id': COMPANY_ID },
  })
  assert.equal(listAfterCloseRes.status, 200)
  const listAfterCloseBody = await listAfterCloseRes.json() as { sessions: Array<{ id: string }> }
  assert.equal(listAfterCloseBody.sessions.some((s) => s.id === sessionId), false)

  const directReadClosedRes = await fetch(`${ownerBase}/api/coding/sessions/${sessionId}`, {
    headers: { 'x-company-id': COMPANY_ID },
  })
  assert.equal(directReadClosedRes.status, 200)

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

  // 13b. Cached HTTPS URL session launches with zero pre-registered projects, claims with repoUrl,
  //      and computer network-mode persists across heartbeat.
  await pool.query("UPDATE computers SET coding_projects = '[]'::jsonb, credential_hash = $2 WHERE id = $1", [COMPUTER_ID, DEVICE_HASH])
  const urlLaunch = await runCli([
    'coding', 'launch', ROOM_A, 'https://github.com/kargnas/skills', '--title', 'Cached skills work', '--as', AGENT_ID, '--', 'Check skills',
  ])
  assert.equal(urlLaunch.ok, true, urlLaunch.text)
  const { id: urlSessionId } = JSON.parse(urlLaunch.text) as { id: string }
  const urlClaim = await devicePost('/computers/me/coding/claim', { projects: [] })
  assert.equal(urlClaim.status, 200)
  assert.ok(urlClaim.body.work)
  assert.equal(urlClaim.body.work.sessionId, urlSessionId)
  assert.equal(urlClaim.body.work.projectKey, 'kargnas-skills')
  assert.equal((urlClaim.body.work as { repoUrl?: string | null }).repoUrl, 'https://github.com/kargnas/skills')
  const urlReport = await devicePost(`/computers/me/coding/work/${urlClaim.body.work.id}/result`, {
    ok: true, detail: 'Cached URL turn done', headSha: SHA_1, resumeId: 'url_sess',
  })
  assert.equal(urlReport.status, 200)
  const urlCancel = await fetch(`${ownerBase}/api/coding/sessions/${urlSessionId}/cancel`, {
    method: 'POST',
    headers: { 'x-company-id': COMPANY_ID },
  })
  assert.equal(urlCancel.status, 200)
  const urlCleanup = await devicePost('/computers/me/coding/claim', { projects: [] })
  assert.equal(urlCleanup.body.work?.operation.kind, 'cleanup')
  assert.equal((urlCleanup.body.work as { repoUrl?: string | null })?.repoUrl, 'https://github.com/kargnas/skills')

  // Computer network-mode toggle persists in DB and round-trips through device heartbeat.
  const netSetRes = await fetch(`${ownerBase}/api/computers/${COMPUTER_ID}/network-mode`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-company-id': COMPANY_ID },
    body: JSON.stringify({ enabled: true }),
  })
  assert.equal(netSetRes.status, 200)
  const netSetBody = await netSetRes.json() as { enabled: boolean; active: boolean }
  assert.equal(netSetBody.enabled, true)
  const hbRes = await devicePost('/computers/heartbeat', {
    version: '0.20.0',
    supervised: true,
    unsandboxed: false,
    networkAllowed: true,
    host: {
      hostname: 'mbp-test.local',
      platform: 'darwin',
      osName: 'macOS 15',
      kernel: '24.0.0',
      arch: 'arm64',
      rosetta: false,
      cpuModel: 'Apple M3',
      cpuCores: 8,
      memoryBytes: 16_000_000_000,
      vm: false,
      container: null,
      nodeVersion: 'v24.0.0',
      timezone: 'Asia/Seoul',
      bootedAt: '2026-12-20T00:00:00.000Z',
      user: 'tester',
      home: '/Users/tester',
      agentsDir: '/Users/tester/.cumora/agents',
      addresses: [],
      memoryFreeBytes: 4_000_000_000,
      loadAverage: [1, 1, 1],
      diskFreeBytes: 50_000_000_000,
      diskTotalBytes: 100_000_000_000,
      githubAuth: {
        state: 'connected',
        login: 'opgg-ai-devops',
        source: 'device',
        error: null,
        checkedAt: '2026-12-20T11:00:00.000Z',
      },
      restricted: false,
    },
  })
  assert.equal(hbRes.status, 200)
  assert.equal((hbRes.body as unknown as { networkEnabled: boolean }).networkEnabled, true)
  const { rows: [netRow] } = await pool.query<{ network_enabled: boolean; network_active: boolean }>(
    'SELECT network_enabled, network_active FROM computers WHERE id = $1',
    [COMPUTER_ID],
  )
  assert.deepEqual(netRow, { network_enabled: true, network_active: true })

  // `coding projects`, `coding read`, and `whoami --json` expose live computer diagnostics (internet, compat, githubAuth).
  const projOut = await runCli(['coding', 'projects', ROOM_A, '--as', AGENT_ID])
  assert.equal(projOut.ok, true, projOut.text)
  const projJson = JSON.parse(projOut.text) as { computer?: { internetActive: boolean; compatibilityModeActive: boolean; githubAuth: { state: string; login: string } } }
  assert.equal(projJson.computer?.internetActive, true)
  assert.equal(projJson.computer?.compatibilityModeActive, false)
  assert.equal(projJson.computer?.githubAuth.state, 'connected')
  assert.equal(projJson.computer?.githubAuth.login, 'opgg-ai-devops')

  const readOut = await runCli(['coding', 'read', urlSessionId, '--as', AGENT_ID])
  assert.equal(readOut.ok, true, readOut.text)
  const readJson = JSON.parse(readOut.text) as { computer?: { internetActive: boolean; githubAuth: { login: string } } }
  assert.equal(readJson.computer?.internetActive, true)
  assert.equal(readJson.computer?.githubAuth.login, 'opgg-ai-devops')

  const whoamiOut = await runCli(['whoami', '--json', '--as', AGENT_ID])
  assert.equal(whoamiOut.ok, true, whoamiOut.text)
  const whoamiJson = JSON.parse(whoamiOut.text) as { computer?: { internetActive: boolean; githubAuth: { login: string } } }
  assert.equal(whoamiJson.computer?.internetActive, true)
  assert.equal(whoamiJson.computer?.githubAuth.login, 'opgg-ai-devops')

  // Non-admin member cannot initiate computer GitHub login; offline computer returns 409 cleanly.
  const memberGhRes = await fetch(`${memberBase}/api/computers/${COMPUTER_ID}/github-auth/device`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-company-id': COMPANY_ID },
    body: '{}',
  })
  assert.equal(memberGhRes.status, 403)
  const offlinePatRes = await fetch(`${ownerBase}/api/computers/${COMPUTER_ID}/github-auth/pat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-company-id': COMPANY_ID },
    body: JSON.stringify({ token: 'ghp_testIntegrationToken123456' }),
  })
  assert.equal(offlinePatRes.status, 409, 'no connected control-stream must fail closed with 409 and never retain PAT')

  // Real Redis single-use sealed PAT claim, Device Flow progress/cancel, and URL validation.
  const { job: patJob } = await startGithubAuthJob({
    computerId: COMPUTER_ID, companyId: COMPANY_ID, mode: 'pat', patToken: 'ghp_realRedisSingleUse123456',
  })
  const wrongCompClaim = await claimGithubPatSecret('other-computer', patJob.id)
  assert.equal(wrongCompClaim, null, 'another computer must never claim this PAT')
  const claimedToken = await claimGithubPatSecret(COMPUTER_ID, patJob.id)
  assert.equal(claimedToken, 'ghp_realRedisSingleUse123456')
  const secondClaim = await claimGithubPatSecret(COMPUTER_ID, patJob.id)
  assert.equal(secondClaim, null, 'PAT secret must be atomically deleted after single claim')
  assert.equal(await reportGithubAuthJob(COMPUTER_ID, patJob.id, { status: 'succeeded', login: 'kargnas' }), true)
  const patStatusRes = await fetch(`${ownerBase}/api/computers/${COMPUTER_ID}/github-auth/${patJob.id}`, {
    headers: { 'x-company-id': COMPANY_ID },
  })
  assert.equal(patStatusRes.status, 200)
  const patStatusBody = await patStatusRes.json() as { status: string; login?: string; token?: string }
  assert.equal(patStatusBody.status, 'succeeded')
  assert.equal(patStatusBody.login, 'kargnas')
  assert.equal(patStatusBody.token, undefined)

  const { job: devJob } = await startGithubAuthJob({
    computerId: COMPUTER_ID, companyId: COMPANY_ID, mode: 'device',
  })
  assert.equal(
    await reportGithubAuthJob(COMPUTER_ID, devJob.id, {
      status: 'awaiting_user', userCode: 'WXYZ-9876', verificationUri: 'https://evil.example/login/device',
    }),
    false,
    'non-github verificationUri must be rejected',
  )
  assert.equal(
    await reportGithubAuthJob(COMPUTER_ID, devJob.id, {
      status: 'awaiting_user', userCode: 'WXYZ-9876', verificationUri: 'https://github.com/login/device',
    }),
    true,
  )
  assert.equal((await getGithubAuthJob(devJob.id))?.userCode, 'WXYZ-9876')
  assert.equal(await cancelGithubAuthJob(COMPANY_ID, COMPUTER_ID, devJob.id), true)
  assert.equal((await getGithubAuthJob(devJob.id))?.status, 'cancelled')

  // 13c. Stale queued GitHub auth job fast-fails after GITHUB_AUTH_QUEUE_TIMEOUT_MS and purges sealed PAT.
  const t0 = Date.now()
  const { job: stuckPatJob } = await startGithubAuthJob({
    computerId: COMPUTER_ID, companyId: COMPANY_ID, mode: 'pat', patToken: 'ghp_stuckQueuedPat123456', now: t0,
  })
  const sealedBefore = await redis.get(`cumora:github-auth:pat:${stuckPatJob.id}`)
  assert.ok(sealedBefore && !sealedBefore.includes('ghp_stuckQueuedPat123456'), 'PAT must be sealed in Redis')
  assert.equal((await getGithubAuthJob(stuckPatJob.id, { now: t0 + GITHUB_AUTH_QUEUE_TIMEOUT_MS - 1 }))?.status, 'queued')
  const expiredJob = await getGithubAuthJob(stuckPatJob.id, { now: t0 + GITHUB_AUTH_QUEUE_TIMEOUT_MS })
  assert.equal(expiredJob?.status, 'failed')
  assert.equal(expiredJob?.error, GITHUB_AUTH_QUEUE_TIMEOUT_ERROR)
  assert.equal(await redis.get(`cumora:github-auth:pat:${stuckPatJob.id}`), null, 'sealed PAT must be purged on queue timeout')
  assert.equal(await claimGithubPatSecret(COMPUTER_ID, stuckPatJob.id, { now: t0 + GITHUB_AUTH_QUEUE_TIMEOUT_MS }), null)

  // API GET /github-auth/:jobId surfaces the fast-failed status once queued past timeout.
  const { job: apiStuckJob } = await startGithubAuthJob({
    computerId: COMPUTER_ID, companyId: COMPANY_ID, mode: 'device', now: Date.now() - GITHUB_AUTH_QUEUE_TIMEOUT_MS - 1000,
  })
  const apiStuckRes = await fetch(`${ownerBase}/api/computers/${COMPUTER_ID}/github-auth/${apiStuckJob.id}`, {
    headers: { 'x-company-id': COMPANY_ID },
  })
  assert.equal(apiStuckRes.status, 200)
  const apiStuckBody = await apiStuckRes.json() as { status: string; error?: string }
  assert.equal(apiStuckBody.status, 'failed')
  assert.equal(apiStuckBody.error, GITHUB_AUTH_QUEUE_TIMEOUT_ERROR)

  // A job that already moved to `running` is NOT expired by the 5s queue timeout.
  const { job: runningPatJob } = await startGithubAuthJob({
    computerId: COMPUTER_ID, companyId: COMPANY_ID, mode: 'pat', patToken: 'ghp_runningPatToken123456', now: t0,
  })
  assert.equal(await claimGithubPatSecret(COMPUTER_ID, runningPatJob.id, { now: t0 + 100 }), 'ghp_runningPatToken123456')
  assert.equal((await getGithubAuthJob(runningPatJob.id, { now: t0 + GITHUB_AUTH_QUEUE_TIMEOUT_MS + 5000 }))?.status, 'running')

  // 13d. DELETE /github-auth/:jobId (browser timeout cancel) cancels the job and purges sealed PAT.
  const { job: timeoutCancelJob } = await startGithubAuthJob({
    computerId: COMPUTER_ID, companyId: COMPANY_ID, mode: 'pat', patToken: 'ghp_timeoutCancelToken1234',
  })
  assert.ok(await redis.get(`cumora:github-auth:pat:${timeoutCancelJob.id}`))
  const cancelGhRes = await fetch(`${ownerBase}/api/computers/${COMPUTER_ID}/github-auth/${timeoutCancelJob.id}`, {
    method: 'DELETE',
    headers: { 'x-company-id': COMPANY_ID },
  })
  assert.equal(cancelGhRes.status, 200)
  assert.equal(await redis.get(`cumora:github-auth:pat:${timeoutCancelJob.id}`), null, 'cancel must purge sealed PAT')
  assert.equal((await getGithubAuthJob(timeoutCancelJob.id))?.status, 'cancelled')
  assert.equal(await claimGithubPatSecret(COMPUTER_ID, timeoutCancelJob.id), null)

  // 13e. Outdated daemon (npm 0.20.0: no capabilities, no githubAuth) is rejected immediately for
  //      github.auth, network.mode, and coding.work without queuing work or storing PATs.
  const oldHbRes = await devicePost('/computers/heartbeat', {
    version: '0.20.0',
    supervised: true,
    unsandboxed: false,
    host: {
      hostname: 'sa5-1',
      platform: 'linux',
      osName: 'Ubuntu 24.04 LTS',
      restricted: false,
    },
  })
  assert.equal(oldHbRes.status, 200)
  await pool.query('UPDATE computers SET network_enabled = false, network_active = false WHERE id = $1', [COMPUTER_ID])

  for (const [label, method, path, body] of [
    ['device', 'POST', `/api/computers/${COMPUTER_ID}/github-auth/device`, '{}'],
    ['pat', 'POST', `/api/computers/${COMPUTER_ID}/github-auth/pat`, JSON.stringify({ token: 'ghp_outdatedShouldNeverStore1' })],
    ['logout', 'DELETE', `/api/computers/${COMPUTER_ID}/github-auth`, undefined],
    ['network-mode', 'PUT', `/api/computers/${COMPUTER_ID}/network-mode`, JSON.stringify({ enabled: true })],
  ] as const) {
    const res = await fetch(`${ownerBase}${path}`, {
      method,
      headers: { ...(body ? { 'content-type': 'application/json' } : {}), 'x-company-id': COMPANY_ID },
      ...(body ? { body } : {}),
    })
    assert.equal(res.status, 409, `${label} must immediately reject outdated daemon with 409`)
    const errBody = await res.json() as { error?: string }
    assert.match(errBody.error ?? '', /outdated daemon.*Update the daemon/i)
  }
  assert.equal(await redis.get(`cumora:github-auth:active:${COMPUTER_ID}`), null, 'outdated rejection must not create active job')
  const { rows: [netStillOff] } = await pool.query<{ network_enabled: boolean }>(
    'SELECT network_enabled FROM computers WHERE id = $1',
    [COMPUTER_ID],
  )
  assert.equal(netStillOff.network_enabled, false, 'outdated network-mode rejection must not persist enabled=true')

  const { rows: [{ count: sessionsBefore }] } = await pool.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM coding_sessions WHERE company_id = $1',
    [COMPANY_ID],
  )
  const oldLaunch = await runCli([
    'coding', 'launch', ROOM_A, 'https://github.com/yetone/cumora', '--title', 'Old daemon launch', '--as', AGENT_ID, '--', 'Check',
  ])
  assert.equal(oldLaunch.ok, false, 'outdated coding launch must fail')
  assert.match(oldLaunch.text, /outdated daemon.*Coding Machines/i)
  const { rows: [{ count: sessionsAfter }] } = await pool.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM coding_sessions WHERE company_id = $1',
    [COMPANY_ID],
  )
  assert.equal(sessionsAfter, sessionsBefore, 'outdated coding launch must not insert a queued session')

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

test('[integration] coding session live progress, secret redaction, output tail cap, exit reason, stderr, and CLI/API visibility', async () => {
  await seedWorkspace()

  const launched = await runCli(['coding', 'launch', ROOM_A, 'app', '--title', 'Investigate hang', '--as', AGENT_ID, '--', 'Run tests'])
  assert.equal(launched.ok, true, launched.text)
  const { id: sessionId } = JSON.parse(launched.text) as { id: string }

  // Queued state exposes wait elapsedMs and lastActivityAt via CLI and API.
  const queuedRead = JSON.parse((await runCli(['coding', 'read', sessionId, '--as', AGENT_ID])).text) as {
    standing: string; startedAt: string | null; finishedAt: string | null; lastActivityAt: string | null; elapsedMs: number | null
  }
  assert.equal(queuedRead.standing, 'queued')
  assert.equal(queuedRead.startedAt, null)
  assert.equal(queuedRead.finishedAt, null)
  assert.ok(queuedRead.lastActivityAt)
  assert.ok(typeof queuedRead.elapsedMs === 'number' && queuedRead.elapsedMs >= 0)

  // Claim transitions to running with startedAt and initial command.
  const claimed = await devicePost('/computers/me/coding/claim', {
    projects: [{ key: 'app', label: 'App', binding: BINDING }],
  })
  const work1 = claimed.body.work
  assert.ok(work1)

  const oversizedOutput = `${'x'.repeat(5000)}LATEST_OUTPUT_LINE Bearer superSecretBearer12345`
  const progressRes = await devicePost(`/computers/me/coding/work/${work1.id}/progress`, {
    command: 'npm test --token sk-secretKey1234567890abcdef',
    recentOutput: oversizedOutput,
    stderr: 'warn: retrying with ghp_123456789012345678901234',
    lastActivityAt: new Date().toISOString(),
  })
  assert.equal(progressRes.status, 200)

  // Both human HTTP endpoints and agent CLI (`coding list` / `coding read`) expose redacted, bounded telemetry.
  const apiDetailRes = await fetch(`${ownerBase}/api/coding/sessions/${sessionId}`, { headers: { 'x-company-id': COMPANY_ID } })
  assert.equal(apiDetailRes.status, 200)
  const apiDetail = await apiDetailRes.json() as {
    standing: string; startedAt: string | null; finishedAt: string | null; lastActivityAt: string | null
    elapsedMs: number | null; command: string | null; recentOutput: string | null; exitReason: string | null; stderr: string | null
  }
  assert.equal(apiDetail.standing, 'running')
  assert.ok(apiDetail.startedAt)
  assert.equal(apiDetail.finishedAt, null)
  assert.ok(apiDetail.lastActivityAt)
  assert.ok(typeof apiDetail.elapsedMs === 'number' && apiDetail.elapsedMs >= 0)
  assert.ok(apiDetail.command?.startsWith('npm test') && !apiDetail.command.includes('sk-secretKey1234567890abcdef'))
  assert.ok(apiDetail.recentOutput && apiDetail.recentOutput.length <= 4000)
  assert.ok(apiDetail.recentOutput.includes('LATEST_OUTPUT_LINE'))
  assert.ok(!apiDetail.recentOutput.includes('superSecretBearer12345'))
  assert.ok(apiDetail.stderr && !apiDetail.stderr.includes('ghp_123456789012345678901234') && apiDetail.stderr.includes('[redacted]'))
  assert.equal(apiDetail.exitReason, null)

  const cliList = JSON.parse((await runCli(['coding', 'list', ROOM_A, '--as', AGENT_ID])).text) as Array<typeof apiDetail & { id: string }>
  const listed = cliList.find((s) => s.id === sessionId)
  assert.ok(listed)
  assert.equal(listed.command, apiDetail.command)
  assert.equal(listed.recentOutput, apiDetail.recentOutput)

  // Failure result stores exitReason, redacted stderr, and freezes elapsedMs; late /progress is a no-op.
  const failRes = await devicePost(`/computers/me/coding/work/${work1.id}/result`, {
    ok: false,
    detail: 'Tests failed with exit code 1',
    command: 'npm test',
    recentOutput: 'FAIL tests/auth.test.ts',
    exitReason: 'Exited with code 1',
    stderr: 'AssertionError: token=mySuperSecretPassword',
    lastActivityAt: new Date().toISOString(),
  })
  assert.equal(failRes.status, 200)

  const lateProgress = await devicePost(`/computers/me/coding/work/${work1.id}/progress`, {
    command: 'should-be-ignored',
    recentOutput: 'should-be-ignored',
  })
  assert.equal(lateProgress.status, 200)

  const failedCli = JSON.parse((await runCli(['coding', 'read', sessionId, '--as', AGENT_ID])).text) as typeof apiDetail
  assert.equal(failedCli.standing, 'failed')
  assert.ok(failedCli.finishedAt)
  assert.equal(failedCli.command, 'npm test')
  assert.equal(failedCli.exitReason, 'Exited with code 1')
  assert.ok(failedCli.stderr?.includes('AssertionError') && !failedCli.stderr.includes('mySuperSecretPassword'))
  assert.equal(failedCli.recentOutput, 'FAIL tests/auth.test.ts')

  // Follow-up `send` clears prior failure telemetry upon claim and sets Completed on success.
  const sent = await runCli(['coding', 'send', sessionId, '--as', AGENT_ID, '--', 'Fix failing test'])
  assert.equal(sent.ok, true, sent.text)
  const claim2 = await devicePost('/computers/me/coding/claim', {
    projects: [{ key: 'app', label: 'App', binding: BINDING }],
  })
  const work2 = claim2.body.work
  assert.ok(work2)
  const running2 = JSON.parse((await runCli(['coding', 'read', sessionId, '--as', AGENT_ID])).text) as typeof apiDetail
  assert.equal(running2.standing, 'running')
  assert.equal(running2.finishedAt, null)
  assert.equal(running2.exitReason, null)
  assert.equal(running2.stderr, null)

  const okRes = await devicePost(`/computers/me/coding/work/${work2.id}/result`, {
    ok: true,
    detail: 'All tests passing',
    headSha: SHA_1,
    resumeId: 'sess_ok_2',
    command: 'npm test',
    recentOutput: 'PASS all tests',
    exitReason: 'Completed',
  })
  assert.equal(okRes.status, 200)
  const doneCli = JSON.parse((await runCli(['coding', 'read', sessionId, '--as', AGENT_ID])).text) as typeof apiDetail
  assert.equal(doneCli.standing, 'completed')
  assert.equal(doneCli.exitReason, 'Completed')
  assert.equal(doneCli.recentOutput, 'PASS all tests')
  assert.ok(doneCli.finishedAt)
})

test('[integration] stalled session control: independent concurrent sessions, stop -> confirmed kill, queued cancel/retry, timeouts, and sweeper', async () => {
  await seedWorkspace()

  // 1. Repro Nova incident: Session A stalls in `running`, while Session B launches, sends, and cleans up independently.
  const launchA = await runCli(['coding', 'launch', ROOM_A, 'app', '--title', 'Stalled A', '--as', AGENT_ID, '--', 'Hang forever'])
  assert.equal(launchA.ok, true, launchA.text)
  const { id: sessionA } = JSON.parse(launchA.text) as { id: string }

  const claimA = await devicePost('/computers/me/coding/claim', {
    projects: [{ key: 'app', label: 'App', binding: BINDING }],
  })
  assert.equal(claimA.status, 200)
  const workA = claimA.body.work
  assert.ok(workA)
  assert.equal(workA.sessionId, sessionA)
  // Default timeouts are off (null) for both inactivity and max runtime.
  assert.equal(workA.idleTimeoutMs, null)
  assert.equal(workA.maxRuntimeMs, null)

  // With max runtime off (null), backdating claimed_at past 2 hours must NOT sweep the running job.
  await pool.query("UPDATE coding_work SET claimed_at = now() - interval '2 hours' WHERE id = $1", [workA.id])
  await sweepCodingWork()
  const stillRunningA = await runCli(['coding', 'read', sessionA, '--as', AGENT_ID])
  assert.equal((JSON.parse(stillRunningA.text) as { standing: string }).standing, 'running')
  await pool.query('UPDATE coding_work SET claimed_at = now() WHERE id = $1', [workA.id])

  // While Session A is still `running`, Session B launches and is immediately claimed (NOT blocked as queued!).
  const launchB = await runCli(['coding', 'launch', ROOM_A, 'app', '--title', 'Independent B', '--as', AGENT_ID, '--', 'Do work'])
  assert.equal(launchB.ok, true, launchB.text)
  const { id: sessionB } = JSON.parse(launchB.text) as { id: string }

  const claimB = await devicePost('/computers/me/coding/claim', {
    projects: [{ key: 'app', label: 'App', binding: BINDING }],
  })
  assert.equal(claimB.status, 200)
  assert.ok(claimB.body.work, 'Session B must claim while Session A is stalled in running state')
  assert.equal(claimB.body.work.sessionId, sessionB)
  await devicePost(`/computers/me/coding/work/${claimB.body.work.id}/result`, {
    ok: true, detail: 'B launched', headSha: SHA_1, resumeId: 'sess_b',
  })

  // Session B `send` and `cleanup` also succeed independently while Session A is STILL stuck running!
  const sendB = await runCli(['coding', 'send', sessionB, '--as', AGENT_ID, '--', 'Follow up'])
  assert.equal(sendB.ok, true, sendB.text)
  const claimSendB = await devicePost('/computers/me/coding/claim', {
    projects: [{ key: 'app', label: 'App', binding: BINDING }],
  })
  assert.equal(claimSendB.body.work?.operation.kind, 'send')
  await devicePost(`/computers/me/coding/work/${claimSendB.body.work!.id}/result`, {
    ok: true, detail: 'B updated', headSha: SHA_2, resumeId: 'sess_b',
  })

  const cleanupB = await runCli(['coding', 'cleanup', sessionB, '--as', AGENT_ID])
  assert.equal(cleanupB.ok, true, cleanupB.text)
  const claimCleanupB = await devicePost('/computers/me/coding/claim', {
    projects: [{ key: 'app', label: 'App', binding: BINDING }],
  })
  assert.equal(claimCleanupB.body.work?.operation.kind, 'cleanup')
  await devicePost(`/computers/me/coding/work/${claimCleanupB.body.work!.id}/result`, {
    ok: true, detail: 'Cleaned B',
  })

  // 2. Graceful stop -> confirmed force kill flow on stalled Session A.
  const stopA = await runCli(['coding', 'stop', sessionA, '--as', AGENT_ID])
  assert.equal(stopA.ok, true, stopA.text)
  const stopAPayload = JSON.parse(stopA.text) as { mode: string; status: string }
  assert.equal(stopAPayload.mode, 'graceful')
  assert.equal(stopAPayload.status, 'stop_requested')

  const readStoppingA = await runCli(['coding', 'read', sessionA, '--as', AGENT_ID])
  const stoppingAData = JSON.parse(readStoppingA.text) as { standing: string; stopRequested: string | null }
  assert.equal(stoppingAData.standing, 'running')
  assert.equal(stoppingAData.stopRequested, 'graceful')

  // Polling claim surfaces pending graceful control to the daemon even if SSE dropped.
  const pollStop = await devicePost('/computers/me/coding/claim', {
    projects: [{ key: 'app', label: 'App', binding: BINDING }],
  })
  const pollStopBody = pollStop.body as { controls?: Array<{ workId: string; sessionId: string; mode: string }> }
  assert.deepEqual(pollStopBody.controls, [{ workId: workA.id, sessionId: sessionA, mode: 'graceful' }])

  // Force kill without confirmation is refused in both CLI and HTTP API.
  const unconfirmedCliKill = await runCli(['coding', 'kill', sessionA, '--as', AGENT_ID])
  assert.equal(unconfirmedCliKill.ok, false)
  assert.match(unconfirmedCliKill.text, /--confirm/)

  const unconfirmedHttpKill = await fetch(`${ownerBase}/api/coding/sessions/${sessionA}/kill`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-company-id': COMPANY_ID },
    body: JSON.stringify({}),
  })
  assert.equal(unconfirmedHttpKill.status, 400)

  // Non-admin member cannot stop/kill/cancel/retry via HTTP.
  const memberKill = await fetch(`${memberBase}/api/coding/sessions/${sessionA}/kill`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-company-id': COMPANY_ID },
    body: JSON.stringify({ confirm: true }),
  })
  assert.equal(memberKill.status, 403)

  // Confirmed force kill escalates cancel_mode to `force` and delivers control on poll.
  const confirmedKill = await runCli(['coding', 'kill', sessionA, '--confirm', '--as', AGENT_ID])
  assert.equal(confirmedKill.ok, true, confirmedKill.text)
  const pollKill = await devicePost('/computers/me/coding/claim', {
    projects: [{ key: 'app', label: 'App', binding: BINDING }],
  })
  const pollKillBody = pollKill.body as { controls?: Array<{ workId: string; sessionId: string; mode: string }> }
  assert.deepEqual(pollKillBody.controls, [{ workId: workA.id, sessionId: sessionA, mode: 'force' }])

  // Daemon reports force_kill -> Session A moves to `failed` with `endReason: 'force_kill'` and is no longer busy!
  const reportKillA = await devicePost(`/computers/me/coding/work/${workA.id}/result`, {
    ok: false, endReason: 'force_kill', detail: 'Coding session force-killed',
  })
  assert.equal(reportKillA.status, 200)
  const readKilledA = await runCli(['coding', 'read', sessionA, '--as', AGENT_ID])
  const killedAData = JSON.parse(readKilledA.text) as { standing: string; endReason: string | null; canRetry: boolean }
  assert.equal(killedAData.standing, 'failed')
  assert.equal(killedAData.endReason, 'force_kill')
  assert.equal(killedAData.canRetry, true)

  // Cleanup on previously-stalled Session A now works immediately (no 409 busy!) and preserves endReason.
  const cleanupA = await runCli(['coding', 'cleanup', sessionA, '--as', AGENT_ID])
  assert.equal(cleanupA.ok, true, cleanupA.text)
  const claimCleanupA = await devicePost('/computers/me/coding/claim', {
    projects: [{ key: 'app', label: 'App', binding: BINDING }],
  })
  assert.equal(claimCleanupA.body.work?.operation.kind, 'cleanup')
  await devicePost(`/computers/me/coding/work/${claimCleanupA.body.work!.id}/result`, { ok: true, detail: 'Cleaned A' })
  const readClosedA = await runCli(['coding', 'read', sessionA, '--as', AGENT_ID])
  const closedAData = JSON.parse(readClosedA.text) as { standing: string; endReason: string | null }
  assert.equal(closedAData.standing, 'closed')
  assert.equal(closedAData.endReason, 'force_kill', 'cleanup preserves why the session ended')

  // 3. Queued job retry & cancel, then retry from cancelled state.
  const launchC = await runCli(['coding', 'launch', ROOM_A, 'app', '--title', 'Queued C', '--as', AGENT_ID, '--', 'Build C'])
  const { id: sessionC } = JSON.parse(launchC.text) as { id: string }

  const retryQueuedRes = await fetch(`${ownerBase}/api/coding/sessions/${sessionC}/retry`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-company-id': COMPANY_ID },
    body: '{}',
  })
  assert.equal(retryQueuedRes.status, 200)
  const retryQueuedBody = await retryQueuedRes.json() as { retriedFrom: string }
  assert.equal(retryQueuedBody.retriedFrom, 'queued')

  const cancelQueuedRes = await fetch(`${ownerBase}/api/coding/sessions/${sessionC}/queued/cancel`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-company-id': COMPANY_ID },
    body: '{}',
  })
  assert.equal(cancelQueuedRes.status, 200)
  const readCancelledC = await runCli(['coding', 'read', sessionC, '--as', AGENT_ID])
  const cancelledCData = JSON.parse(readCancelledC.text) as { standing: string; endReason: string | null; canRetry: boolean }
  assert.equal(cancelledCData.standing, 'failed')
  assert.equal(cancelledCData.endReason, 'cancelled')
  assert.equal(cancelledCData.canRetry, true)

  const retryFailedC = await runCli(['coding', 'retry', sessionC, '--as', AGENT_ID])
  assert.equal(retryFailedC.ok, true, retryFailedC.text)
  const claimRetriedC = await devicePost('/computers/me/coding/claim', {
    projects: [{ key: 'app', label: 'App', binding: BINDING }],
  })
  assert.ok(claimRetriedC.body.work)
  assert.equal(claimRetriedC.body.work.sessionId, sessionC)
  assert.equal(claimRetriedC.body.work.operation.kind, 'launch')
  assert.equal((claimRetriedC.body.work.operation as { retry?: boolean }).retry, true)
  await devicePost(`/computers/me/coding/work/${claimRetriedC.body.work!.id}/result`, {
    ok: true, detail: 'C succeeded on retry', headSha: SHA_1, resumeId: 'sess_c',
  })

  // 4. Configurable per-computer coding timeouts: role/bounds validation, persistence, claim delivery, and sweeper timeout.
  const memberTimeoutRes = await fetch(`${memberBase}/api/computers/${COMPUTER_ID}/coding-timeouts`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-company-id': COMPANY_ID },
    body: JSON.stringify({ idleTimeoutSec: 300, maxRuntimeSec: 1800 }),
  })
  assert.equal(memberTimeoutRes.status, 403)

  const badTimeoutRes = await fetch(`${ownerBase}/api/computers/${COMPUTER_ID}/coding-timeouts`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-company-id': COMPANY_ID },
    body: JSON.stringify({ idleTimeoutSec: 10, maxRuntimeSec: 1800 }),
  })
  assert.equal(badTimeoutRes.status, 400)

  const setTimeoutRes = await fetch(`${ownerBase}/api/computers/${COMPUTER_ID}/coding-timeouts`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-company-id': COMPANY_ID },
    body: JSON.stringify({ idleTimeoutSec: 300, maxRuntimeSec: 86400 }),
  })
  assert.equal(setTimeoutRes.status, 200)
  assert.deepEqual(await setTimeoutRes.json(), { ok: true, idleTimeoutSec: 300, maxRuntimeSec: 86400 })

  const setShortTimeoutRes = await fetch(`${ownerBase}/api/computers/${COMPUTER_ID}/coding-timeouts`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', 'x-company-id': COMPANY_ID },
    body: JSON.stringify({ idleTimeoutSec: 300, maxRuntimeSec: 1800 }),
  })
  assert.equal(setShortTimeoutRes.status, 200)
  assert.deepEqual(await setShortTimeoutRes.json(), { ok: true, idleTimeoutSec: 300, maxRuntimeSec: 1800 })

  const launchD = await runCli(['coding', 'launch', ROOM_A, 'app', '--title', 'Timed D', '--as', AGENT_ID, '--', 'Run with timeouts'])
  const { id: sessionD } = JSON.parse(launchD.text) as { id: string }
  const claimD = await devicePost('/computers/me/coding/claim', {
    projects: [{ key: 'app', label: 'App', binding: BINDING }],
  })
  assert.equal(claimD.body.work?.idleTimeoutMs, 300_000)
  assert.equal(claimD.body.work?.maxRuntimeMs, 1_800_000)

  // Backdate claimed_at past configured maxRuntimeSec (1800s) + 900s grace -> sweeper finalizes with end_reason = 'timeout'.
  await pool.query("UPDATE coding_work SET claimed_at = now() - interval '50 minutes' WHERE id = $1", [claimD.body.work!.id])
  await sweepCodingWork()
  const readTimedD = await runCli(['coding', 'read', sessionD, '--as', AGENT_ID])
  const timedDData = JSON.parse(readTimedD.text) as { standing: string; endReason: string | null }
  assert.equal(timedDData.standing, 'failed')
  assert.equal(timedDData.endReason, 'timeout')

  // 5. Offline computer force-kill finalizes immediately in DB with end_reason = 'force_kill'.
  const launchE = await runCli(['coding', 'launch', ROOM_A, 'app', '--title', 'Offline E', '--as', AGENT_ID, '--', 'Run E'])
  const { id: sessionE } = JSON.parse(launchE.text) as { id: string }
  const claimE = await devicePost('/computers/me/coding/claim', {
    projects: [{ key: 'app', label: 'App', binding: BINDING }],
  })
  assert.ok(claimE.body.work)
  await pool.query("UPDATE computers SET status = 'offline' WHERE id = $1", [COMPUTER_ID])
  const offlineKillRes = await fetch(`${ownerBase}/api/coding/sessions/${sessionE}/kill`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-company-id': COMPANY_ID },
    body: JSON.stringify({ confirm: true }),
  })
  assert.equal(offlineKillRes.status, 200)
  const offlineKillBody = await offlineKillRes.json() as { status: string }
  assert.equal(offlineKillBody.status, 'killed')
  const readOfflineE = await runCli(['coding', 'read', sessionE, '--as', AGENT_ID])
  const offlineEData = JSON.parse(readOfflineE.text) as { standing: string; endReason: string | null }
  assert.equal(offlineEData.standing, 'failed')
  assert.equal(offlineEData.endReason, 'force_kill')
})

test('[integration] live end-to-end hung fake session over real SSE control stream -> graceful stop trapped -> force kill -> sibling unaffected', { skip: process.platform === 'win32' }, async (t) => {
  await seedWorkspace()
  const root = await realpath(await mkdtemp(join(tmpdir(), 'cumora-e2e-stall-')))
  t.after(() => rm(root, { recursive: true, force: true }))

  const repo = join(root, 'primary')
  const remote = join(root, 'remote.git')
  const worktrees = join(root, 'worktrees')
  const projectsFile = join(root, 'coding-projects.json')
  execFileSync('git', ['init', '-b', 'main', repo], { stdio: 'ignore' })
  execFileSync('git', ['init', '--bare', remote], { stdio: 'ignore' })
  execFileSync('git', ['config', 'user.name', 'Cumora Test'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['config', 'user.email', 'cumora-test@example.invalid'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['remote', 'add', 'origin', remote], { cwd: repo, stdio: 'ignore' })
  await writeFile(join(repo, 'README.md'), 'init\n')
  execFileSync('git', ['add', 'README.md'], { cwd: repo, stdio: 'ignore' })
  execFileSync('git', ['commit', '-m', 'init'], { cwd: repo, stdio: 'ignore' })

  const project: LocalCodingProject = {
    key: 'app', label: 'App', path: repo, base: 'main', remote: 'origin',
    remoteDigest: createHash('sha256').update(remote).digest('hex'),
  }
  const binding = codingProjectBinding(project)
  await writeFile(projectsFile, JSON.stringify({ version: 1, projects: [project] }), { mode: 0o600 })
  await pool.query(
    'UPDATE computers SET coding_projects = $2::jsonb WHERE id = $1',
    [COMPUTER_ID, JSON.stringify([{ key: 'app', label: 'App', binding }])],
  )
  // Clear seeded provider_profile so the live worker runs directly without host providers.json.
  await pool.query('UPDATE participants SET provider_profile = NULL WHERE id = $1', [AGENT_ID])

  const trappedMarker = join(root, 'sigterm-trapped')
  const worker = createCodingWorker(
    async <T>(path: string, body: object) => {
      const res = await fetch(`${ownerBase}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${DEVICE_TOKEN}` },
        body: JSON.stringify(body),
      })
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status })
      return await res.json() as T
    },
    projectsFile,
    join(root, 'repos'),
    worktrees,
    {
      turn: async (input) => new Promise((resolve, reject) => {
        const isHung = input.prompt.includes('INTENTIONAL_HANG')
        const script = isHung
          ? `const fs = require('node:fs');
             process.on('SIGTERM', () => fs.writeFileSync(${JSON.stringify(trappedMarker)}, 'trapped'));
             setInterval(() => {}, 1000);`
          : `const fs = require('node:fs');
             const path = require('node:path');
             fs.writeFileSync(path.join(process.cwd(), 'sibling.txt'), 'ok\\n');
             console.log('sibling done');`
        const child = spawn(process.execPath, ['-e', script], {
          cwd: input.worktree,
          detached: true,
          stdio: ['ignore', 'pipe', 'pipe'],
        })
        const onStop = () => { if (child.pid) try { process.kill(-child.pid, 'SIGTERM') } catch {} }
        const onKill = () => { if (child.pid) try { process.kill(-child.pid, 'SIGKILL') } catch {} }
        input.signal.addEventListener('abort', onStop, { once: true })
        input.forceSignal?.addEventListener('abort', onKill, { once: true })
        child.once('exit', (code) => {
          input.signal.removeEventListener('abort', onStop)
          input.forceSignal?.removeEventListener('abort', onKill)
          if (input.forceSignal?.aborted) reject(new CodingTurnAbortedError('force'))
          else if (input.signal.aborted) reject(new CodingTurnAbortedError('graceful'))
          else if (code === 0) resolve({ detail: 'Sibling finished cleanly', resumeId: 'e2e-resume-ok' })
          else reject(new Error(`exit ${code}`))
        })
      }),
    },
  )

  // Connect real SSE control stream to deliver `coding.work` and `coding.control` over real Redis.
  const sseAbort = new AbortController()
  let sseReady!: () => void
  const sseReadyPromise = new Promise<void>((r) => { sseReady = r })
  const sseTask = (async () => {
    try {
      const res = await fetch(`${ownerBase}/api/computers/me/control-stream`, {
        headers: { authorization: `Bearer ${DEVICE_TOKEN}`, accept: 'text/event-stream' },
        signal: sseAbort.signal,
      })
      assert.equal(res.status, 200)
      assert.ok(res.body)
      for await (const ev of parseSseStream(res.body as unknown as AsyncIterable<unknown>)) {
        if (ev.event === 'ready') { sseReady(); continue }
        const sig = ev.data ? parseComputerControlEvent(ev.data) : null
        if (sig?.kind === 'coding.work') worker.pull(true)
        else if (sig?.kind === 'coding.control') worker.control(sig.sessionId, sig.workId, sig.action)
      }
    } catch { /* aborted at teardown */ }
  })()

  const waitUntil = async (fn: () => Promise<boolean>, timeoutMs = 8_000) => {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      if (await fn()) return
      await new Promise((r) => setTimeout(r, 30))
    }
    throw new Error('timed out waiting for e2e condition')
  }

  try {
    await sseReadyPromise

    // Launch intentionally hung session 1.
    const l1 = await runCli(['coding', 'launch', ROOM_A, 'app', '--title', 'Hung 1', '--as', AGENT_ID, '--', 'INTENTIONAL_HANG'])
    assert.equal(l1.ok, true, l1.text)
    const { id: s1 } = JSON.parse(l1.text) as { id: string }

    await waitUntil(async () => worker.activeSessionIds.includes(s1))

    // While session 1 is hung, launch sibling session 2 -> claims, commits, and completes independently!
    const l2 = await runCli(['coding', 'launch', ROOM_A, 'app', '--title', 'Fast 2', '--as', AGENT_ID, '--', 'FAST_SIBLING'])
    assert.equal(l2.ok, true, l2.text)
    const { id: s2 } = JSON.parse(l2.text) as { id: string }

    await waitUntil(async () => {
      const r = await runCli(['coding', 'read', s2, '--as', AGENT_ID])
      return (JSON.parse(r.text) as { standing: string }).standing === 'completed'
    })

    // Request graceful stop on hung session 1 -> delivered over live Redis SSE -> SIGTERM trapped!
    const stopRes = await fetch(`${ownerBase}/api/coding/sessions/${s1}/stop`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-company-id': COMPANY_ID },
      body: '{}',
    })
    assert.equal(stopRes.status, 200)
    assert.equal(((await stopRes.json()) as { delivered: boolean }).delivered, true)
    await waitUntil(async () => (await readFile(trappedMarker, 'utf8').catch(() => '')) === 'trapped')
    assert.ok(worker.activeSessionIds.includes(s1), 'trapped hung session remains alive until force kill')

    // Escalate to confirmed force kill -> delivered over live Redis SSE -> SIGKILL kills session 1 and records end_reason='force_kill'!
    const killRes = await fetch(`${ownerBase}/api/coding/sessions/${s1}/kill`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-company-id': COMPANY_ID },
      body: JSON.stringify({ confirm: true }),
    })
    assert.equal(killRes.status, 200)
    assert.equal(((await killRes.json()) as { delivered: boolean }).delivered, true)

    await waitUntil(async () => {
      const r = await runCli(['coding', 'read', s1, '--as', AGENT_ID])
      const d = JSON.parse(r.text) as { standing: string; endReason: string | null; exitReason: string | null }
      return d.standing === 'failed' && d.endReason === 'force_kill' && d.exitReason === 'Force killed'
    })

    // Cleanup on force-killed session 1 now succeeds immediately through the live worker!
    const clean1 = await runCli(['coding', 'cleanup', s1, '--as', AGENT_ID])
    assert.equal(clean1.ok, true, clean1.text)
    await waitUntil(async () => {
      const r = await runCli(['coding', 'read', s1, '--as', AGENT_ID])
      return (JSON.parse(r.text) as { standing: string }).standing === 'closed'
    })
  } finally {
    sseAbort.abort()
    await worker.stop()
    await sseTask
  }
})

test('[integration] orphan reconciliation (activeWorkIds + offline/T3 sweeper), outdated daemon control 409, and T3 close fail-closed interrupt', async () => {
  await seedWorkspace()

  // 1. BYOA daemon orphan reconciliation via activeWorkIds.
  const lOrphan = await runCli(['coding', 'launch', ROOM_A, 'app', '--title', 'Orphan BYOA', '--as', AGENT_ID, '--', 'Work'])
  assert.equal(lOrphan.ok, true, lOrphan.text)
  const { id: sOrphan } = JSON.parse(lOrphan.text) as { id: string }
  const claimOrphan = await devicePost('/computers/me/coding/claim', {
    projects: [{ key: 'app', label: 'App', binding: BINDING }],
    activeWorkIds: [],
  })
  const orphanWorkId = claimOrphan.body.work?.id
  assert.ok(orphanWorkId)

  // Backdate claimed_at past the 60s grace window.
  await pool.query("UPDATE coding_work SET claimed_at = now() - interval '2 minutes' WHERE id = $1", [orphanWorkId])

  // While daemon still reports orphanWorkId as active, claim leaves it running.
  await devicePost('/computers/me/coding/claim', {
    projects: [{ key: 'app', label: 'App', binding: BINDING }],
    activeWorkIds: [orphanWorkId],
  })
  const stillLive = await runCli(['coding', 'read', sOrphan, '--as', AGENT_ID])
  assert.equal((JSON.parse(stillLive.text) as { standing: string }).standing, 'running')

  // Once daemon restarts and reports activeWorkIds: [], server reconciles the orphan immediately.
  await devicePost('/computers/me/coding/claim', {
    projects: [{ key: 'app', label: 'App', binding: BINDING }],
    activeWorkIds: [],
  })
  const reconciled = await runCli(['coding', 'read', sOrphan, '--as', AGENT_ID])
  const reconciledData = JSON.parse(reconciled.text) as { standing: string; endReason: string | null; canRetry: boolean }
  assert.equal(reconciledData.standing, 'failed')
  assert.equal(reconciledData.endReason, 'cancelled')
  assert.equal(reconciledData.canRetry, true)

  // 2. Outdated daemon missing `coding.control` returns 409 for stop and kill while online.
  const lOld = await runCli(['coding', 'launch', ROOM_A, 'app', '--title', 'Old daemon job', '--as', AGENT_ID, '--', 'Hang'])
  const { id: sOld } = JSON.parse(lOld.text) as { id: string }
  const claimOld = await devicePost('/computers/me/coding/claim', {
    projects: [{ key: 'app', label: 'App', binding: BINDING }],
  })
  assert.ok(claimOld.body.work)
  await pool.query(
    `UPDATE computers
        SET host_info = '{"hostname":"old-mac.local","capabilities":["coding.work"],"restricted":false}'::jsonb
      WHERE id = $1`,
    [COMPUTER_ID],
  )
  const stopOld = await fetch(`${ownerBase}/api/coding/sessions/${sOld}/stop`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-company-id': COMPANY_ID },
    body: '{}',
  })
  assert.equal(stopOld.status, 409)
  assert.match(await stopOld.text(), /outdated daemon/i)

  const killOld = await fetch(`${ownerBase}/api/coding/sessions/${sOld}/kill`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-company-id': COMPANY_ID },
    body: JSON.stringify({ confirm: true }),
  })
  assert.equal(killOld.status, 409)
  assert.match(await killOld.text(), /outdated daemon/i)

  // 3. Offline BYOA host (>15m offline) is swept cleanly even when coding_max_runtime_sec is NULL.
  await pool.query(
    "UPDATE computers SET status = 'offline', last_seen_at = now() - interval '20 minutes' WHERE id = $1",
    [COMPUTER_ID],
  )
  await sweepCodingWork()
  const sweptOffline = await runCli(['coding', 'read', sOld, '--as', AGENT_ID])
  const sweptOfflineData = JSON.parse(sweptOffline.text) as { standing: string; endReason: string | null; exitReason: string | null }
  assert.equal(sweptOfflineData.standing, 'failed')
  assert.equal(sweptOfflineData.endReason, 'timeout')
  assert.match(sweptOfflineData.exitReason ?? '', /offline or revoked/i)

  // 4. Orphaned T3 running work (>1h) is swept cleanly, and closing an active T3 session fails closed if interrupt fails.
  const t3ServerId = randomUUID()
  const t3OrphanId = randomUUID()
  const t3ActiveId = randomUUID()
  const t3DoneId = randomUUID()
  await pool.query(
    `INSERT INTO coding_servers (id, company_id, label, url, sealed_token)
     VALUES ($1, $2, 'T3 Test', 'https://127.0.0.1:1/mcp', 'bad-token')`,
    [t3ServerId, COMPANY_ID],
  )
  await pool.query(
    `INSERT INTO coding_sessions
       (id, company_id, conversation_id, agent_id, server_id, project_key, title, standing, thread_id)
     VALUES
       ($1, $4, $5, $6, $7, 't3proj', 'Orphan T3', 'running', NULL),
       ($2, $4, $5, $6, $7, 't3proj', 'Active T3', 'running', 'thr-live-1'),
       ($3, $4, $5, $6, $7, 't3proj', 'Done T3', 'completed', 'thr-done-1')`,
    [t3OrphanId, t3ActiveId, t3DoneId, COMPANY_ID, ROOM_A, AGENT_ID, t3ServerId],
  )
  await pool.query(
    `INSERT INTO coding_work (id, session_id, operation, state, claimed_at)
     VALUES ($1, $2, '{"kind":"launch","prompt":"hi"}'::jsonb, 'running', now() - interval '2 hours')`,
    [randomUUID(), t3OrphanId],
  )
  await sweepCodingWork()
  const sweptT3 = await runCli(['coding', 'read', t3OrphanId, '--as', AGENT_ID])
  assert.equal((JSON.parse(sweptT3.text) as { standing: string }).standing, 'failed')
  assert.equal((JSON.parse(sweptT3.text) as { endReason: string | null }).endReason, 'timeout')

  // Closing an active T3 session fails closed with 502 when T3 interrupt fails (session remains running).
  const closeActiveT3 = await fetch(`${ownerBase}/api/coding/sessions/${t3ActiveId}/cancel`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-company-id': COMPANY_ID },
  })
  assert.equal(closeActiveT3.status, 502)
  const activeT3After = await runCli(['coding', 'read', t3ActiveId, '--as', AGENT_ID])
  assert.equal((JSON.parse(activeT3After.text) as { standing: string }).standing, 'running')

  // Closing an already-completed T3 session succeeds without requiring interrupt.
  const closeDoneT3 = await fetch(`${ownerBase}/api/coding/sessions/${t3DoneId}/cancel`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-company-id': COMPANY_ID },
  })
  assert.equal(closeDoneT3.status, 200)
  const doneT3After = await runCli(['coding', 'read', t3DoneId, '--as', AGENT_ID])
  assert.equal((JSON.parse(doneT3After.text) as { standing: string }).standing, 'closed')
})
