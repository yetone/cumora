import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import {
  CODING_COMMAND_MAX_CHARS, CODING_OUTPUT_MAX_CHARS, CODING_STDERR_MAX_CHARS,
  codingKeyFromRepoUrl, computeCodingElapsedMs, isCodingEndReason, isCodingStopMode,
  isValidCodingTimeoutSec, normalizeCodingRepoUrl,
} from '../../../shared/coding.js'
import { parseArgs } from '../agents/cli-parse.js'
import type { PublicAsk } from '../asks.js'

process.env.OPENAI_API_KEY ??= 'test-key'
const {
  buildCodingWakeBrief, buildComputerDiagnostics, codingApprovalOptions, codingRepoUrlBinding,
  connectCodingT3, decisionForCodingApproval, extractT3Telemetry, formatComputerDiagnostics,
  hasCodingTrust, isBlockedT3Ip, LIST_CODING_SESSIONS_SQL, normalizeCodingStanding,
  parseCodingCli, resolveT3Target, runCodingCli, safeCodingLink,
  sanitizeCodingCommandField, sanitizeCodingExitReasonField, sanitizeCodingLogField,
  SWEEP_IDLE_BYOA_SESSIONS_SQL,
} = await import('../coding.js')
const { OPEN_ASK_COUNTS_SQL, OPEN_QUESTION_ROWS, validateCodingApproval } = await import('../asks.js')
const { redis, sub } = await import('../redis.js')
const { codingSessionsChecksum } = await import('../db/migrations/0019-coding-sessions.js')
const { codingEphemeralAndNetworkChecksum } = await import('../db/migrations/0020-coding-ephemeral-and-network.js')
const { codingSessionTelemetryChecksum } = await import('../db/migrations/0021-coding-session-telemetry.js')
const { codingSessionControlChecksum } = await import('../db/migrations/0022-coding-session-control.js')
const { SCHEMA_MIGRATIONS } = await import('../db/migrations/manifest.js')

after(() => { redis.disconnect(); sub.disconnect() })

test('T3 MCP initializes, calls tools with JSON or SSE replies, and closes the session', async () => {
  const calls: string[] = []
  let callNum = 0
  const mocked: typeof fetch = async (_url, init) => {
    const headers = new Headers(init?.headers)
    assert.equal(headers.get('authorization'), 'Bearer test-t3-token')
    assert.equal(init?.redirect, 'error')
    if (init?.method === 'DELETE') {
      calls.push('DELETE')
      assert.equal(headers.get('mcp-session-id'), 'session')
      return new Response(null, { status: 204 })
    }
    const rpc = JSON.parse(String(init?.body))
    calls.push(rpc.method)
    if (rpc.method === 'initialize') {
      assert.equal(rpc.params.protocolVersion, '2025-06-18')
      return Response.json({ jsonrpc: '2.0', id: rpc.id, result: {} }, { headers: { 'mcp-session-id': 'session' } })
    }
    assert.equal(headers.get('mcp-session-id'), 'session')
    if (rpc.method === 'notifications/initialized') return new Response(null, { status: 202 })
    callNum++
    if (callNum === 1) {
      return Response.json({ jsonrpc: '2.0', id: rpc.id, result: { structuredContent: { status: 'running' } } })
    }
    // Second tool call verifies Streamable HTTP text/event-stream support.
    const sse = `event: message\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: rpc.id, result: { structuredContent: { status: 'completed' } } })}\n\n`
    return new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })
  }
  const rpc = await connectCodingT3('https://t3.example.invalid/mcp', 'test-t3-token', mocked)
  assert.deepEqual(await rpc.call('t3_thread_read', { threadId: 'thread' }), { status: 'running' })
  assert.deepEqual(await rpc.call('t3_thread_read', { threadId: 'thread' }), { status: 'completed' })
  await rpc.close()
  assert.deepEqual(calls, ['initialize', 'notifications/initialized', 'tools/call', 'tools/call', 'DELETE'])
})

test('T3 SSRF filter allows Tailscale CGNAT and public IPs while blocking metadata, loopback, quad100, and IPv4-mapped IPv6', async () => {
  // Allowed: Tailscale node IP, RFC1918 (admin-gated), public IP
  assert.equal(isBlockedT3Ip('100.64.12.34'), false)
  assert.equal(isBlockedT3Ip('10.0.0.8'), false)
  assert.equal(isBlockedT3Ip('198.51.100.10'), false)
  // Blocked: loopback, unspecified, link-local / cloud metadata, Tailscale quad100, Alibaba metadata, Azure wireserver, EKS Pod Identity, IPv4-mapped loopback
  for (const blocked of [
    '0.0.0.0', '127.0.0.1', '169.254.169.254', '100.100.100.100', '100.100.100.200',
    '168.63.129.16', '224.0.0.1', '240.0.0.1', '::1', 'fe80::1', 'fd00:ec2::254', 'fd00:ec2::23',
    '64:ff9b::127.0.0.1', '::ffff:127.0.0.1', '::ffff:169.254.169.254', '::ffff:7f00:0001',
  ]) {
    assert.equal(isBlockedT3Ip(blocked), true, `expected ${blocked} to be blocked`)
  }
  await assert.rejects(
    resolveT3Target('https://t3.ts.net/mcp', async () => [
      { address: '100.64.12.34', family: 4 },
      { address: '169.254.169.254', family: 4 },
    ]),
    /blocked network address/,
  )
  const resolved = await resolveT3Target('https://t3.ts.net/mcp', async () => [{ address: '100.64.12.34', family: 4 }])
  assert.equal(resolved.address, '100.64.12.34')
})

test('T3 standing normalization preserves blockers and terminal failure outcomes even when settled', () => {
  assert.equal(normalizeCodingStanding('running', 1), 'waiting')
  assert.equal(normalizeCodingStanding('preparing'), 'queued')
  assert.equal(normalizeCodingStanding('running', 0, true), 'running')
  assert.equal(normalizeCodingStanding('completed'), 'completed')
  assert.equal(normalizeCodingStanding('completed', 0, true), 'closed')
  assert.equal(normalizeCodingStanding('rolled_back'), 'failed')
  assert.equal(normalizeCodingStanding('failed', 0, true), 'failed')
  assert.throws(() => normalizeCodingStanding(undefined), /unknown T3/)
})

test('coding CLI validates engines, publication actions, unknown flags, control chars, and literal prompts', () => {
  assert.deepEqual(parseCodingCli(parseArgs(['launch', 'room', 'repo', '--title', 'Work', '--', 'literal\\n--flag'])), {
    command: 'launch',
    target: 'room',
    options: { title: 'Work', project: 'repo', prompt: 'literal\\n--flag', engine: undefined, server: undefined },
  })
  assert.deepEqual(parseCodingCli(parseArgs(['publish', 'session', 'delete_branch'])), {
    command: 'publish', target: 'session', action: 'delete_branch',
  })
  assert.throws(() => parseCodingCli(parseArgs(['publish', 'session', 'merge'])), { status: 400 })
  assert.throws(() => parseCodingCli(parseArgs(['launch', 'room', 'repo', '--engine', 'grok', '--', 'prompt'])), { status: 400 })
  assert.throws(() => parseCodingCli(parseArgs(['launch', 'room', 'repo', '--title', 'Work', '--branch', 'main', '--', 'prompt'])), { status: 400 })
  assert.throws(() => parseCodingCli(parseArgs(['launch', 'room', 'repo', '--title', 'Line1\nLine2', '--', 'prompt'])), { status: 400 })
})

test('coding approval option indices are invariant across actions and never trust branch deletion', () => {
  assert.deepEqual(codingApprovalOptions('push'), ['Approve', 'Reject', 'Approve & always trust push/PR'])
  assert.deepEqual(codingApprovalOptions('pr'), ['Approve', 'Reject', 'Approve & always trust push/PR'])
  assert.deepEqual(codingApprovalOptions('delete_branch'), ['Approve', 'Reject'])

  assert.equal(decisionForCodingApproval('push', 0), 'approve')
  assert.equal(decisionForCodingApproval('push', 1), 'reject')
  assert.equal(decisionForCodingApproval('push', 2), 'approve_and_trust')
  assert.equal(decisionForCodingApproval('pr', 2), 'approve_and_trust')
  assert.equal(decisionForCodingApproval('delete_branch', 0), 'approve')
  assert.equal(decisionForCodingApproval('delete_branch', 1), 'reject')
  assert.equal(decisionForCodingApproval('delete_branch', 2), null)
  assert.equal(decisionForCodingApproval('push', 3), null)

  const ask: PublicAsk = {
    messageId: 'ask', conversationId: 'room', agentId: 'agent', kind: 'choice', coding: true,
    question: 'Push?', options: codingApprovalOptions('push'), createdAt: '', answer: null, dismissed: null, takenAt: null, rev: 0,
  }
  assert.throws(() => validateCodingApproval('member', ask, { option: 0 }), { status: 403 })
  assert.throws(() => validateCodingApproval(undefined, ask, { option: 0 }), { status: 403 })
  assert.throws(() => validateCodingApproval('admin', ask, { text: 'Approve' }), { status: 400 })
  assert.throws(() => validateCodingApproval('owner', ask, { option: 3 }), { status: 400 })
  assert.throws(() => validateCodingApproval('owner', { ...ask, dismissed: { by: 'owner', at: '', reason: null } }, { option: 0 }), { status: 409 })
  validateCodingApproval('owner', ask, { option: 0 })
  validateCodingApproval('admin', ask, { option: 1, text: null })
  validateCodingApproval('owner', ask, { option: 2 })

  assert.equal(hasCodingTrust('push', true), true)
  assert.equal(hasCodingTrust('pr', false), false)
  assert.equal(hasCodingTrust('delete_branch', true), false)
  assert.equal(safeCodingLink('https://github.com/org/repo/pull/1'), 'https://github.com/org/repo/pull/1')
  assert.equal(safeCodingLink('https://t3.ts.net/t/1', 'https://t3.ts.net'), 'https://t3.ts.net/t/1')
  assert.equal(safeCodingLink('https://evil.example/t/1', 'https://t3.ts.net'), null)
  assert.equal(safeCodingLink('t3code://thread/123'), 't3code://thread/123')
  assert.equal(safeCodingLink('t3code://thread/123\nbad'), null)

  assert.match(OPEN_QUESTION_ROWS, /NOT EXISTS \(SELECT 1 FROM coding_publish_requests/)
  assert.match(OPEN_ASK_COUNTS_SQL, /COUNT\(\*\) FILTER \(WHERE a\.kind IN .*coding_publish_requests/)
  assert.match(LIST_CODING_SESSIONS_SQL, /AND standing <> 'closed'/)
  assert.match(SWEEP_IDLE_BYOA_SESSIONS_SQL, /s\.computer_id IS NOT NULL/)
  assert.match(SWEEP_IDLE_BYOA_SESSIONS_SQL, /s\.standing IN \('completed', 'failed'\)/)
  assert.match(SWEEP_IDLE_BYOA_SESSIONS_SQL, /interval '24 hours'/)
  assert.doesNotMatch(SWEEP_IDLE_BYOA_SESSIONS_SQL, /s\.repo_url IS NOT NULL/)
  assert.equal(codingSessionsChecksum(), SCHEMA_MIGRATIONS[18]?.checksum)
  assert.equal(codingEphemeralAndNetworkChecksum(), SCHEMA_MIGRATIONS[19]?.checksum)
  assert.equal(codingSessionTelemetryChecksum(), SCHEMA_MIGRATIONS[20]?.checksum)
  assert.equal(codingSessionControlChecksum(), SCHEMA_MIGRATIONS[21]?.checksum)
})

test('coding CLI control commands require explicit confirmation for force kill and validate timeouts/end reasons', async () => {
  assert.deepEqual(parseCodingCli(parseArgs(['stop', 'sess-1'])), { command: 'stop', target: 'sess-1' })
  assert.deepEqual(parseCodingCli(parseArgs(['cancel', 'sess-1'])), { command: 'cancel', target: 'sess-1' })
  assert.deepEqual(parseCodingCli(parseArgs(['retry', 'sess-1'])), { command: 'retry', target: 'sess-1' })
  assert.deepEqual(parseCodingCli(parseArgs(['kill', 'sess-1', '--confirm'])), {
    command: 'kill', target: 'sess-1', confirm: true,
  })
  assert.throws(
    () => parseCodingCli(parseArgs(['kill', 'sess-1'])),
    (err: Error & { status?: number }) => err.status === 400 && /cumora coding stop sess-1/.test(err.message) && /--confirm/.test(err.message),
  )
  assert.throws(
    () => parseCodingCli(parseArgs(['kill', 'sess-1', '--confirm', 'false'])),
    { status: 400 },
  )
  assert.throws(() => parseCodingCli(parseArgs(['stop', 'sess-1', '--confirm'])), { status: 400 })

  for (const reason of ['graceful_stop', 'force_kill', 'timeout', 'cancelled']) {
    assert.equal(isCodingEndReason(reason), true)
  }
  assert.equal(isCodingEndReason('unknown'), false)
  assert.equal(isCodingStopMode('graceful'), true)
  assert.equal(isCodingStopMode('force'), true)
  assert.equal(isCodingStopMode('hard'), false)

  assert.equal(isValidCodingTimeoutSec(null), true)
  assert.equal(isValidCodingTimeoutSec(60), true)
  assert.equal(isValidCodingTimeoutSec(2700), true)
  assert.equal(isValidCodingTimeoutSec(86400), true)
  for (const bad of [0, 59, 86401, -10, 120.5, Number.NaN, '300', undefined]) {
    assert.equal(isValidCodingTimeoutSec(bad), false, `expected ${String(bad)} to be rejected`)
  }

  const help = await runCodingCli(parseArgs(['help']), { companyId: 'co', agentId: 'a' })
  assert.match(help.text ?? '', /cumora coding stop <session>/)
  assert.match(help.text ?? '', /cumora coding kill <session> --confirm/)
  assert.match(help.text ?? '', /cumora coding cancel <session>/)
  assert.match(help.text ?? '', /cumora coding retry <session>/)
})

test('HTTPS git URL validation canonicalizes clean repos and rejects unsafe inputs', () => {
  assert.equal(normalizeCodingRepoUrl('https://github.com/kargnas/skills.git/'), 'https://github.com/kargnas/skills')
  assert.equal(normalizeCodingRepoUrl('https://GitHub.com/Kargnas/Skills'), 'https://github.com/kargnas/skills')
  assert.equal(normalizeCodingRepoUrl('https://gitlab.com/Org/Sub/Repo.git'), 'https://gitlab.com/Org/Sub/Repo')
  assert.equal(codingKeyFromRepoUrl('https://github.com/kargnas/skills'), 'kargnas-skills')
  assert.equal(codingRepoUrlBinding('https://github.com/kargnas/skills').length, 64)

  for (const bad of [
    'http://github.com/kargnas/skills',
    'file:///Users/me/repo',
    'ssh://git@github.com/kargnas/skills',
    'https://user:pass@github.com/kargnas/skills',
    'https://github.com/kargnas/skills/tree/main',
    'https://github.com/kargnas',
    'https://localhost/kargnas/skills',
    'https://127.0.0.1/kargnas/skills',
    'https://169.254.169.254/a/b',
    'https://github.com/kargnas/../secret',
    'https://github.com/-bad/repo',
    'https://github.com/kargnas/skills?foo=1',
    'https://gitlab.com/org.git/sub/repo',
  ]) {
    assert.equal(normalizeCodingRepoUrl(bad), null, `expected ${bad} to be rejected`)
  }

  const parsed = parseCodingCli(parseArgs([
    'launch', 'room-1', 'https://github.com/kargnas/skills', '--title', 'Fix skill', '--', 'Update README',
  ]))
  assert.equal(parsed.command, 'launch')
  assert.equal(parsed.options.project, 'https://github.com/kargnas/skills')
})

test('coding wake and reminder prompts follow guardrails for secrets, quiet runs, and resting decisions', async () => {
  const quiet = buildCodingWakeBrief('running_quiet', 'room-1', [{ id: 's1', standing: 'running', backend: 'byoa' }])
  assert.match(quiet.title, /still running/i)
  assert.match(quiet.body, /Do not cancel, restart, or report a session just because it is quiet/)
  assert.match(quiet.body, /cumora coding list room-1/)

  const waiting = buildCodingWakeBrief('change', 'room-1', [{ id: 's1', standing: 'waiting', backend: 't3' }])
  assert.match(waiting.body, /Never answer with a secret or a credential/)
  assert.match(waiting.body, /Coding tab/)

  const waitingAgain = buildCodingWakeBrief('waiting_again', 'room-1', [{ id: 's1', standing: 'waiting', backend: 't3' }])
  assert.match(waitingAgain.title, /still wait/i)
  assert.match(waitingAgain.body, /Never answer with a secret or a credential/)

  const undecided = buildCodingWakeBrief('undecided', 'room-1', [
    { id: 's1', standing: 'completed', backend: 'byoa' },
    { id: 's2', standing: 'failed', backend: 't3' },
  ])
  assert.match(undecided.body, /2 coding sessions came to rest/)
  assert.match(undecided.body, /cumora coding publish/)
  assert.match(undecided.body, /cumora coding cleanup/)
  assert.match(undecided.body, /every 6 hours/)

  const completed = buildCodingWakeBrief('change', 'room-1', [{ id: 's1', standing: 'completed', backend: 'byoa' }])
  assert.match(completed.body, /cumora coding read s1/)
  assert.match(completed.body, /cumora coding send/)

  const failed = buildCodingWakeBrief('change', 'room-1', [{ id: 's1', standing: 'failed', backend: 'byoa' }])
  assert.match(failed.body, /check `detail` and `computer`/)
  assert.match(failed.body, /internet\/compatibility mode, and GitHub auth status/)

  const diag = buildComputerDiagnostics({
    name: 'mbp-test.local',
    status: 'online',
    network_enabled: true,
    network_active: false,
    unsandboxed_enabled: false,
    unsandboxed_active: false,
    host_info: {
      githubAuth: {
        state: 'invalid',
        login: 'kargnas',
        source: 'host_gh',
        error: 'token invalid',
        checkedAt: '2026-12-20T10:00:00.000Z',
      },
    },
  })
  assert.equal(diag.internetEnabled, true)
  assert.equal(diag.internetActive, false)
  assert.equal(diag.githubAuth.state, 'invalid')
  const formatted = formatComputerDiagnostics(diag)
  assert.match(formatted, /internet=off \(pending on\)/)
  assert.match(formatted, /compatibility_mode=off/)
  assert.match(formatted, /github_auth=invalid \(@kargnas via host_gh: token invalid\)/)

  const help = await runCodingCli(parseArgs(['help']), { companyId: 'co', agentId: 'a' })
  assert.equal(help.ok, true)
  assert.match(help.text ?? '', /Coding Machines/)
  assert.match(help.text ?? '', /cumora coding projects <room>/)
  assert.match(help.text ?? '', /https:\/\/github\.com\/owner\/repo/)
})

test('coding telemetry sanitizers mask secrets, keep output tails bounded, compute elapsed time, and parse T3 telemetry', () => {
  const secretCmd = 'curl -H "Authorization: Bearer superSecretToken12345" https://user:pass@api.example/x --token=sk-abcdefghijklmnopqrstuv'
  const cleanCmd = sanitizeCodingCommandField(`${secretCmd}\nsecond-line`)
  assert.ok(cleanCmd)
  assert.ok(!cleanCmd.includes('superSecretToken12345'))
  assert.ok(!cleanCmd.includes('user:pass'))
  assert.ok(!cleanCmd.includes('sk-abcdefghijklmnopqrstuv'))
  assert.ok(!cleanCmd.includes('\n'))
  assert.ok(cleanCmd.includes('[redacted]'))

  const longCmd = sanitizeCodingCommandField('x'.repeat(CODING_COMMAND_MAX_CHARS + 200))
  assert.equal(longCmd?.length, CODING_COMMAND_MAX_CHARS)

  const longOut = sanitizeCodingLogField(`${'a'.repeat(CODING_OUTPUT_MAX_CHARS + 500)}TAIL_MARKER`, CODING_OUTPUT_MAX_CHARS)
  assert.equal(longOut?.length, CODING_OUTPUT_MAX_CHARS)
  assert.ok(longOut?.endsWith('TAIL_MARKER'))

  const secretErr = sanitizeCodingLogField('fatal: token ghp_123456789012345678901234 failed\npassword=mySecretValue', CODING_STDERR_MAX_CHARS)
  assert.ok(secretErr && !secretErr.includes('ghp_123456789012345678901234') && !secretErr.includes('mySecretValue'))

  const cleanExit = sanitizeCodingExitReasonField('Exited with code 1\nBearer verySecretBearer9999')
  assert.ok(cleanExit && !cleanExit.includes('verySecretBearer9999') && !cleanExit.includes('\n'))

  // Elapsed time semantics across running, queued, and terminal states.
  const now = Date.parse('2026-12-21T01:10:00.000Z')
  assert.equal(
    computeCodingElapsedMs({
      standing: 'running',
      startedAt: '2026-12-21T01:00:00.000Z',
      finishedAt: null,
      updatedAt: '2026-12-21T01:00:00.000Z',
    }, now),
    600_000,
  )
  assert.equal(
    computeCodingElapsedMs({
      standing: 'queued',
      startedAt: null,
      finishedAt: null,
      updatedAt: '2026-12-21T01:05:00.000Z',
    }, now),
    300_000,
  )
  assert.equal(
    computeCodingElapsedMs({
      standing: 'failed',
      startedAt: '2026-12-21T01:00:00.000Z',
      finishedAt: '2026-12-21T01:02:30.000Z',
      updatedAt: '2026-12-21T01:02:30.000Z',
    }, now),
    150_000,
  )

  const t3 = extractT3Telemetry(
    {
      threadId: 'th-1',
      status: 'failed',
      createdAt: '2026-12-21T00:00:00.000Z',
      updatedAt: '2026-12-21T00:04:00.000Z',
    },
    [
      { type: 'command_execution', title: 'npm test --token sk-1234567890abcdef1234', text: 'FAIL auth.test.ts', updatedAt: '2026-12-21T00:04:30.000Z' },
      { type: 'error', text: 'Auth failed with Bearer secretTokenValue99', updatedAt: '2026-12-21T00:05:00.000Z' },
    ],
    'failed',
    'failed',
  )
  assert.equal(t3.lastActivityAt, '2026-12-21T00:05:00.000Z')
  assert.ok(t3.command?.startsWith('npm test') && !t3.command.includes('sk-1234567890abcdef1234'))
  assert.match(t3.recentOutput ?? '', /FAIL auth\.test\.ts/)
  assert.equal(t3.exitReason, 'T3 thread failed')
  assert.ok(t3.stderr && !t3.stderr.includes('secretTokenValue99') && t3.stderr.includes('[redacted]'))
})
