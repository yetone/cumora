import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from 'node:crypto'
import { lookup as dnsLookup } from 'node:dns/promises'
import https from 'node:https'
import { BlockList, isIP } from 'node:net'
import type { Request, Response, Router } from 'express'
import type { PoolClient } from 'pg'
import {
  CODING_COMMAND_MAX_CHARS, CODING_EXIT_REASON_MAX_CHARS,
  CODING_OUTPUT_MAX_CHARS, CODING_PUBLISH_ACTIONS, CODING_STDERR_MAX_CHARS,
  codingEngine, codingKeyFromRepoUrl, codingProjects, codingSha, computeCodingElapsedMs,
  isCodingEndReason, normalizeCodingRepoUrl, normalizeCodingSingleLine, truncateCodingTail,
  type CodingControlDirective, type CodingEndReason, type CodingOperation, type CodingPublishAction,
  type CodingSession, type CodingStanding, type CodingStopMode, type CodingWork,
  type CodingWorkProgress, type CodingWorkResult, type CodingWorkSummary,
} from '../../shared/coding.js'
import { sanitizeGithubAuthStatus, type ComputerGithubAuthStatus } from '../../shared/github-auth.js'
import { computerSupportsCapability, sanitizeHostInfo } from '../../shared/host-info.js'
import { joinBodyArgs, type ParsedArgs } from './agents/cli-parse.js'
import type { CliResult } from './agents/cli-result.js'
import { deliverCodingControl, deliverCodingWork } from './agents/computer/control-bus.js'
import { sanitizeDetectedEngines } from './agents/computer/registry.js'
import { wakeAgent } from './agents/scheduler.js'
import { stripLoneSurrogates } from './agents/text-safety.js'
import { createAsk, type PublicAsk } from './asks.js'
import type { AuthedRequest } from './auth.js'
import { pool } from './db/pool.js'
import { DEV_AGENT_RUNTIME_SECRET, env } from './env.js'
import { afterTextMessageCommitted, HttpError, insertTextMessage, lockAuthorAndRoom } from './messages.js'
import { enqueueBroadcast, withOutboxTransaction } from './realtime-outbox.js'
import { redact } from './redact.js'
import { CH_CODING, CH_MESSAGE_NEW } from './redis.js'

const PROTOCOL = '2025-06-18'
const MAX_ROOM_ACTIVE_SESSIONS = 20
const MAX_COMPANY_ACTIVE_SESSIONS = 100
const MAX_COMPUTER_CONCURRENT_TURNS = 8
const FORCE_KILL_SWEEP_GRACE_SEC = 15
const RETRYABLE_WORK_KINDS = new Set<CodingOperation['kind']>(['launch', 'send', 'cleanup'])
/** Reminder cadences of the coding poller: quiet running
 *  check at 30m; undecided resting sessions at 30m -> 3h -> every 6h; waiting
 *  approvals/questions at 3h -> every 6h (bounded to 7 days). */
export const CODING_RUNNING_REMINDER_MS = 30 * 60_000
export const CODING_REST_REMIND_FIRST_MS = 30 * 60_000
export const CODING_REST_REMIND_SECOND_MS = 3 * 60 * 60_000
export const CODING_WAITING_REMIND_FIRST_MS = 3 * 60 * 60_000
export const CODING_REMIND_AGAIN_MS = 6 * 60 * 60_000
const CODING_DECIDE =
  `decide it: send another turn with \`cumora coding send\`, publish with \`cumora coding publish <session> <push|pr|delete_branch>\`, ` +
  `or clean up and close with \`cumora coding cleanup\` once reported (it comes up again every ${CODING_REMIND_AGAIN_MS / 3_600_000} hours until closed).`
const WORKER_BRIEF = 'Make and verify local changes in this worktree. Return a brief result with checks and any blockers.'
const CODING_USAGE = [
  'Coding Machines — delegate coding sessions to isolated Claude/Codex worktrees on your Cumora computer or a connected T3 Code server.',
  '',
  'cumora coding projects <room>',
  'cumora coding launch <room> <project-or-https-repo-url> --title <title> [--engine claude|codex] [--server <id>] -- <prompt>',
  'cumora coding list <room>',
  'cumora coding read <session>',
  'cumora coding send <session> -- <prompt>',
  'cumora coding stop <session>',
  'cumora coding kill <session> --confirm',
  'cumora coding cancel <session>',
  'cumora coding retry <session>',
  'cumora coding publish <session> <push|pr|delete_branch>',
  'cumora coding cleanup <session>',
  '',
  'You can pass either a pre-registered project key OR any HTTPS Git repository URL (for example https://github.com/owner/repo) directly to `launch`. URL repositories are cached as bare clones under `~/.cumora/coding-repos/<host>/<owner>/<repo>.git` for incremental `git fetch` reuse while each session runs in its own worktree; push/PR/delete_branch still require owner/admin approval, and `cleanup` (or 24h idle auto-cleanup) immediately removes the worktree and local branch while keeping the bare cache (unused caches are GCed after 7 days or when total cache exceeds 2 GB).',
].join('\n')

export function codingRepoUrlBinding(canonicalRepoUrl: string): string {
  return createHash('sha256').update(`repo-url\0${canonicalRepoUrl}`).digest('hex')
}

type Agent = { companyId: string; agentId: string }
type SessionControlCaller =
  | { kind: 'agent'; companyId: string; agentId: string }
  | { kind: 'admin'; companyId: string; userId: string }
type Server = { id: string; company_id: string; url: string; sealed_token: string; label: string }
type Session = {
  id: string; company_id: string; conversation_id: string; agent_id: string
  computer_id: string | null; server_id: string | null; project_key: string; project_binding: string | null
  repo_url: string | null
  title: string; engine: CodingWork['engine'] | null; standing: CodingStanding
  end_reason: CodingEndReason | null
  branch: string | null; head_sha: string | null; resume_id: string | null; thread_id: string | null
  detail: string | null; link: string | null
  started_at: Date | null; finished_at: Date | null; last_activity_at: Date | null
  current_command: string | null; recent_output: string | null; exit_reason: string | null; stderr: string | null
  version: string; updated_at: Date
}
type Work = {
  id: string; operation: CodingOperation; publish_id: string | null; state: 'queued' | 'running' | 'completed' | 'failed'
  cancel_mode: CodingStopMode | null; cancel_requested_at: Date | null; claimed_at: Date | null; created_at: Date
}
type T3Thread = {
  threadId: string
  status?: string
  settledAt?: string | null
  branch?: string | null
  pendingRequestCount?: number
  createdAt?: string | null
  updatedAt?: string | null
}
type T3ReadItem = {
  type?: string
  title?: string | null
  text?: string | null
  updatedAt?: string | null
}

export type CodingApprovalDecision = 'approve' | 'reject' | 'approve_and_trust'

/** The option that rejects, on every coding approval card. */
export const CODING_APPROVAL_REJECT = 1

/** Fixed option index contract across all coding approval cards:
 *  0 = Approve once, 1 = Reject, 2 = Approve & trust future push/PR (never delete_branch).
 *  Keeping 0/1 identical across every card prevents index-shift accidents on delete_branch. */
export function decisionForCodingApproval(
  action: CodingPublishAction,
  option: number,
): CodingApprovalDecision | null {
  if (!Number.isInteger(option)) return null
  if (option === 0) return 'approve'
  if (option === CODING_APPROVAL_REJECT) return 'reject'
  if (option === 2 && action !== 'delete_branch') return 'approve_and_trust'
  return null
}

export function codingApprovalOptions(action: CodingPublishAction): string[] {
  return action === 'delete_branch'
    ? ['Approve', 'Reject']
    : ['Approve', 'Reject', 'Approve & always trust push/PR']
}

export const hasCodingTrust = (action: CodingPublishAction, trust: boolean) => action !== 'delete_branch' && trust

// Option 3B SSRF blocklist: permits operator-configured Tailscale CGNAT (100.64.0.0/10)
// and RFC1918 endpoints (strictly gated to instance `users.is_admin`) while blocking
// loopback, unspecified, link-local, cloud metadata, Tailscale quad100, Azure wireserver,
// AWS EC2/EKS IPv6 metadata, NAT64, and multicast/reserved ranges.
const blockedT3Ipv4 = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['100.100.100.100', 32],
  ['100.100.100.200', 32],
  ['168.63.129.16', 32],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) {
  blockedT3Ipv4.addSubnet(network, prefix, 'ipv4')
}

const blockedT3Ipv6 = new BlockList()
for (const [network, prefix] of [
  ['::', 96],
  ['::1', 128],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
  ['fd00:ec2::', 32],
] as const) {
  blockedT3Ipv6.addSubnet(network, prefix, 'ipv6')
}

function extractMappedIpv4(ip: string): string | null {
  const lower = ip.toLowerCase()
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower)
  if (dotted && isIP(dotted[1]) === 4) return dotted[1]
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower)
  if (hex) {
    const hi = parseInt(hex[1], 16)
    const lo = parseInt(hex[2], 16)
    return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`
  }
  return null
}

export function isBlockedT3Ip(rawIp: string): boolean {
  const ip = rawIp.replace(/%.*$/, '').trim()
  const family = isIP(ip)
  if (family === 4) return blockedT3Ipv4.check(ip, 'ipv4')
  if (family === 6) {
    const mapped = extractMappedIpv4(ip)
    if (mapped) return blockedT3Ipv4.check(mapped, 'ipv4')
    return blockedT3Ipv6.check(ip, 'ipv6')
  }
  return true
}

export async function resolveT3Target(
  rawUrl: string,
  lookup: (hostname: string) => Promise<Array<{ address: string; family: number }>> = (h) => dnsLookup(h, { all: true, verbatim: true }),
): Promise<{ url: URL; address: string; family: number }> {
  let url: URL
  try { url = new URL(rawUrl) } catch { throw new HttpError(400, 'invalid T3 server URL') }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new HttpError(400, 'use an HTTPS T3 MCP URL without embedded credentials')
  }
  const host = url.hostname.replace(/^\[|\]$/g, '')
  if (!host || host.toLowerCase() === 'localhost' || host.toLowerCase().endsWith('.localhost')) {
    throw new HttpError(400, 'T3 server host is not permitted')
  }
  const literalFamily = isIP(host)
  const resolved = literalFamily
    ? [{ address: host, family: literalFamily }]
    : await lookup(host).catch(() => [])
  if (!resolved.length) throw new HttpError(400, 'T3 server hostname could not be resolved')
  // Check EVERY returned DNS record so a dual-record response cannot sneak a blocked IP in.
  for (const record of resolved) {
    if (isBlockedT3Ip(record.address)) throw new HttpError(400, 'T3 server resolved to a blocked network address')
  }
  return { url, address: resolved[0].address, family: resolved[0].family }
}

interface CodingBackend {
  projects(): Promise<Array<{ key: string; label: string }>>
  launch(projectId: string, title: string, prompt: string, id: string): Promise<{ threadId: string; link?: string }>
  send(threadId: string, prompt: string, id: string): Promise<void>
  interrupt(threadId: string): Promise<void>
  read(threadId: string, projectId?: string): Promise<{
    standing: CodingStanding
    branch?: string | null
    detail: string | null
    command?: string | null
    recentOutput?: string | null
    exitReason?: string | null
    stderr?: string | null
    startedAt?: string | null
    lastActivityAt?: string | null
  }>
}

function lineField(value: unknown, max: number, name: string): string {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\x00-\x1f\x7f]/.test(value)) {
    throw new HttpError(400, `${name} must be a single line of 1–${max} characters`)
  }
  return stripLoneSurrogates(value.trim())
}

function promptText(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 16_000 || value.includes('\0')) {
    throw new HttpError(400, 'prompt must be 1–16000 characters')
  }
  return stripLoneSurrogates(value.trim())
}

const publishAction = (value: unknown): value is CodingPublishAction =>
  CODING_PUBLISH_ACTIONS.some((action) => action === value)

function sealingKey(): Buffer {
  if (env.AGENT_RUNTIME_SECRET === DEV_AGENT_RUNTIME_SECRET) {
    throw new HttpError(503, 'T3 coding configuration is disabled')
  }
  return createHmac('sha256', env.AGENT_RUNTIME_SECRET).update('cumora:coding-server-token').digest()
}

function sealToken(value: string, server: Pick<Server, 'company_id' | 'id' | 'url'>): string {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', sealingKey(), nonce)
  cipher.setAAD(Buffer.from(JSON.stringify([server.company_id, server.id, server.url])))
  const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  return Buffer.concat([nonce, cipher.getAuthTag(), ciphertext]).toString('base64')
}

function openToken(server: Server): string {
  const sealed = Buffer.from(server.sealed_token, 'base64')
  if (sealed.length < 29) throw new Error('corrupt sealed T3 token')
  const decipher = createDecipheriv('aes-256-gcm', sealingKey(), sealed.subarray(0, 12))
  decipher.setAAD(Buffer.from(JSON.stringify([server.company_id, server.id, server.url])))
  decipher.setAuthTag(sealed.subarray(12, 28))
  return Buffer.concat([decipher.update(sealed.subarray(28)), decipher.final()]).toString('utf8')
}

interface HttpReply {
  status: number
  headers: Headers
  text: () => Promise<string>
  cancel: () => Promise<void>
}

async function pinnedHttpsRequest(
  rawUrl: string,
  init: { method: 'POST' | 'DELETE'; headers: Record<string, string>; body?: string; timeoutMs: number },
): Promise<HttpReply> {
  const { url, address, family } = await resolveT3Target(rawUrl)
  const servername = url.hostname.replace(/^\[|\]$/g, '')
  return new Promise((resolvePromise, rejectPromise) => {
    const req = https.request({
      protocol: 'https:',
      hostname: servername,
      port: url.port ? Number(url.port) : 443,
      path: `${url.pathname}${url.search}`,
      method: init.method,
      headers: init.headers,
      servername: isIP(servername) ? undefined : servername,
      // Pin DNS to the validated IP on every connection to prevent DNS rebinding.
      lookup: (_host, _opts, cb) => cb(null, address, family),
      timeout: init.timeoutMs,
    }, (res) => {
      const status = res.statusCode ?? 0
      const headers = new Headers()
      for (const [k, v] of Object.entries(res.headers)) {
        if (Array.isArray(v)) headers.set(k, v.join(', '))
        else if (typeof v === 'string') headers.set(k, v)
      }
      // Never follow redirects to avoid second-hop SSRF.
      if (status >= 300 && status < 400) {
        res.destroy()
        rejectPromise(new Error(`T3 server redirected (${status}); redirects are forbidden`))
        return
      }
      resolvePromise({
        status,
        headers,
        cancel: async () => { res.destroy() },
        text: () => new Promise<string>((resText, rejText) => {
          const chunks: Buffer[] = []
          let bytes = 0
          res.on('data', (chunk: Buffer) => {
            bytes += chunk.byteLength
            if (bytes > 1024 * 1024) {
              res.destroy()
              rejText(new Error('T3 reply exceeded 1 MiB'))
              return
            }
            chunks.push(chunk)
          })
          res.once('end', () => resText(Buffer.concat(chunks, bytes).toString('utf8')))
          res.once('error', rejText)
        }),
      })
    })
    req.once('timeout', () => { req.destroy(new Error('T3 request timed out')) })
    req.once('error', rejectPromise)
    if (init.body !== undefined) req.write(init.body)
    req.end()
  })
}

async function fetchAdapter(fetcher: typeof fetch, rawUrl: string, init: {
  method: 'POST' | 'DELETE'; headers: Record<string, string>; body?: string; timeoutMs: number
}): Promise<HttpReply> {
  const result = await fetcher(rawUrl, {
    method: init.method,
    redirect: 'error',
    signal: AbortSignal.timeout(init.timeoutMs),
    headers: init.headers,
    body: init.body,
  })
  return {
    status: result.status,
    headers: result.headers,
    cancel: async () => { await result.body?.cancel() },
    text: async () => {
      const reader = result.body?.getReader()
      if (!reader) return ''
      const chunks: Uint8Array[] = []
      let bytes = 0
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (bytes > 1024 * 1024) {
          await reader.cancel()
          throw new Error('T3 reply exceeded 1 MiB')
        }
        chunks.push(value)
      }
      return Buffer.concat(chunks, bytes).toString('utf8')
    },
  }
}

function parseRpcFromSse(raw: string, requestId: number): { id?: unknown; result?: unknown; error?: unknown } | null {
  const events = raw.replaceAll('\r\n', '\n').split('\n\n')
  for (const block of events) {
    const data = block
      .split('\n')
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n')
    if (!data) continue
    try {
      const parsed = JSON.parse(data) as { id?: unknown; result?: unknown; error?: unknown }
      if (parsed?.id === requestId) return parsed
    } catch { /* ignore non-JSON SSE keepalives */ }
  }
  return null
}

export async function connectCodingT3(url: string, token: string, fetcher?: typeof fetch) {
  if (!/^[\x21-\x7e]{1,8192}$/.test(token)) throw new Error('invalid T3 token')
  let id = 0
  let session: string | null = null
  const sendRequest = (init: { method: 'POST' | 'DELETE'; headers: Record<string, string>; body?: string; timeoutMs: number }) =>
    fetcher ? fetchAdapter(fetcher, url, init) : pinnedHttpsRequest(url, init)
  const headers = (): Record<string, string> => ({
    accept: 'application/json, text/event-stream',
    authorization: `Bearer ${token}`,
    'mcp-protocol-version': PROTOCOL,
    ...(session ? { 'mcp-session-id': session } : {}),
  })
  const post = async (method: string, params: object, requestId?: number, timeoutMs = 15_000) => {
    const result = await sendRequest({
      method: 'POST',
      timeoutMs,
      headers: { ...headers(), 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', method, params, id: requestId }),
    })
    if (result.status < 200 || result.status >= 300) {
      await result.cancel()
      throw new Error(`T3 request returned HTTP ${result.status}`)
    }
    session ??= result.headers.get('mcp-session-id')
    if (requestId === undefined) {
      await result.cancel()
      return
    }
    const contentType = result.headers.get('content-type') ?? ''
    const bodyText = await result.text()
    let rpc: { id?: unknown; result?: unknown; error?: unknown } | null
    if (contentType.includes('application/json')) {
      rpc = JSON.parse(bodyText)
    } else if (contentType.includes('text/event-stream')) {
      rpc = parseRpcFromSse(bodyText, requestId)
    } else {
      throw new Error('T3 reply must be JSON or event stream')
    }
    if (!rpc || rpc.id !== requestId || rpc.error || !('result' in rpc)) {
      throw new Error(`T3 rejected ${method}`)
    }
    return rpc.result as { isError?: boolean; structuredContent?: unknown; content?: Array<{ text?: string }> }
  }
  const close = async () => {
    if (!session) return
    const response = await sendRequest({ method: 'DELETE', headers: headers(), timeoutMs: 10_000 })
    await response.cancel()
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`T3 session close returned HTTP ${response.status}`)
    }
  }
  try {
    await post('initialize', { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: 'cumora-coding', version: '1' } }, ++id)
    await post('notifications/initialized', {})
  } catch (error) {
    await close().catch(() => {})
    throw error
  }
  return {
    close,
    async call<T>(name: string, args: object, timeoutMs = 15_000): Promise<T> {
      const tool = await post('tools/call', { name, arguments: args }, ++id, timeoutMs)
      if (!tool || tool.isError) throw new Error(`T3 rejected ${name}`)
      return (tool.structuredContent ?? JSON.parse(tool.content?.[0]?.text ?? 'null')) as T
    },
  }
}

export function normalizeCodingStanding(status: unknown, pending = 0, settled = false): CodingStanding {
  if (pending > 0 || status === 'question') return 'waiting'
  if (status === 'queued' || status === 'preparing' || status === 'starting') return 'queued'
  if (status === 'running') return 'running'
  if (status === 'waiting') return 'waiting'
  // Check terminal failure states BEFORE `settled` so a settled failed thread stays 'failed'.
  if (['failed', 'interrupted', 'cancelled', 'rolled_back'].includes(String(status))) return 'failed'
  if (settled || status === 'archived') return 'closed'
  if (status === 'completed' || status === 'idle') return 'completed'
  throw new Error('unknown T3 coding standing')
}

export function sanitizeCodingCommandField(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const clean = normalizeCodingSingleLine(
    redact(stripLoneSurrogates(value.replaceAll('\0', ''))),
    CODING_COMMAND_MAX_CHARS,
  )
  return clean || null
}

export function sanitizeCodingExitReasonField(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const clean = normalizeCodingSingleLine(
    redact(stripLoneSurrogates(value.replaceAll('\0', ''))),
    CODING_EXIT_REASON_MAX_CHARS,
  )
  return clean || null
}

export function sanitizeCodingLogField(value: unknown, maxChars: number): string | null {
  if (typeof value !== 'string') return null
  const normalized = stripLoneSurrogates(value.replaceAll('\0', '').replace(/\r\n?/g, '\n'))
  if (!normalized.trim()) return null
  return truncateCodingTail(redact(normalized), maxChars)
}

function parseClampedTimestamp(value: unknown, maxMs = Date.now()): Date | null {
  if (typeof value !== 'string' || !value.trim()) return null
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) return null
  return new Date(Math.min(ms, maxMs))
}

export function extractT3Telemetry(
  thread: T3Thread,
  items: readonly T3ReadItem[] | undefined,
  standing: CodingStanding,
  rawStatus: unknown,
): {
  command: string | null
  recentOutput: string | null
  exitReason: string | null
  stderr: string | null
  startedAt: string | null
  lastActivityAt: string | null
} {
  const list = Array.isArray(items) ? items : []
  let latestMs = thread.updatedAt ? Date.parse(thread.updatedAt) : Number.NaN
  let command: string | null = null
  const outputs: string[] = []
  const errors: string[] = []

  for (const it of list) {
    if (typeof it.updatedAt === 'string') {
      const ms = Date.parse(it.updatedAt)
      if (Number.isFinite(ms) && (!Number.isFinite(latestMs) || ms > latestMs)) latestMs = ms
    }
    const kind = typeof it.type === 'string' ? it.type : ''
    if (typeof it.title === 'string' && it.title.trim() &&
        kind !== 'user_message' && kind !== 'assistant_message' && kind !== 'error') {
      command = sanitizeCodingCommandField(it.title) ?? command
    }
    if (typeof it.text === 'string' && it.text.trim()) {
      if (kind === 'error') errors.push(it.text.trim())
      else if (kind === 'assistant_message' || kind === 'tool_result' || kind === 'output' || kind === 'command_execution') {
        outputs.push(it.text.trim())
      }
    }
  }

  const terminal = standing === 'completed' || standing === 'failed' || standing === 'closed'
  const statusStr = typeof rawStatus === 'string' && rawStatus.trim() ? rawStatus.trim() : null
  const exitReason = !terminal
    ? null
    : standing === 'failed'
      ? sanitizeCodingExitReasonField(statusStr ? `T3 thread ${statusStr}` : 'T3 thread failed')
      : standing === 'closed'
        ? 'Closed'
        : 'Completed'

  return {
    command,
    recentOutput: outputs.length ? sanitizeCodingLogField(outputs.join('\n\n'), CODING_OUTPUT_MAX_CHARS) : null,
    exitReason,
    stderr: errors.length ? sanitizeCodingLogField(errors.join('\n'), CODING_STDERR_MAX_CHARS) : null,
    startedAt: thread.createdAt && Number.isFinite(Date.parse(thread.createdAt)) ? new Date(thread.createdAt).toISOString() : null,
    lastActivityAt: Number.isFinite(latestMs) ? new Date(latestMs).toISOString() : null,
  }
}

function t3Backend(server: Server): CodingBackend {
  const call = async <T>(run: (rpc: Awaited<ReturnType<typeof connectCodingT3>>) => Promise<T>): Promise<T> => {
    const rpc = await connectCodingT3(server.url, openToken(server))
    try { return await run(rpc) } finally {
      await rpc.close().catch(() => console.warn('[coding] could not close T3 MCP session'))
    }
  }
  return {
    projects: () => call(async (rpc) => {
      const { environmentId } = await rpc.call<{ environmentId: string }>('t3_environment_read', {})
      const { projects } = await rpc.call<{ projects: Array<{ id?: string; projectId?: string; name?: string; title?: string }> }>('t3_project_list', { environmentId, limit: 100 })
      return projects.flatMap((project) => {
        const key = project.projectId ?? project.id
        return typeof key === 'string' ? [{ key, label: redact(project.name ?? project.title ?? 'Project') }] : []
      })
    }),
    launch: (projectId, title, prompt, id) => call(async (rpc) => {
      const { environmentId } = await rpc.call<{ environmentId: string }>('t3_environment_read', {})
      return rpc.call('t3_thread_launch', {
        environmentId, projectId, title, message: `${WORKER_BRIEF}\n\n${prompt}`,
        workspaceStrategy: { type: 'worktree' }, runtimeMode: 'approval-required', clientRequestId: id,
      }, 30_000)
    }),
    send: (threadId, prompt, id) => call(async (rpc) => {
      await rpc.call('t3_thread_send', { threadId, message: `${WORKER_BRIEF}\n\n${prompt}`, mode: 'queue', clientRequestId: id })
    }),
    interrupt: (threadId) => call(async (rpc) => {
      await rpc.call('t3_thread_interrupt', { threadId })
    }),
    read: (threadId, projectId) => call(async (rpc) => {
      const timeline = await rpc.call<{
        thread: T3Thread
        items?: T3ReadItem[]
      }>('t3_thread_read', { threadId, limit: 10, maxCharsPerItem: 1000 })
      const thread = timeline.thread
      const pending = thread.pendingRequestCount ?? 0
      let detail: string | null = null
      if (pending > 0) {
        const { requestIds } = await rpc.call<{ requestIds: string[] }>('t3_pending_request', { action: 'list', threadId })
        detail = requestIds.length ? 'T3 Code is waiting for an answer' : 'T3 Code is waiting for approval'
      } else if (Array.isArray(timeline.items)) {
        const lastMsg = [...timeline.items].reverse().find((it) =>
          (it.type === 'assistant_message' || it.type === 'error') && typeof it.text === 'string' && it.text.trim())
        if (lastMsg?.text) detail = redact(stripLoneSurrogates(lastMsg.text.trim().slice(0, 1000)))
      }
      // Older thread reads omit `status`; query the project's thread list to recover it.
      const status = thread.status ? thread : (await rpc.call<{ threads: T3Thread[] }>('t3_thread_list', {
        ...(projectId ? { projectId } : { allProjects: true }), limit: 100,
      })).threads.find((candidate) => candidate.threadId === threadId)
      const standing = normalizeCodingStanding(status?.status, pending, Boolean(status?.settledAt))
      const telemetry = extractT3Telemetry(thread, timeline.items, standing, status?.status)
      return {
        standing,
        branch: thread.branch,
        detail,
        ...telemetry,
      }
    }),
  }
}

const view = (s: Session & { active_cancel_mode?: CodingStopMode | null }): CodingSession => {
  const startedAt = s.started_at ? s.started_at.toISOString() : null
  const finishedAt = s.finished_at ? s.finished_at.toISOString() : null
  const lastActivityAt = s.last_activity_at ? s.last_activity_at.toISOString() : null
  const updatedAt = s.updated_at.toISOString()
  return {
    id: s.id,
    conversationId: s.conversation_id,
    agentId: s.agent_id,
    backend: s.computer_id ? 'byoa' : 't3',
    projectKey: s.project_key,
    repoUrl: s.repo_url ?? null,
    title: s.title,
    standing: s.standing,
    endReason: s.end_reason ?? null,
    stopRequested: s.standing === 'running' ? (s.active_cancel_mode ?? null) : null,
    branch: s.branch,
    headSha: s.head_sha,
    link: s.link,
    detail: s.detail,
    startedAt,
    finishedAt,
    lastActivityAt,
    elapsedMs: computeCodingElapsedMs({ standing: s.standing, startedAt, finishedAt, updatedAt }),
    command: s.current_command ?? null,
    recentOutput: s.recent_output ?? null,
    exitReason: s.exit_reason ?? null,
    stderr: s.stderr ?? null,
    updatedAt,
  }
}

const toWorkSummary = (w: Work): CodingWorkSummary => ({
  id: w.id,
  kind: w.operation.kind,
  state: w.state,
  cancelMode: w.cancel_mode ?? null,
  cancelRequestedAt: w.cancel_requested_at ? w.cancel_requested_at.toISOString() : null,
  claimedAt: w.claimed_at ? w.claimed_at.toISOString() : null,
  createdAt: w.created_at.toISOString(),
})

async function change(client: PoolClient, s: Pick<Session, 'id' | 'company_id' | 'conversation_id'>) {
  await enqueueBroadcast(client, CH_CODING, {
    type: 'coding.updated', companyId: s.company_id, conversationId: s.conversation_id, sessionId: s.id,
  })
}

async function serverFor(companyId: string, id: string): Promise<Server> {
  const { rows: [server] } = await pool.query<Server>(
    'SELECT * FROM coding_servers WHERE company_id = $1 AND id = $2',
    [companyId, id],
  )
  if (!server) throw new HttpError(404, 'coding server not found')
  return server
}

async function roomMember(companyId: string, participantId: string, room: string, notFoundMsg = 'coding room not found'): Promise<{ kind: string }> {
  const { rows: [row] } = await pool.query<{ kind: string }>(
    `SELECT c.kind FROM conversation_members cm
       JOIN participants p ON p.id = cm.participant_id AND p.company_id = cm.company_id AND p.departed_at IS NULL
       JOIN conversations c ON c.id = cm.conversation_id AND c.company_id = cm.company_id
      WHERE cm.company_id = $1 AND cm.participant_id = $2 AND cm.conversation_id = $3`,
    [companyId, participantId, room],
  )
  if (!row) throw new HttpError(404, notFoundMsg)
  return row
}

export const LIST_CODING_SESSIONS_SQL = `SELECT s.*, w.cancel_mode AS active_cancel_mode
   FROM coding_sessions s
   LEFT JOIN coding_work w ON w.session_id = s.id AND w.state = 'running'
  WHERE s.company_id = $1 AND s.conversation_id = $2
    AND standing <> 'closed'
  ORDER BY s.updated_at DESC
  LIMIT 100`

export const SWEEP_IDLE_BYOA_SESSIONS_SQL = `SELECT s.* FROM coding_sessions s
   JOIN computers c ON c.id = s.computer_id AND c.company_id = s.company_id AND c.revoked_at IS NULL
  WHERE s.computer_id IS NOT NULL
    AND s.standing IN ('completed', 'failed')
    AND s.updated_at < now() - interval '24 hours'
    AND NOT EXISTS (SELECT 1 FROM coding_work w WHERE w.session_id = s.id AND w.state IN ('queued', 'running'))
    AND NOT EXISTS (SELECT 1 FROM coding_publish_requests r WHERE r.session_id = s.id AND r.state IN ('pending', 'queued', 'running'))
  ORDER BY s.updated_at LIMIT 10 FOR UPDATE OF s SKIP LOCKED`

async function listCoding(companyId: string, participantId: string, conversationId: string) {
  await roomMember(companyId, participantId, conversationId)
  const { rows } = await pool.query<Session & { active_cancel_mode: CodingStopMode | null }>(
    LIST_CODING_SESSIONS_SQL,
    [companyId, conversationId],
  )
  return rows.map(view)
}

async function hasActiveTrust(client: PoolClient | typeof pool, s: Session): Promise<boolean> {
  if (!s.computer_id || !s.project_binding) return false
  // Trust is valid only while the computer keeps its same credential_hash (invalidated on re-pair)
  // AND the human who granted it still holds active owner/admin role in the company.
  const { rowCount } = await client.query(
    `SELECT 1 FROM coding_trust t
       JOIN computers c ON c.id = t.computer_id AND c.company_id = t.company_id
        AND c.revoked_at IS NULL AND c.credential_hash IS NOT NULL AND c.credential_hash = t.computer_credential_hash
       JOIN company_members m ON m.company_id = t.company_id AND m.user_id = t.granted_by AND m.role IN ('owner', 'admin')
       JOIN participants g ON g.company_id = t.company_id AND g.id = t.granted_by AND g.kind = 'human' AND g.departed_at IS NULL
       JOIN users u ON u.id = t.granted_by AND u.deleted_at IS NULL
      WHERE t.company_id = $1 AND t.conversation_id = $2 AND t.agent_id = $3
        AND t.computer_id = $4 AND t.project_key = $5 AND t.project_binding = $6`,
    [s.company_id, s.conversation_id, s.agent_id, s.computer_id, s.project_key, s.project_binding],
  )
  return Boolean(rowCount)
}

export interface CodingComputerDiagnostics {
  name: string
  status: string
  internetEnabled: boolean
  internetActive: boolean
  compatibilityModeEnabled: boolean
  compatibilityModeActive: boolean
  codingTurnSandbox: 'always_enforced'
  githubAuth: ComputerGithubAuthStatus
}

type ComputerDiagRow = {
  name: string
  status: string
  network_enabled: boolean
  network_active: boolean
  unsandboxed_enabled: boolean
  unsandboxed_active: boolean
  host_info: unknown
}

export function buildComputerDiagnostics(row: ComputerDiagRow): CodingComputerDiagnostics {
  const hostInfo = row.host_info && typeof row.host_info === 'object' ? row.host_info as Record<string, unknown> : null
  const githubAuth: ComputerGithubAuthStatus = sanitizeGithubAuthStatus(hostInfo?.githubAuth) ?? {
    state: 'not_connected',
    login: null,
    source: 'none',
    error: null,
    checkedAt: null,
  }
  return {
    name: row.name,
    status: row.status,
    internetEnabled: Boolean(row.network_enabled),
    internetActive: Boolean(row.network_active),
    compatibilityModeEnabled: Boolean(row.unsandboxed_enabled),
    compatibilityModeActive: Boolean(row.unsandboxed_active),
    codingTurnSandbox: 'always_enforced',
    githubAuth,
  }
}

export function formatComputerDiagnostics(diag: CodingComputerDiagnostics): string {
  const gh = diag.githubAuth
  const ghText = gh.state === 'connected'
    ? `connected (@${gh.login ?? 'unknown'} via ${gh.source}${gh.error ? `; ${gh.error}` : ''})`
    : gh.state === 'invalid'
      ? `invalid (@${gh.login ?? 'unknown'} via ${gh.source}${gh.error ? `: ${gh.error}` : ''})`
      : 'not_connected'
  const internet = diag.internetActive === diag.internetEnabled
    ? (diag.internetActive ? 'on' : 'off')
    : `${diag.internetActive ? 'on' : 'off'} (pending ${diag.internetEnabled ? 'on' : 'off'})`
  const compat = diag.compatibilityModeActive === diag.compatibilityModeEnabled
    ? (diag.compatibilityModeActive ? 'on' : 'off')
    : `${diag.compatibilityModeActive ? 'on' : 'off'} (pending ${diag.compatibilityModeEnabled ? 'on' : 'off'})`
  return `[computer ${diag.name}: status=${diag.status}, internet=${internet}, compatibility_mode=${compat}, coding_turn_sandbox=${diag.codingTurnSandbox}, github_auth=${ghText}]`
}

async function readComputerDiagnostics(companyId: string, computerId: string | null): Promise<CodingComputerDiagnostics | null> {
  if (!computerId) return null
  const { rows: [row] } = await pool.query<ComputerDiagRow>(
    `SELECT name, status, network_enabled, network_active, unsandboxed_enabled, unsandboxed_active, host_info
       FROM computers
      WHERE id = $1 AND company_id = $2 AND kind <> 'cloud' AND revoked_at IS NULL LIMIT 1`,
    [computerId, companyId],
  )
  return row ? buildComputerDiagnostics(row) : null
}

async function readAgentComputerDiagnostics(actor: Agent): Promise<CodingComputerDiagnostics | null> {
  const { rows: [row] } = await pool.query<ComputerDiagRow>(
    `SELECT c.name, c.status, c.network_enabled, c.network_active,
            c.unsandboxed_enabled, c.unsandboxed_active, c.host_info
       FROM participants p
       JOIN computers c ON c.id = p.computer_id AND c.company_id = p.company_id
        AND c.kind <> 'cloud' AND c.revoked_at IS NULL
      WHERE p.id = $1 AND p.company_id = $2 LIMIT 1`,
    [actor.agentId, actor.companyId],
  )
  return row ? buildComputerDiagnostics(row) : null
}

async function readCoding(companyId: string, participantId: string, id: string) {
  const { rows: [session] } = await pool.query<Session>(
    'SELECT * FROM coding_sessions WHERE company_id = $1 AND id = $2',
    [companyId, id],
  )
  if (!session) throw new HttpError(404, 'coding session not found')
  // Uniform 404 prevents cross-room session existence probing inside the same tenant.
  await roomMember(companyId, participantId, session.conversation_id, 'coding session not found')
  const [requestsRes, workRes, trusted, computer] = await Promise.all([
    pool.query<{ id: string; messageId: string | null; action: CodingPublishAction; state: string; headSha: string }>(
      'SELECT id, message_id AS "messageId", action, state, approved_head_sha AS "headSha" FROM coding_publish_requests WHERE session_id = $1 ORDER BY created_at DESC LIMIT 30',
      [id],
    ),
    pool.query<Work>(
      'SELECT * FROM coding_work WHERE session_id = $1 ORDER BY created_at DESC LIMIT 5',
      [id],
    ),
    hasActiveTrust(pool, session),
    readComputerDiagnostics(companyId, session.computer_id),
  ])
  const requests = requestsRes.rows
  const activeWork = workRes.rows.find((w) => w.state === 'queued' || w.state === 'running') ?? null
  const lastWork = workRes.rows[0] ?? null
  const hasActivePublish = requests.some((r) => r.state === 'pending' || r.state === 'queued' || r.state === 'running')
  const canRetry = activeWork?.state === 'queued' || (
    session.standing === 'failed' &&
    !activeWork &&
    !hasActivePublish &&
    lastWork !== null &&
    RETRYABLE_WORK_KINDS.has(lastWork.operation.kind)
  )
  return {
    ...view({ ...session, active_cancel_mode: activeWork?.state === 'running' ? activeWork.cancel_mode : null }),
    trusted,
    requests,
    activeWork: activeWork ? toWorkSummary(activeWork) : null,
    lastWork: lastWork ? toWorkSummary(lastWork) : null,
    canRetry,
    ...(computer ? { computer } : {}),
  }
}

async function queue(client: PoolClient, s: Session, operation: CodingOperation, publishId: string | null = null) {
  const id = randomUUID()
  await client.query(
    "INSERT INTO coding_work(id, session_id, publish_id, operation, state) VALUES ($1, $2, $3, $4, 'queued')",
    [id, s.id, publishId, JSON.stringify(operation)],
  )
  // Preserve a prior termination reason while running cleanup; clear it when starting new work.
  await client.query(
    `UPDATE coding_sessions
        SET standing = 'queued',
            started_at = NULL,
            finished_at = NULL,
            last_activity_at = now(),
            end_reason = CASE WHEN $2 THEN end_reason ELSE NULL END,
            version = version + 1,
            updated_at = now()
      WHERE id = $1`,
    [s.id, operation.kind === 'cleanup'],
  )
  await change(client, s)
  return { computerId: s.computer_id, id }
}

export async function nudgeCodingWork(work: { computerId: string | null; id: string } | null): Promise<void> {
  if (work?.computerId) {
    await deliverCodingWork(work.computerId, work.id).catch(() => {
      console.warn('[coding] immediate nudge failed; daemon heartbeat will pull the job')
    })
  }
}

async function postRoomMessage(
  client: PoolClient,
  draft: { companyId: string; conversationId: string; authorId: string; body: string },
  ask?: PublicAsk,
) {
  const fullDraft = { ...draft, attachments: [], quotedMessageId: null, clientId: null }
  const written = await insertTextMessage(client, fullDraft)
  await client.query(
    'UPDATE conversations SET updated_at = clock_timestamp() WHERE id = $1 AND company_id = $2',
    [draft.conversationId, draft.companyId],
  )
  // Embed `ask` directly on `message.new` (matching cli.ts:2499) so live clients never lose
  // the approval card when `ask.updated` and `message.new` race in the realtime outbox.
  await enqueueBroadcast(client, CH_MESSAGE_NEW, {
    type: 'message.new',
    conversationId: draft.conversationId,
    companyId: draft.companyId,
    message: {
      id: written.persisted.id,
      conversationId: draft.conversationId,
      authorId: draft.authorId,
      kind: 'text',
      body: draft.body,
      sequence: written.persisted.sequence,
      at: new Date(written.persisted.created_at).toISOString(),
      attachments: [],
      ask,
    },
  })
  return { draft: fullDraft, messageId: written.persisted.id }
}

async function launch(actor: Agent, room: string, options: { project: string; title: string; prompt: string; engine?: string; server?: string }) {
  // Verify room membership and room kind BEFORE contacting external T3 servers.
  const convo = await roomMember(actor.companyId, actor.agentId, room)
  if (convo.kind === 'email') throw new HttpError(400, 'coding sessions cannot be launched from email threads')
  const sessionId = randomUUID()
  if (options.server) {
    const projects = await t3Backend(await serverFor(actor.companyId, options.server)).projects()
    if (!projects.some((project) => project.key === options.project)) throw new HttpError(404, 'T3 project not found')
  }
  const work = await withOutboxTransaction(async (client) => {
    await lockAuthorAndRoom(client, { companyId: actor.companyId, authorId: actor.agentId, conversationId: room })
    const { rows: [counts] } = await client.query<{ room_count: number; company_count: number }>(
      `SELECT
         COUNT(*) FILTER (WHERE conversation_id = $2 AND standing <> 'closed')::int AS room_count,
         COUNT(*) FILTER (WHERE standing <> 'closed')::int AS company_count
         FROM coding_sessions WHERE company_id = $1`,
      [actor.companyId, room],
    )
    if ((counts?.room_count ?? 0) >= MAX_ROOM_ACTIVE_SESSIONS || (counts?.company_count ?? 0) >= MAX_COMPANY_ACTIVE_SESSIONS) {
      throw new HttpError(409, 'active coding session limit reached; clean up finished sessions first')
    }
    const { rows: [host] } = await client.query<{
      computer_id: string; computer_name: string; engine: string
      coding_projects: Array<{ key: string; binding: string }>; available_engines: string[]; host_info: unknown
    }>(
      `SELECT c.id AS computer_id, c.name AS computer_name, p.engine, c.coding_projects, c.available_engines, c.host_info
         FROM participants p JOIN computers c
           ON c.id = p.computer_id AND c.company_id = p.company_id AND c.revoked_at IS NULL AND c.kind <> 'cloud'
        WHERE p.id = $1 AND p.company_id = $2 AND p.kind = 'agent'`,
      [actor.agentId, actor.companyId],
    )
    if (!options.server && host && !computerSupportsCapability(sanitizeHostInfo(host.host_info), 'coding.work')) {
      throw new HttpError(
        409,
        `${host.computer_name} runs an outdated daemon that does not support Coding Machines. Update the daemon and try again.`,
      )
    }
    const engine = options.server ? null : options.engine ?? (codingEngine(host?.engine) ? host.engine : host?.available_engines.find(codingEngine))
    const project = host?.coding_projects.find((item) => item.key === options.project)
    const repoUrl = !options.server && !project ? normalizeCodingRepoUrl(options.project) : null
    if (!options.server && ((!project && !repoUrl) || !host || !codingEngine(engine) || !host.available_engines.includes(engine))) {
      throw new HttpError(400, 'select a registered project key or an HTTPS git repository URL, with a Claude or Codex engine on the assigned computer')
    }
    const projectKey = options.server ? options.project : project ? project.key : codingKeyFromRepoUrl(repoUrl!)
    const projectBinding = options.server ? null : project ? project.binding : codingRepoUrlBinding(repoUrl!)
    const { rows: [s] } = await client.query<Session>(
      `INSERT INTO coding_sessions(id,company_id,conversation_id,agent_id,computer_id,server_id,project_key,project_binding,repo_url,title,engine,standing,branch)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'queued',$12) RETURNING *`,
      [
        sessionId, actor.companyId, room, actor.agentId,
        options.server ? null : host.computer_id, options.server ?? null,
        projectKey, projectBinding, repoUrl,
        redact(options.title), engine, options.server ? null : `cumora/${sessionId}`,
      ],
    )
    return queue(client, s, { kind: 'launch', prompt: options.prompt })
  })
  await nudgeCodingWork(work)
  return { id: sessionId }
}

async function lockSession(client: PoolClient, actor: Agent, id: string, allowReassignedCleanup = false): Promise<Session> {
  const params = [id, actor.companyId, actor.agentId]
  const where = 'WHERE id = $1 AND company_id = $2 AND agent_id = $3'
  const { rows: [candidate] } = await client.query<Session>(`SELECT * FROM coding_sessions ${where}`, params)
  if (!candidate) throw new HttpError(404, 'coding session not found')
  await lockAuthorAndRoom(client, { companyId: actor.companyId, authorId: actor.agentId, conversationId: candidate.conversation_id })
  const { rows: [locked] } = await client.query<Session>(`SELECT * FROM coding_sessions ${where} FOR UPDATE`, params)
  if (!locked) throw new HttpError(404, 'coding session not found')
  if (locked.standing === 'closed' || (locked.computer_id && ['queued', 'running'].includes(locked.standing))) {
    throw new HttpError(409, 'coding session is busy or closed')
  }
  if (locked.computer_id) {
    const { rows: [comp] } = await client.query<{ name: string; host_info: unknown }>(
      `SELECT c.name, c.host_info FROM computers c
         JOIN participants p ON p.company_id = c.company_id AND p.id = $3 AND p.kind = 'agent' AND p.departed_at IS NULL
        WHERE c.id = $1 AND c.company_id = $2 AND c.revoked_at IS NULL
          AND ($4::boolean OR p.computer_id = c.id)`,
      [locked.computer_id, locked.company_id, locked.agent_id, allowReassignedCleanup],
    )
    if (!comp) throw new HttpError(409, 'assigned coding computer is revoked or agent moved to another computer')
    if (!allowReassignedCleanup && !computerSupportsCapability(sanitizeHostInfo(comp.host_info), 'coding.work')) {
      throw new HttpError(
        409,
        `${comp.name} runs an outdated daemon that does not support Coding Machines. Update the daemon and try again.`,
      )
    }
  }
  const { rowCount } = await client.query(
    `SELECT 1 FROM coding_work WHERE session_id = $1 AND state IN ('queued','running')
     UNION ALL SELECT 1 FROM coding_publish_requests WHERE session_id = $1 AND state IN ('pending','queued','running')`,
    [id],
  )
  if (rowCount) throw new HttpError(409, 'coding session already has an active operation')
  return locked
}

async function nextOperation(actor: Agent, id: string, operation: CodingOperation) {
  const work = await withOutboxTransaction(async (client) => {
    const s = await lockSession(client, actor, id, operation.kind === 'cleanup')
    if (s.server_id && (operation.kind !== 'send' || !s.thread_id)) {
      throw new HttpError(409, 'use the T3 Code thread for this operation')
    }
    return queue(client, s, operation)
  })
  await nudgeCodingWork(work)
  return { id }
}

async function requestPublish(actor: Agent, id: string, action: CodingPublishAction) {
  const requested = await withOutboxTransaction(async (client) => {
    const s = await lockSession(client, actor, id)
    if (!s.computer_id || !s.project_binding || !codingSha(s.head_sha)) {
      throw new HttpError(409, 'publishing requires a committed BYOA worktree')
    }
    const trusted = await hasActiveTrust(client, s)
    const approved = hasCodingTrust(action, trusted)
    const request = randomUUID()
    const operation: CodingOperation = { kind: action, approvedHeadSha: s.head_sha }
    const verb = { push: 'Push commit to', pr: 'Open a pull request from', delete_branch: 'Delete remote branch' }[action]

    if (approved) {
      await client.query(
        "INSERT INTO coding_publish_requests(id, session_id, action, approved_head_sha, state) VALUES ($1,$2,$3,$4,'queued')",
        [request, id, action, s.head_sha],
      )
      const work = await queue(client, s, operation, request)
      // Announce standing-trust execution in the room so owners always see when trust fires.
      const notice = await postRoomMessage(client, {
        companyId: s.company_id,
        conversationId: s.conversation_id,
        authorId: s.agent_id,
        body: `[Coding trust] ${verb} ${s.branch} at ${s.head_sha.slice(0, 12)} in project ${s.project_key}.`,
      })
      return { request, work, message: notice }
    }

    const { rowCount: deciders } = await client.query(
      `SELECT 1 FROM conversation_members cm
        JOIN participants p ON p.company_id = cm.company_id AND p.id = cm.participant_id AND p.kind = 'human' AND p.departed_at IS NULL
        JOIN company_members m ON m.company_id = p.company_id AND m.user_id = p.id AND m.role IN ('owner','admin')
        JOIN users u ON u.id = p.id AND u.deleted_at IS NULL
       WHERE cm.company_id = $1 AND cm.conversation_id = $2 LIMIT 1`,
      [s.company_id, s.conversation_id],
    )
    if (!deciders) throw new HttpError(409, 'an active workspace owner or admin must be in this room')
    // Card wording is always constructed server-side from structured fields (never agent prose).
    const question = `${verb} ${s.branch} at ${s.head_sha.slice(0, 12)} in project ${s.project_key}?`
    const fullDraft = {
      companyId: s.company_id, conversationId: s.conversation_id, authorId: s.agent_id,
      body: question, attachments: [], quotedMessageId: null, clientId: null,
    }
    const written = await insertTextMessage(client, fullDraft)
    const messageId = written.persisted.id
    // The deferred FK lets open-count broadcasts inside createAsk see the approval link immediately.
    await client.query(
      "INSERT INTO coding_publish_requests(id, session_id, message_id, action, approved_head_sha, state) VALUES ($1,$2,$3,$4,$5,'pending')",
      [request, id, messageId, action, s.head_sha],
    )
    const ask = await createAsk(client, {
      messageId, companyId: s.company_id, conversationId: s.conversation_id,
      agentId: s.agent_id, kind: 'choice', question, options: codingApprovalOptions(action),
    })
    await client.query(
      'UPDATE conversations SET updated_at = clock_timestamp() WHERE id = $1 AND company_id = $2',
      [s.conversation_id, s.company_id],
    )
    await enqueueBroadcast(client, CH_MESSAGE_NEW, {
      type: 'message.new',
      conversationId: s.conversation_id,
      companyId: s.company_id,
      message: {
        id: messageId,
        conversationId: s.conversation_id,
        authorId: s.agent_id,
        kind: 'text',
        body: question,
        sequence: written.persisted.sequence,
        at: new Date(written.persisted.created_at).toISOString(),
        attachments: [],
        ask,
      },
    })
    await change(client, s)
    return { request, work: null, message: { draft: fullDraft, messageId } }
  })
  if (requested.message) afterTextMessageCommitted(requested.message.draft, requested.message.messageId)
  await nudgeCodingWork(requested.work)
  return { id: requested.request, messageId: requested.message?.messageId ?? null }
}

/** Atomically reconcile a coding publish approval inside `answerAsk`'s transaction.
 *  Why this runs inline instead of a background poller: eliminates the split-brain window
 *  where `answerAsk` wakes the agent immediately while `coding_publish_requests` is still
 *  `pending` (causing 409 errors). Predictable stale states (HEAD drift, revoked computer)
 *  mark the request `'stale'` rather than rolling back the human's answer. */
export async function handleCodingApprovalDecision(
  client: PoolClient,
  input: { messageId: string; companyId: string; deciderId: string; option: number },
): Promise<{ nudge: { computerId: string | null; id: string } | null; notice?: { draft: Parameters<typeof afterTextMessageCommitted>[0]; messageId: string } }> {
  const { rows: [row] } = await client.query<Session & {
    request_id: string; action: CodingPublishAction; approved_head_sha: string; req_state: string
  }>(
    `SELECT s.*, r.id AS request_id, r.action, r.approved_head_sha, r.state AS req_state
       FROM coding_publish_requests r
       JOIN coding_sessions s ON s.id = r.session_id
      WHERE r.message_id = $1 AND s.company_id = $2
      FOR UPDATE OF s, r`,
    [input.messageId, input.companyId],
  )
  if (!row || row.req_state !== 'pending') return { nudge: null }
  const decision = decisionForCodingApproval(row.action, input.option)
  if (!decision) throw new HttpError(400, 'select a valid Approve or Reject option')

  if (decision === 'reject') {
    await client.query("UPDATE coding_publish_requests SET state = 'rejected' WHERE id = $1", [row.request_id])
    await change(client, row)
    return { nudge: null }
  }

  // Record standing trust intent even if HEAD became stale (provided the computer is still
  // active with a valid credential_hash), because trust scopes to the project, not one SHA.
  const { rows: [host] } = await client.query<{
    name: string; credential_hash: string | null; host_info: unknown; active_agent: boolean
  }>(
    `SELECT c.name, c.credential_hash, c.host_info,
            EXISTS (
              SELECT 1 FROM participants p
                JOIN conversation_members cm ON cm.company_id = p.company_id AND cm.participant_id = p.id AND cm.conversation_id = $3
               WHERE p.company_id = c.company_id AND p.id = $2 AND p.kind = 'agent'
                 AND p.departed_at IS NULL AND p.computer_id = c.id
            ) AS active_agent
       FROM computers c
      WHERE c.id = $1 AND c.company_id = $4 AND c.revoked_at IS NULL`,
    [row.computer_id, row.agent_id, row.conversation_id, row.company_id],
  )

  if (decision === 'approve_and_trust' && row.computer_id && row.project_binding && host?.credential_hash) {
    await client.query(
      `INSERT INTO coding_trust(
         company_id, conversation_id, agent_id, computer_id, project_key, project_binding,
         computer_credential_hash, granted_by
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
       ON CONFLICT (company_id, conversation_id, agent_id, computer_id, project_key, project_binding)
       DO UPDATE SET computer_credential_hash = EXCLUDED.computer_credential_hash,
                     granted_by = EXCLUDED.granted_by, created_at = now()`,
      [
        row.company_id, row.conversation_id, row.agent_id, row.computer_id,
        row.project_key, row.project_binding, host.credential_hash, input.deciderId,
      ],
    )
  }

  const staleReason = row.standing === 'closed'
    ? 'Coding session is already closed; approved publication was skipped.'
    : !host?.active_agent
      ? 'Coding computer was revoked or the agent moved; approved publication was skipped.'
      : !computerSupportsCapability(sanitizeHostInfo(host.host_info), 'coding.work')
        ? `${host.name} runs an outdated daemon that does not support Coding Machines; update the daemon and request a new approval.`
        : row.head_sha !== row.approved_head_sha
          ? `Worktree HEAD changed since approval (${row.approved_head_sha.slice(0, 12)}); request a new approval for the latest commit.`
          : null

  if (staleReason) {
    await client.query("UPDATE coding_publish_requests SET state = 'stale' WHERE id = $1", [row.request_id])
    await change(client, row)
    const notice = await postRoomMessage(client, {
      companyId: row.company_id,
      conversationId: row.conversation_id,
      authorId: row.agent_id,
      body: `[Coding] ${staleReason}`,
    })
    return { nudge: null, notice }
  }

  await client.query("UPDATE coding_publish_requests SET state = 'queued' WHERE id = $1", [row.request_id])
  const work = await queue(client, row, { kind: row.action, approvedHeadSha: row.approved_head_sha }, row.request_id)
  return { nudge: work }
}

async function lockControlledSession(client: PoolClient, caller: SessionControlCaller, id: string): Promise<Session> {
  if (caller.kind === 'agent') {
    const params = [id, caller.companyId, caller.agentId]
    const where = 'WHERE id = $1 AND company_id = $2 AND agent_id = $3'
    const { rows: [candidate] } = await client.query<Session>(`SELECT * FROM coding_sessions ${where}`, params)
    if (!candidate) throw new HttpError(404, 'coding session not found')
    await lockAuthorAndRoom(client, { companyId: caller.companyId, authorId: caller.agentId, conversationId: candidate.conversation_id })
    const { rows: [locked] } = await client.query<Session>(`SELECT * FROM coding_sessions ${where} FOR UPDATE`, params)
    if (!locked) throw new HttpError(404, 'coding session not found')
    return locked
  }
  const { rows: [locked] } = await client.query<Session>(
    'SELECT * FROM coding_sessions WHERE company_id = $1 AND id = $2 FOR UPDATE',
    [caller.companyId, id],
  )
  if (!locked) throw new HttpError(404, 'coding session not found')
  await roomMember(caller.companyId, caller.userId, locked.conversation_id, 'coding session not found')
  return locked
}

async function ensureComputerRunnable(
  client: PoolClient,
  s: Session,
  allowReassignedCleanup: boolean,
): Promise<void> {
  if (!s.computer_id) return
  const { rowCount: alive } = await client.query(
    `SELECT 1 FROM computers c
       JOIN participants p ON p.company_id = c.company_id AND p.id = $3 AND p.kind = 'agent' AND p.departed_at IS NULL
      WHERE c.id = $1 AND c.company_id = $2 AND c.revoked_at IS NULL
        AND ($4::boolean OR p.computer_id = c.id)`,
    [s.computer_id, s.company_id, s.agent_id, allowReassignedCleanup],
  )
  if (!alive) throw new HttpError(409, 'assigned coding computer is revoked or agent moved to another computer')
}

async function stopCodingSession(caller: SessionControlCaller, id: string) {
  const plan = await withOutboxTransaction(async (client) => {
    const s = await lockControlledSession(client, caller, id)
    if (s.standing === 'closed') throw new HttpError(409, 'coding session is already closed')
    const { rows: [active] } = await client.query<Work>(
      "SELECT * FROM coding_work WHERE session_id = $1 AND state IN ('queued', 'running') FOR UPDATE",
      [s.id],
    )
    if (active?.state === 'queued') {
      throw new HttpError(409, 'coding session is queued; cancel queued work instead of stopping')
    }
    if (s.server_id) {
      if (s.standing !== 'running' || !s.thread_id) throw new HttpError(409, 'coding session is not running')
      return { backend: 't3' as const, session: s }
    }
    if (!s.computer_id || !active || active.state !== 'running') {
      throw new HttpError(409, 'coding session is not running')
    }
    const { rows: [comp] } = await client.query<{
      name: string; revoked_at: Date | null; host_info: unknown
    }>(
      'SELECT name, revoked_at, host_info FROM computers WHERE id = $1 AND company_id = $2',
      [s.computer_id, s.company_id],
    )
    if (!comp || comp.revoked_at !== null) {
      throw new HttpError(409, 'assigned coding computer is revoked')
    }
    if (!computerSupportsCapability(sanitizeHostInfo(comp.host_info), 'coding.control')) {
      throw new HttpError(
        409,
        `${comp.name} runs an outdated daemon that does not support stopping or killing coding sessions. Update the daemon and try again.`,
      )
    }
    const { rows: [updated] } = await client.query<{ cancel_mode: CodingStopMode }>(
      `UPDATE coding_work
          SET cancel_mode = COALESCE(cancel_mode, 'graceful'),
              cancel_requested_at = COALESCE(cancel_requested_at, now())
        WHERE id = $1
        RETURNING cancel_mode`,
      [active.id],
    )
    await client.query(
      'UPDATE coding_sessions SET version = version + 1, updated_at = now() WHERE id = $1',
      [s.id],
    )
    await change(client, s)
    return {
      backend: 'byoa' as const,
      computerId: s.computer_id,
      sessionId: s.id,
      workId: active.id,
      mode: updated.cancel_mode,
    }
  })

  if (plan.backend === 't3') {
    const srv = await serverFor(plan.session.company_id, plan.session.server_id!)
    await t3Backend(srv).interrupt(plan.session.thread_id!).catch(() => {
      throw new HttpError(502, 'T3 Code did not confirm stop request')
    })
    await withOutboxTransaction(async (client) => {
      const { rows: [s] } = await client.query<Session>(
        'SELECT * FROM coding_sessions WHERE id = $1 FOR UPDATE',
        [plan.session.id],
      )
      if (!s || s.standing === 'closed') return
      // Fail any in-flight T3 dispatch work so pollT3 and retry are never blocked
      // and a late dispatchT3 response cannot overwrite the graceful stop.
      await client.query(
        `UPDATE coding_work
            SET state = 'failed', cancel_mode = 'graceful', cancel_requested_at = now()
          WHERE session_id = $1 AND state IN ('queued', 'running')`,
        [s.id],
      )
      await client.query(
        `UPDATE coding_sessions
            SET standing = 'failed',
                end_reason = 'graceful_stop',
                exit_reason = 'Stopped gracefully',
                detail = 'Coding session stopped gracefully in T3 Code',
                finished_at = now(),
                last_activity_at = now(),
                version = version + 1,
                updated_at = now()
          WHERE id = $1`,
        [s.id],
      )
      await change(client, s)
    })
    return { id, mode: 'graceful' as const, status: 'stopped' as const, delivered: true }
  }

  const delivered = (await deliverCodingControl(plan.computerId, {
    action: plan.mode === 'force' ? 'kill' : 'stop',
    sessionId: plan.sessionId,
    workId: plan.workId,
  }).catch(() => 0)) > 0
  return {
    id,
    workId: plan.workId,
    mode: plan.mode,
    status: plan.mode === 'force' ? 'kill_requested' as const : 'stop_requested' as const,
    delivered,
  }
}

async function killCodingSession(caller: SessionControlCaller, id: string) {
  const plan = await withOutboxTransaction(async (client) => {
    const s = await lockControlledSession(client, caller, id)
    if (s.standing === 'closed') throw new HttpError(409, 'coding session is already closed')
    if (!s.computer_id) {
      throw new HttpError(409, 'force kill is only supported for BYOA coding sessions; use stop for T3 Code threads')
    }
    const { rows: [active] } = await client.query<Work>(
      "SELECT * FROM coding_work WHERE session_id = $1 AND state IN ('queued', 'running') FOR UPDATE",
      [s.id],
    )
    if (active?.state === 'queued') {
      throw new HttpError(409, 'coding session is queued; cancel queued work instead of force killing')
    }
    if (!active || active.state !== 'running') {
      throw new HttpError(409, 'coding session is not running')
    }
    const { rows: [comp] } = await client.query<{
      name: string; status: string; revoked_at: Date | null; host_info: unknown
    }>(
      'SELECT name, status, revoked_at, host_info FROM computers WHERE id = $1 AND company_id = $2',
      [s.computer_id, s.company_id],
    )
    if (!comp || comp.revoked_at !== null || comp.status === 'offline') {
      await client.query(
        "UPDATE coding_work SET cancel_mode = 'force', cancel_requested_at = now() WHERE id = $1",
        [active.id],
      )
      await finishWork(client, s, active, {
        ok: false,
        endReason: 'force_kill',
        exitReason: 'Force killed (computer offline)',
        detail: 'Coding session force-killed (computer was offline)',
      })
      return { computerId: s.computer_id, sessionId: s.id, workId: active.id, finalized: true }
    }
    if (!computerSupportsCapability(sanitizeHostInfo(comp.host_info), 'coding.control')) {
      throw new HttpError(
        409,
        `${comp.name} runs an outdated daemon that does not support stopping or killing coding sessions. Update the daemon and try again.`,
      )
    }
    await client.query(
      "UPDATE coding_work SET cancel_mode = 'force', cancel_requested_at = now() WHERE id = $1",
      [active.id],
    )
    await client.query(
      'UPDATE coding_sessions SET version = version + 1, updated_at = now() WHERE id = $1',
      [s.id],
    )
    await change(client, s)
    return { computerId: s.computer_id, sessionId: s.id, workId: active.id, finalized: false }
  })

  const delivered = (await deliverCodingControl(plan.computerId, {
    action: 'kill',
    sessionId: plan.sessionId,
    workId: plan.workId,
  }).catch(() => 0)) > 0
  return {
    id,
    workId: plan.workId,
    mode: 'force' as const,
    status: plan.finalized ? 'killed' as const : 'kill_requested' as const,
    delivered,
  }
}

async function cancelQueuedCodingWork(caller: SessionControlCaller, id: string) {
  return withOutboxTransaction(async (client) => {
    const s = await lockControlledSession(client, caller, id)
    if (s.standing === 'closed') throw new HttpError(409, 'coding session is already closed')
    const { rows: [cancelled] } = await client.query<Work>(
      `UPDATE coding_work
          SET state = 'failed', cancel_mode = 'graceful', cancel_requested_at = now()
        WHERE session_id = $1 AND state = 'queued'
        RETURNING *`,
      [s.id],
    )
    if (!cancelled) {
      const { rowCount: running } = await client.query(
        "SELECT 1 FROM coding_work WHERE session_id = $1 AND state = 'running'",
        [s.id],
      )
      if (running) throw new HttpError(409, 'coding session is already running; use stop or kill instead')
      throw new HttpError(409, 'coding session has no queued job to cancel')
    }
    if (cancelled.publish_id) {
      await client.query("UPDATE coding_publish_requests SET state = 'failed' WHERE id = $1", [cancelled.publish_id])
    }
    await client.query(
      `UPDATE coding_sessions
          SET standing = 'failed',
              end_reason = 'cancelled',
              exit_reason = 'Cancelled',
              detail = $2,
              finished_at = now(),
              last_activity_at = now(),
              wake_pending = false,
              version = version + 1,
              updated_at = now()
        WHERE id = $1`,
      [s.id, `Queued ${cancelled.operation.kind} job cancelled`],
    )
    await change(client, s)
    return {
      id: s.id,
      workId: cancelled.id,
      cancelledKind: cancelled.operation.kind,
      endReason: 'cancelled' as const,
    }
  })
}

async function retryCodingSession(caller: SessionControlCaller, id: string) {
  const result = await withOutboxTransaction(async (client) => {
    const s = await lockControlledSession(client, caller, id)
    if (s.standing === 'closed') throw new HttpError(409, 'coding session is already closed')
    const { rows: [active] } = await client.query<Work>(
      "SELECT * FROM coding_work WHERE session_id = $1 AND state IN ('queued', 'running') FOR UPDATE",
      [s.id],
    )
    if (active?.state === 'running') {
      throw new HttpError(409, 'coding session is currently running; stop or kill it before retrying')
    }
    if (active?.state === 'queued') {
      await ensureComputerRunnable(client, s, active.operation.kind === 'cleanup')
      await client.query(
        'UPDATE coding_work SET created_at = now(), cancel_mode = NULL, cancel_requested_at = NULL WHERE id = $1',
        [active.id],
      )
      await client.query(
        `UPDATE coding_sessions
            SET standing = 'queued',
                end_reason = CASE WHEN $2 THEN end_reason ELSE NULL END,
                version = version + 1,
                updated_at = now()
          WHERE id = $1`,
        [s.id, active.operation.kind === 'cleanup'],
      )
      await change(client, s)
      return {
        work: { computerId: s.computer_id, id: active.id },
        operationKind: active.operation.kind,
        retriedFrom: 'queued' as const,
      }
    }
    if (s.standing !== 'failed') {
      throw new HttpError(409, 'only queued or failed coding sessions can be retried')
    }
    const { rowCount: pendingPublish } = await client.query(
      "SELECT 1 FROM coding_publish_requests WHERE session_id = $1 AND state IN ('pending', 'queued', 'running')",
      [s.id],
    )
    if (pendingPublish) throw new HttpError(409, 'coding session has an active publish request')
    const { rows: [last] } = await client.query<Work>(
      'SELECT * FROM coding_work WHERE session_id = $1 ORDER BY created_at DESC LIMIT 1',
      [s.id],
    )
    if (!last) throw new HttpError(409, 'coding session has no previous operation to retry')
    if (!RETRYABLE_WORK_KINDS.has(last.operation.kind)) {
      throw new HttpError(409, 'external publish operations cannot be retried automatically; request publish again')
    }
    await ensureComputerRunnable(client, s, last.operation.kind === 'cleanup')
    const retryOperation: CodingOperation = last.operation.kind === 'launch'
      ? { kind: 'launch', prompt: last.operation.prompt, retry: true }
      : last.operation
    const work = await queue(client, s, retryOperation)
    return {
      work,
      operationKind: retryOperation.kind,
      retriedFrom: 'failed' as const,
    }
  })
  await nudgeCodingWork(result.work)
  return {
    id,
    workId: result.work.id,
    operationKind: result.operationKind,
    retriedFrom: result.retriedFrom,
  }
}

type CodingCommand =
  | { command: 'projects' | 'list' | 'read' | 'cleanup' | 'stop' | 'cancel' | 'retry'; target: string }
  | { command: 'kill'; target: string; confirm: boolean }
  | { command: 'send'; target: string; prompt: string }
  | { command: 'publish'; target: string; action: CodingPublishAction }
  | { command: 'launch'; target: string; options: Parameters<typeof launch>[2] }

export function parseCodingCli(parsed: ParsedArgs): CodingCommand {
  const [command, target, argument] = parsed.positional
  const flagKeys = Object.keys(parsed.flags)
  // Global `--as` is handled by `runCli` before delegating to `runCodingCli`.
  const allowedFlags = command === 'launch'
    ? new Set(['as', 'title', 'engine', 'server'])
    : command === 'kill'
      ? new Set(['as', 'confirm'])
      : new Set(['as'])
  for (const flag of flagKeys) {
    if (!allowedFlags.has(flag)) throw new HttpError(400, `unknown flag --${flag}\n${CODING_USAGE}`)
  }
  const count = parsed.literalFrom ?? parsed.positional.length
  if (['projects', 'list', 'read', 'cleanup', 'stop', 'cancel', 'retry'].includes(command) && target && count === 2 && parsed.literalFrom === undefined) {
    return { command, target: lineField(target, 128, 'target') } as {
      command: 'projects' | 'list' | 'read' | 'cleanup' | 'stop' | 'cancel' | 'retry'
      target: string
    }
  }
  if (command === 'kill' && target && count === 2 && parsed.literalFrom === undefined) {
    const confirm = parsed.flags.confirm === true || parsed.flags.confirm === 'true'
    if (!confirm) {
      throw new HttpError(
        400,
        `Force killing terminates only this coding session immediately (SIGKILL) and may lose unsaved changes. Try \`cumora coding stop ${target}\` first; to confirm force kill, re-run \`cumora coding kill ${target} --confirm\`.`,
      )
    }
    return { command: 'kill', target: lineField(target, 128, 'session'), confirm: true }
  }
  if (command === 'send' && target && parsed.positional.length > 2) {
    return { command, target: lineField(target, 128, 'session'), prompt: promptText(joinBodyArgs(parsed, 2)) }
  }
  if (command === 'publish' && target && publishAction(argument) && parsed.positional.length === 3) {
    return { command, target: lineField(target, 128, 'session'), action: argument }
  }
  if (command === 'launch' && target && argument && parsed.positional.length > 3) {
    const { title, engine, server } = parsed.flags
    if (engine !== undefined && (!codingEngine(engine) || server !== undefined)) {
      throw new HttpError(400, 'choose a BYOA engine or a T3 server')
    }
    return {
      command,
      target: lineField(target, 128, 'room'),
      options: {
        project: lineField(argument, 512, 'project'),
        title: lineField(title, 160, 'title'),
        prompt: promptText(joinBodyArgs(parsed, 3)),
        engine,
        server: server === undefined ? undefined : lineField(server, 64, 'server'),
      },
    }
  }
  throw new HttpError(400, CODING_USAGE)
}

async function listProjects(actor: Agent, room: string) {
  await roomMember(actor.companyId, actor.agentId, room)
  const { rows: [local] } = await pool.query<ComputerDiagRow & { coding_projects: unknown; kind: string }>(
    `SELECT c.coding_projects, c.kind, c.name, c.status, c.network_enabled, c.network_active,
            c.unsandboxed_enabled, c.unsandboxed_active, c.host_info
       FROM participants p JOIN computers c
       ON c.id = p.computer_id AND c.company_id = p.company_id AND c.revoked_at IS NULL
      WHERE p.id = $1 AND p.company_id = $2`,
    [actor.agentId, actor.companyId],
  )
  const { rows: servers } = await pool.query<Server>(
    'SELECT * FROM coding_servers WHERE company_id = $1 ORDER BY label LIMIT 10',
    [actor.companyId],
  )
  const t3 = await Promise.all(servers.map(async (server) => {
    try { return { id: server.id, label: server.label, projects: await t3Backend(server).projects() } }
    catch { return { id: server.id, label: server.label, error: 'T3 project catalog unavailable' } }
  }))
  const byoa = codingProjects(local?.coding_projects ?? [])
  const computer = local && local.kind !== 'cloud' ? buildComputerDiagnostics(local) : null
  const hasT3Projects = t3.some((entry) => 'projects' in entry && Array.isArray(entry.projects) && entry.projects.length > 0)
  return {
    byoa,
    t3,
    ...(computer ? { computer } : {}),
    ...(byoa.length === 0 && !hasT3Projects
      ? { hint: 'No pre-registered coding projects yet. You can launch a BYOA session directly with any HTTPS Git URL (`cumora coding launch <room> https://github.com/owner/repo --title "<title>" -- "<prompt>"`), or the operator can pre-register a local clone with `cumora agent computer project add <key> <local-repo-path>`.' }
      : {}),
  }
}

export async function runCodingCli(parsed: ParsedArgs, actor: Agent): Promise<CliResult> {
  if (parsed.flags.help || parsed.positional[0] === 'help' || !parsed.positional.length) {
    return { ok: true, exitCode: 0, text: CODING_USAGE }
  }
  const command = parseCodingCli(parsed)
  try {
    let result: unknown
    switch (command.command) {
      case 'projects': result = await listProjects(actor, command.target); break
      case 'list': result = await listCoding(actor.companyId, actor.agentId, command.target); break
      case 'read': result = await readCoding(actor.companyId, actor.agentId, command.target); break
      case 'launch': result = await launch(actor, command.target, command.options); break
      case 'send': result = await nextOperation(actor, command.target, { kind: 'send', prompt: command.prompt }); break
      case 'stop': result = await stopCodingSession({ kind: 'agent', ...actor }, command.target); break
      case 'kill': result = await killCodingSession({ kind: 'agent', ...actor }, command.target); break
      case 'cancel': result = await cancelQueuedCodingWork({ kind: 'agent', ...actor }, command.target); break
      case 'retry': result = await retryCodingSession({ kind: 'agent', ...actor }, command.target); break
      case 'cleanup': result = await nextOperation(actor, command.target, { kind: 'cleanup' }); break
      case 'publish': result = await requestPublish(actor, command.target, command.action); break
    }
    return { ok: true, exitCode: 0, text: JSON.stringify(result, null, 2) }
  } catch (error) {
    if (error instanceof HttpError) {
      const diag = await readAgentComputerDiagnostics(actor).catch(() => null)
      if (diag && !error.message.includes('[computer ')) {
        throw new HttpError(error.status, `${error.message} ${formatComputerDiagnostics(diag)}`)
      }
    }
    throw error
  }
}

function resolveCodingModelPins(row: {
  engine: CodingWork['engine']
  provider_profile: string | null
  model: string | null
  fast_model: string | null
  available_engines: string[] | null
  detected_engines: unknown
  engine_defaults: unknown
}): { providerProfile: string | null; model: string | null; fastModel: string | null } {
  // Mirror listAgentsForComputer (registry.ts:820-872): when a Claude provider profile is
  // bound, leave raw agent model/fastModel untouched so deploy/computer defaults never cross
  // into the profile's model namespace.
  if (row.provider_profile && row.engine === 'claude') {
    return { providerProfile: row.provider_profile, model: row.model, fastModel: row.fast_model }
  }
  const defaults = (row.engine_defaults && typeof row.engine_defaults === 'object'
    ? row.engine_defaults : {}) as Record<string, { model?: string; fastModel?: string } | undefined>
  const engineDefault = defaults[row.engine]
  const localCatalog = sanitizeDetectedEngines(row.detected_engines, row.available_engines ?? [])
    .find((entry) => entry.id === row.engine)?.modelCatalog
  const model = row.model ?? engineDefault?.model ?? (
    localCatalog?.prefersLocalDefault ? null
      : row.engine === 'claude' ? (process.env.CUMORA_DEFAULT_CLAUDE_MODEL?.trim() || null)
        : (process.env.CUMORA_DEFAULT_CODEX_MODEL?.trim() || null)
  )
  const fastModel = row.fast_model ?? engineDefault?.fastModel ?? null
  return { providerProfile: null, model, fastModel }
}

async function claimComputer(
  computerId: string,
  companyId: string,
  input: unknown,
  opts?: { maxConcurrentTurns?: unknown; activeWorkIds?: unknown },
): Promise<{ work: CodingWork | null; controls: CodingControlDirective[] }> {
  const inventory = (() => {
    try {
      return codingProjects(input).map((project, i) => {
        const binding = (input as Array<{ binding?: unknown }>)[i].binding
        if (!codingSha(binding) || binding.length !== 64) throw new Error()
        return { ...project, binding }
      })
    } catch { throw new HttpError(400, 'invalid coding project inventory') }
  })()
  const rawMax = typeof opts?.maxConcurrentTurns === 'number' && Number.isInteger(opts.maxConcurrentTurns)
    ? opts.maxConcurrentTurns
    : MAX_COMPUTER_CONCURRENT_TURNS
  const maxConcurrentTurns = Math.min(MAX_COMPUTER_CONCURRENT_TURNS, Math.max(1, rawMax))
  const reportedActiveWorkIds = Array.isArray(opts?.activeWorkIds)
    ? opts.activeWorkIds
        .filter((v): v is string => typeof v === 'string' && v.length > 0 && v.length <= 100)
        .slice(0, 64)
    : null

  return withOutboxTransaction(async (client) => {
    // Lock the computer row to serialize competing daemons, and update `coding_projects`
    // only when changed to avoid WAL write churn on every 30s heartbeat.
    const { rows: [comp] } = await client.query<{
      id: string; available_engines: string[]; detected_engines: unknown; engine_defaults: unknown
      coding_idle_timeout_sec: number | null; coding_max_runtime_sec: number | null
    }>(
      `SELECT id, available_engines, COALESCE(detected_engines, '[]'::jsonb) AS detected_engines,
              COALESCE(engine_defaults, '{}'::jsonb) AS engine_defaults,
              coding_idle_timeout_sec, coding_max_runtime_sec
         FROM computers WHERE id = $1 AND company_id = $2 AND revoked_at IS NULL FOR NO KEY UPDATE`,
      [computerId, companyId],
    )
    if (!comp) throw new HttpError(401, 'computer is no longer paired')
    await client.query(
      'UPDATE computers SET coding_projects = $3::jsonb WHERE id = $1 AND company_id = $2 AND coding_projects IS DISTINCT FROM $3::jsonb',
      [computerId, companyId, JSON.stringify(inventory)],
    )
    // Reconcile orphaned `running` jobs when the daemon reports its active work IDs
    // (e.g. after a crash/restart or a dropped claim response) without capping healthy
    // long-running jobs when max runtime is off.
    if (reportedActiveWorkIds !== null) {
      const { rows: orphans } = await client.query<Session & { work_id: string }>(
        `SELECT s.*, w.id AS work_id
           FROM coding_work w
           JOIN coding_sessions s ON s.id = w.session_id
          WHERE s.computer_id = $1 AND s.company_id = $2
            AND w.state = 'running'
            AND w.claimed_at < now() - interval '60 seconds'
            AND NOT (w.id = ANY($3::text[]))
          ORDER BY w.claimed_at
          LIMIT 20 FOR UPDATE OF s SKIP LOCKED`,
        [computerId, companyId, reportedActiveWorkIds],
      )
      for (const orphan of orphans) {
        const { rows: [orphanWork] } = await client.query<Work>('SELECT * FROM coding_work WHERE id = $1', [orphan.work_id])
        if (orphanWork && orphanWork.state === 'running') {
          await finishWork(client, orphan, orphanWork, {
            ok: false,
            endReason: 'cancelled',
            exitReason: 'Daemon restarted or lost job',
            detail: 'Coding daemon restarted or no longer tracks this running job. Check repository state before retrying.',
          })
        }
      }
    }
    // Surface pending stop/force-kill controls on every poll so a daemon that missed an
    // SSE event during reconnect still stops or force-kills targeted running jobs.
    const { rows: controlRows } = await client.query<{
      work_id: string; session_id: string; cancel_mode: CodingStopMode
    }>(
      `SELECT w.id AS work_id, w.session_id, w.cancel_mode
         FROM coding_work w
         JOIN coding_sessions s ON s.id = w.session_id
        WHERE s.computer_id = $1 AND s.company_id = $2
          AND w.cancel_mode IS NOT NULL
          AND (
            w.state = 'running'
            OR (w.cancel_mode = 'force' AND w.cancel_requested_at > now() - interval '10 minutes')
          )`,
      [computerId, companyId],
    )
    const controls: CodingControlDirective[] = controlRows.map((row) => ({
      workId: row.work_id,
      sessionId: row.session_id,
      mode: row.cancel_mode,
    }))

    // Sessions claim independently per session_id (enforced by idx_coding_work_active):
    // one stalled session never blocks cleanup, send, or new launches for other sessions.
    // Cleanup jobs always claim ahead of turns and never wait on the turn concurrency cap.
    const { rows: [s] } = await client.query<Session & {
      provider_profile: string | null; agent_model: string | null; agent_fast_model: string | null
    }>(
      `SELECT s.*, p.provider_profile, p.model AS agent_model, p.fast_model AS agent_fast_model
         FROM coding_sessions s
         JOIN coding_work w ON w.session_id = s.id AND w.state = 'queued'
         JOIN participants p ON p.company_id = s.company_id AND p.id = s.agent_id AND p.kind = 'agent'
        WHERE s.computer_id = $1 AND s.company_id = $2
          AND (
            w.operation->>'kind' = 'cleanup'
            OR (SELECT count(*) FROM coding_work busy
                  JOIN coding_sessions b ON b.id = busy.session_id
                 WHERE b.computer_id = $1 AND busy.state = 'running'
                   AND busy.operation->>'kind' <> 'cleanup') < $3
          )
          AND (
            w.operation->>'kind' = 'cleanup'
            OR (p.departed_at IS NULL AND p.computer_id = s.computer_id
                AND EXISTS (SELECT 1 FROM conversation_members cm
                             WHERE cm.company_id = p.company_id AND cm.participant_id = p.id AND cm.conversation_id = s.conversation_id))
          )
        ORDER BY (w.operation->>'kind' = 'cleanup') DESC, w.created_at
        LIMIT 1 FOR UPDATE OF s SKIP LOCKED`,
      [computerId, companyId, maxConcurrentTurns],
    )
    if (!s?.engine || !s.branch || !s.project_binding) return { work: null, controls }
    const work = await claimWork(client, s)
    if (!work) return { work: null, controls }
    const pins = resolveCodingModelPins({
      engine: s.engine,
      provider_profile: s.provider_profile,
      model: s.agent_model,
      fast_model: s.agent_fast_model,
      available_engines: comp.available_engines,
      detected_engines: comp.detected_engines,
      engine_defaults: comp.engine_defaults,
    })
    return {
      controls,
      work: {
        id: work.id,
        sessionId: s.id,
        projectKey: s.project_key,
        projectBinding: s.project_binding,
        repoUrl: s.repo_url ?? null,
        engine: s.engine,
        branch: s.branch,
        title: s.title,
        resumeId: s.resume_id,
        ...pins,
        idleTimeoutMs: comp.coding_idle_timeout_sec ? comp.coding_idle_timeout_sec * 1000 : null,
        maxRuntimeMs: comp.coding_max_runtime_sec ? comp.coding_max_runtime_sec * 1000 : null,
        operation: work.operation,
      },
    }
  })
}

function initialCommandForWork(s: Pick<Session, 'computer_id' | 'engine' | 'branch'>, work: Work): string | null {
  const kind = work.operation.kind
  if (!s.computer_id) {
    return kind === 'launch' ? 't3_thread_launch' : kind === 'send' ? 't3_thread_send' : null
  }
  const branch = s.branch ?? ''
  if (kind === 'launch' || kind === 'send') {
    return s.engine === 'codex' ? 'codex exec' : 'claude'
  }
  if (kind === 'push') return branch ? `git push ${branch}` : 'git push'
  if (kind === 'pr') return branch ? `gh pr create --head ${branch}` : 'gh pr create'
  if (kind === 'delete_branch') return branch ? `git push --delete ${branch}` : 'git push --delete'
  if (kind === 'cleanup') return branch ? `git worktree remove ${branch}` : 'git worktree remove'
  return null
}

async function claimWork(client: PoolClient, s: Session): Promise<Work | undefined> {
  const { rows: [work] } = await client.query<Work>(
    "UPDATE coding_work SET state = 'running', claimed_at = now() WHERE session_id = $1 AND state = 'queued' RETURNING *",
    [s.id],
  )
  if (!work) return
  if (work.publish_id) {
    await client.query("UPDATE coding_publish_requests SET state = 'running' WHERE id = $1", [work.publish_id])
  }
  const initialCmd = sanitizeCodingCommandField(initialCommandForWork(s, work))
  await client.query(
    `UPDATE coding_sessions
        SET standing = 'running',
            started_at = now(),
            finished_at = NULL,
            last_activity_at = now(),
            current_command = $2,
            recent_output = NULL,
            exit_reason = NULL,
            stderr = NULL,
            wake_after = now() + interval '30 minutes',
            version = version + 1,
            updated_at = now()
      WHERE id = $1`,
    [s.id, initialCmd],
  )
  await change(client, s)
  return work
}

export function safeCodingLink(value: unknown, serverOrigin?: string | null): string | null {
  if (typeof value !== 'string' || value.length > 2048 || /[\x00-\x1f\x7f]/.test(value)) return null
  try {
    const link = new URL(value)
    if (link.username || link.password) return null
    if (link.protocol === 'https:' && link.hostname === 'github.com') return value
    if (serverOrigin && link.protocol === 'https:' && link.origin === serverOrigin) return value
    if (/^t3code(?:-[a-z]+)?:$/.test(link.protocol)) return value
    return null
  } catch {
    return null
  }
}

async function finishWork(
  client: PoolClient,
  s: Session,
  work: Work,
  result: CodingWorkResult,
  threadId?: string,
  serverOrigin?: string | null,
) {
  const state = result.ok ? 'completed' : 'failed'
  const standing = !result.ok ? 'failed' : threadId ? 'running' : work.operation.kind === 'cleanup' ? 'closed' : 'completed'
  const shouldWake = standing !== 'running'
  const terminal = standing === 'completed' || standing === 'failed' || standing === 'closed'
  const keepCleanupReason = work.operation.kind === 'cleanup' && result.ok
  const endReason: CodingEndReason | null = result.ok ? null : (result.endReason ?? null)
  const endReasonExitLabel = endReason === 'graceful_stop'
    ? 'Stopped gracefully'
    : endReason === 'force_kill'
      ? 'Force killed'
      : endReason === 'timeout'
        ? 'Timed out'
        : endReason === 'cancelled'
          ? 'Cancelled'
          : null
  const defaultExitReason = !terminal
    ? null
    : !result.ok
      ? (endReasonExitLabel ?? 'Failed')
      : work.operation.kind === 'cleanup'
        ? 'Cleaned up'
        : 'Completed'
  const command = sanitizeCodingCommandField(result.command)
  const recentOutput = sanitizeCodingLogField(result.recentOutput, CODING_OUTPUT_MAX_CHARS)
  const exitReason = terminal ? (sanitizeCodingExitReasonField(result.exitReason) ?? defaultExitReason) : null
  const stderr = sanitizeCodingLogField(result.stderr, CODING_STDERR_MAX_CHARS)
  const activityAt = parseClampedTimestamp(result.lastActivityAt)

  await client.query('UPDATE coding_work SET state = $2 WHERE id = $1', [work.id, state])
  if (work.publish_id) {
    await client.query('UPDATE coding_publish_requests SET state = $2 WHERE id = $1', [work.publish_id, state])
  }
  await client.query(
    `UPDATE coding_sessions
        SET standing = $2,
            detail = $3,
            head_sha = COALESCE($4, head_sha),
            resume_id = COALESCE($5, resume_id),
            link = COALESCE($6, link),
            thread_id = COALESCE($7, thread_id),
            current_command = COALESCE($9, current_command),
            recent_output = COALESCE($10, recent_output),
            exit_reason = CASE WHEN $11::boolean THEN $12 ELSE NULL END,
            stderr = COALESCE($13, stderr),
            end_reason = CASE WHEN $15::boolean THEN end_reason ELSE $16 END,
            finished_at = CASE WHEN $11::boolean THEN now() ELSE NULL END,
            last_activity_at = GREATEST(COALESCE(last_activity_at, '-infinity'::timestamptz), COALESCE($14, now())),
            wake_pending = wake_pending OR $8,
            wake_after = CASE WHEN $8 THEN now() ELSE wake_after END,
            version = version + 1,
            updated_at = now(),
            last_polled_at = NULL
      WHERE id = $1`,
    [
      s.id, standing, redact(result.detail), result.headSha ?? null, result.resumeId ?? null,
      safeCodingLink(result.link, serverOrigin), threadId ?? null, shouldWake,
      command, recentOutput, terminal, exitReason, stderr, activityAt, keepCleanupReason, endReason,
    ],
  )
  await change(client, s)
}

function validateOptionalTelemetryString(value: unknown, maxRawLength: number): void {
  if (value === undefined || value === null) return
  if (typeof value !== 'string' || value.length > maxRawLength) {
    throw new HttpError(400, 'invalid coding telemetry field')
  }
}

async function reportProgress(computerId: string, companyId: string, id: string, input: CodingWorkProgress) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new HttpError(400, 'invalid coding progress payload')
  }
  validateOptionalTelemetryString(input.command, 2000)
  validateOptionalTelemetryString(input.recentOutput, 16_000)
  validateOptionalTelemetryString(input.stderr, 16_000)
  validateOptionalTelemetryString(input.lastActivityAt, 64)

  const command = sanitizeCodingCommandField(input.command)
  const recentOutput = sanitizeCodingLogField(input.recentOutput, CODING_OUTPUT_MAX_CHARS)
  const stderr = sanitizeCodingLogField(input.stderr, CODING_STDERR_MAX_CHARS)
  const activityAt = parseClampedTimestamp(input.lastActivityAt) ?? new Date()

  await withOutboxTransaction(async (client) => {
    const { rows: [s] } = await client.query<Session>(
      `SELECT s.* FROM coding_sessions s JOIN coding_work w ON w.session_id = s.id
        WHERE w.id = $1 AND s.computer_id = $2 AND s.company_id = $3 FOR UPDATE OF s`,
      [id, computerId, companyId],
    )
    if (!s) throw new HttpError(404, 'coding work not found')
    const { rows: [work] } = await client.query<Work>('SELECT * FROM coding_work WHERE id = $1', [id])
    // A late throttled progress update for an already-finished job is a clean no-op.
    if (!work || work.state !== 'running') return
    await client.query(
      `UPDATE coding_sessions
          SET current_command = COALESCE($2, current_command),
              recent_output = COALESCE($3, recent_output),
              stderr = COALESCE($4, stderr),
              last_activity_at = GREATEST(COALESCE(last_activity_at, '-infinity'::timestamptz), $5),
              version = version + 1
        WHERE id = $1`,
      [s.id, command, recentOutput, stderr, activityAt],
    )
    await change(client, s)
  })
}

async function reportComputer(computerId: string, companyId: string, id: string, input: CodingWorkResult) {
  if (typeof input?.ok !== 'boolean' || typeof input.detail !== 'string' || input.detail.length > 4000 ||
      input.endReason !== undefined && !isCodingEndReason(input.endReason) ||
      input.headSha !== undefined && !codingSha(input.headSha) ||
      input.resumeId !== undefined && (typeof input.resumeId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(input.resumeId))) {
    throw new HttpError(400, 'invalid coding work result')
  }
  validateOptionalTelemetryString(input.command, 2000)
  validateOptionalTelemetryString(input.recentOutput, 16_000)
  validateOptionalTelemetryString(input.exitReason, 2000)
  validateOptionalTelemetryString(input.stderr, 16_000)
  validateOptionalTelemetryString(input.lastActivityAt, 64)
  await withOutboxTransaction(async (client) => {
    const { rows: [s] } = await client.query<Session>(
      `SELECT s.* FROM coding_sessions s JOIN coding_work w ON w.session_id = s.id
        WHERE w.id = $1 AND s.computer_id = $2 AND s.company_id = $3 FOR UPDATE OF s`,
      [id, computerId, companyId],
    )
    if (!s) throw new HttpError(404, 'coding work not found')
    const { rows: [work] } = await client.query<Work>('SELECT * FROM coding_work WHERE id = $1', [id])
    // A daemon may retry a result after its HTTP response was lost. A finished job is immutable.
    if (work.state === 'completed' || work.state === 'failed') return
    if (work.state !== 'running') throw new HttpError(409, 'coding work has not been claimed')
    const turn = work.operation.kind === 'launch' || work.operation.kind === 'send'
    if (input.ok && turn && (!input.headSha || !input.resumeId)) {
      throw new HttpError(400, 'coding turn result requires a SHA and resume id')
    }
    await finishWork(client, s, work, {
      ok: input.ok,
      detail: stripLoneSurrogates(input.detail.replaceAll('\0', '')),
      endReason: input.ok ? undefined : input.endReason,
      headSha: turn && input.ok ? input.headSha : undefined,
      resumeId: turn ? input.resumeId : undefined,
      link: input.link,
      command: input.command,
      recentOutput: input.recentOutput,
      exitReason: input.exitReason,
      stderr: input.stderr,
      lastActivityAt: input.lastActivityAt,
    })
  })
}

export async function sweepCodingWork() {
  const killTargets: Array<{ computerId: string; sessionId: string; workId: string }> = []
  await withOutboxTransaction(async (client) => {
    const { rows } = await client.query<Session & {
      work_id: string
      unclaimable: boolean
      force_kill_expired: boolean
      host_gone: boolean
      max_runtime_exceeded: boolean
    }>(
      `SELECT s.*, w.id AS work_id,
              (w.state = 'running' AND w.cancel_mode = 'force'
               AND w.cancel_requested_at < now() - make_interval(secs => $1)) AS force_kill_expired,
              (w.state = 'running' AND s.computer_id IS NOT NULL
               AND (c.id IS NULL OR c.revoked_at IS NOT NULL
                    OR (c.status = 'offline' AND COALESCE(c.last_seen_at, c.paired_at) < now() - interval '15 minutes'))) AS host_gone,
              (w.state = 'running' AND c.coding_max_runtime_sec IS NOT NULL
               AND w.claimed_at < now() - make_interval(secs => c.coding_max_runtime_sec + 900)) AS max_runtime_exceeded,
              (w.state = 'queued' AND s.computer_id IS NOT NULL AND w.operation->>'kind' <> 'cleanup'
               AND NOT EXISTS (
                 SELECT 1 FROM computers c2
                   JOIN participants p ON p.company_id = c2.company_id AND p.id = s.agent_id
                    AND p.kind = 'agent' AND p.departed_at IS NULL AND p.computer_id = c2.id
                  WHERE c2.id = s.computer_id AND c2.company_id = s.company_id AND c2.revoked_at IS NULL
               )) AS unclaimable
         FROM coding_work w
         JOIN coding_sessions s ON s.id = w.session_id
         LEFT JOIN computers c ON c.id = s.computer_id AND c.company_id = s.company_id
        WHERE (w.state = 'running' AND w.cancel_mode = 'force'
               AND w.cancel_requested_at < now() - make_interval(secs => $1))
           OR (w.state = 'running'
               AND c.coding_max_runtime_sec IS NOT NULL
               AND w.claimed_at < now() - make_interval(secs => c.coding_max_runtime_sec + 900))
           OR (w.state = 'running' AND s.computer_id IS NULL
               AND w.claimed_at < now() - interval '1 hour')
           OR (w.state = 'running' AND s.computer_id IS NOT NULL
               AND (c.id IS NULL OR c.revoked_at IS NOT NULL
                    OR (c.status = 'offline' AND COALESCE(c.last_seen_at, c.paired_at) < now() - interval '15 minutes')))
           OR (w.state = 'queued' AND w.created_at < now() - interval '1 day')
           OR (w.state = 'queued' AND s.computer_id IS NOT NULL AND w.operation->>'kind' <> 'cleanup'
               AND NOT EXISTS (
                 SELECT 1 FROM computers c2
                   JOIN participants p ON p.company_id = c2.company_id AND p.id = s.agent_id
                    AND p.kind = 'agent' AND p.departed_at IS NULL AND p.computer_id = c2.id
                  WHERE c2.id = s.computer_id AND c2.company_id = s.company_id AND c2.revoked_at IS NULL
               ))
        ORDER BY w.created_at LIMIT 20 FOR UPDATE OF s SKIP LOCKED`,
      [FORCE_KILL_SWEEP_GRACE_SEC],
    )
    for (const s of rows) {
      const { rows: [work] } = await client.query<Work>('SELECT * FROM coding_work WHERE id = $1', [s.work_id])
      // A crash after an external mutation has an unknown outcome. Never replay it.
      const endReason: CodingEndReason = s.force_kill_expired
        ? 'force_kill'
        : s.unclaimable
          ? 'cancelled'
          : 'timeout'
      const detail = s.force_kill_expired
        ? 'Coding session force-killed (daemon did not confirm before grace period elapsed).'
        : s.unclaimable
          ? 'Coding computer was revoked or the agent moved before this job could run.'
          : s.host_gone
            ? 'Coding computer went offline or was revoked while this job was running. Check its state before retrying.'
            : work.state === 'queued'
              ? 'Coding machine did not claim this job within one day.'
              : 'Coding machine did not report a result before timeout. Check its state before retrying.'
      const exitReason = s.force_kill_expired
        ? 'Force killed (daemon unconfirmed)'
        : s.unclaimable
          ? 'Computer revoked or agent reassigned'
          : s.host_gone
            ? 'Computer offline or revoked'
            : work.state === 'queued'
              ? 'Timed out waiting to be claimed (24h)'
              : 'Timed out waiting for result'
      if (s.max_runtime_exceeded && s.computer_id && work.state === 'running') {
        await client.query(
          "UPDATE coding_work SET cancel_mode = 'force', cancel_requested_at = now() WHERE id = $1",
          [work.id],
        )
        killTargets.push({ computerId: s.computer_id, sessionId: s.id, workId: work.id })
      }
      await finishWork(client, s, work, { ok: false, endReason, detail, exitReason })
    }
  })
  for (const target of killTargets) {
    await deliverCodingControl(target.computerId, {
      action: 'kill',
      sessionId: target.sessionId,
      workId: target.workId,
    }).catch(() => {})
  }
  // Automatically reclaim worktree disk space for BYOA coding sessions (both
  // URL-cloned and pre-registered projects) left idle in completed/failed state
  // for 24 hours without active publish approvals. The daemon retains any shared
  // bare repository cache for incremental reuse.
  const reclaimed = await withOutboxTransaction(async (client) => {
    const { rows } = await client.query<Session>(SWEEP_IDLE_BYOA_SESSIONS_SQL)
    const nudges: Array<{ computerId: string | null; id: string }> = []
    for (const s of rows) {
      nudges.push(await queue(client, s, { kind: 'cleanup' }))
    }
    return nudges
  })
  await Promise.all(reclaimed.map((w) => nudgeCodingWork(w)))
}

async function dispatchT3() {
  const jobs = await withOutboxTransaction(async (client) => {
    const { rows } = await client.query<Session>(
      `SELECT s.* FROM coding_sessions s JOIN coding_work w ON w.session_id = s.id AND w.state = 'queued'
        WHERE s.server_id IS NOT NULL AND EXISTS (
          SELECT 1 FROM conversation_members cm JOIN participants p
            ON p.company_id = cm.company_id AND p.id = cm.participant_id AND p.kind = 'agent' AND p.departed_at IS NULL
           WHERE cm.company_id = s.company_id AND cm.conversation_id = s.conversation_id AND cm.participant_id = s.agent_id)
        ORDER BY w.created_at LIMIT 4 FOR UPDATE OF s SKIP LOCKED`,
    )
    // Sequential loop on one PoolClient (never Promise.all on a single pg client).
    const claimed: Array<{ s: Session; work: Work }> = []
    for (const s of rows) {
      const work = await claimWork(client, s)
      if (work) claimed.push({ s, work })
    }
    return claimed
  })
  await Promise.all(jobs.map(async ({ s, work }) => {
    if (!s.server_id) return
    let result: CodingWorkResult
    let threadId: string | undefined
    let serverOrigin: string | null = null
    try {
      const srv = await serverFor(s.company_id, s.server_id)
      serverOrigin = new URL(srv.url).origin
      const backend = t3Backend(srv)
      if (work.operation.kind === 'launch') {
        const launched = await backend.launch(s.project_key, s.title, work.operation.prompt, work.id)
        threadId = lineField(launched.threadId, 160, 'T3 thread id')
        result = { ok: true, detail: 'T3 Code thread launched', link: launched.link }
      } else if (work.operation.kind === 'send' && s.thread_id) {
        await backend.send(s.thread_id, work.operation.prompt, work.id)
        threadId = s.thread_id
        result = { ok: true, detail: 'Follow-up queued in T3 Code' }
      } else {
        throw new Error('unsupported T3 coding operation')
      }
    } catch (error) {
      const errText = error instanceof Error ? error.message : 'T3 Code request failed'
      result = {
        ok: false,
        detail: 'T3 Code did not confirm the request. Check the T3 project before retrying.',
        exitReason: 'T3 Code request failed',
        stderr: errText,
      }
    }
    await withOutboxTransaction(async (client) => {
      const { rowCount } = await client.query(
        "SELECT 1 FROM coding_sessions s JOIN coding_work w ON s.id = w.session_id WHERE s.id = $1 AND w.id = $2 AND w.state = 'running' FOR UPDATE OF s",
        [s.id, work.id],
      )
      if (rowCount) await finishWork(client, s, work, result, threadId, serverOrigin)
    })
  }))
}

async function pollT3() {
  const { rows } = await pool.query<Session>(
    `WITH due AS (
       SELECT s.id FROM coding_sessions s
        WHERE s.server_id IS NOT NULL AND s.thread_id IS NOT NULL AND s.standing <> 'closed'
          AND NOT EXISTS (SELECT 1 FROM coding_work w WHERE w.session_id = s.id AND w.state IN ('queued','running'))
          AND (
            (s.standing IN ('queued','running','waiting')
             AND (s.last_polled_at IS NULL OR s.last_polled_at < now() - interval '10 seconds'))
            OR (s.standing IN ('completed','failed')
                AND s.updated_at > now() - interval '24 hours'
                AND (s.last_polled_at IS NULL OR s.last_polled_at < now() - interval '1 minute'))
          )
        ORDER BY CASE WHEN s.standing IN ('queued','running','waiting') THEN 0 ELSE 1 END,
                 s.last_polled_at NULLS FIRST
        LIMIT 4 FOR UPDATE OF s SKIP LOCKED
     )
     UPDATE coding_sessions s SET last_polled_at = now() FROM due WHERE s.id = due.id RETURNING s.*`,
  )
  await Promise.all(rows.map(async (s) => {
    if (!s.server_id || !s.thread_id) return
    try {
      const observed = await t3Backend(await serverFor(s.company_id, s.server_id)).read(s.thread_id, s.project_key)
      const branch = typeof observed.branch === 'string'
        ? redact(observed.branch.slice(0, 240))
        : observed.branch === null ? null : s.branch
      const detail = observed.detail ?? s.detail
      const command = observed.command ?? s.current_command
      const recentOutput = observed.recentOutput ?? s.recent_output
      const terminal = observed.standing === 'completed' || observed.standing === 'failed' || observed.standing === 'closed'
      const exitReason = terminal ? (observed.exitReason ?? s.exit_reason) : null
      const stderr = observed.stderr ?? s.stderr
      const observedActivity = parseClampedTimestamp(observed.lastActivityAt)
      const startedAt = parseClampedTimestamp(observed.startedAt)
      const activityChanged = Boolean(
        observedActivity && (!s.last_activity_at || observedActivity.getTime() > s.last_activity_at.getTime()),
      )
      const primaryChanged = s.standing !== observed.standing || s.branch !== branch || s.detail !== detail
      const telemetryChanged = command !== s.current_command || recentOutput !== s.recent_output ||
        exitReason !== s.exit_reason || stderr !== s.stderr || activityChanged
      if (!primaryChanged && !telemetryChanged) return
      await withOutboxTransaction(async (client) => {
        const wake = observed.standing !== s.standing && !['queued', 'running'].includes(observed.standing)
        // Explicit monotonic `version` CAS prevents unrelated `wake_pending`/VACUUM updates from dropping status transitions.
        const { rowCount } = await client.query(
          `UPDATE coding_sessions
              SET standing = $2,
                  branch = $3,
                  detail = $4,
                  current_command = $7,
                  recent_output = $8,
                  exit_reason = $9,
                  stderr = $10,
                  started_at = COALESCE(started_at, $11),
                  finished_at = CASE WHEN $12::boolean THEN COALESCE(finished_at, now()) ELSE NULL END,
                  last_activity_at = GREATEST(COALESCE(last_activity_at, '-infinity'::timestamptz), COALESCE($13, now())),
                  wake_pending = wake_pending OR $5,
                  wake_after = CASE WHEN $5 THEN now() ELSE wake_after END,
                  version = version + 1,
                  updated_at = CASE WHEN $14::boolean THEN now() ELSE updated_at END
            WHERE id = $1 AND version = $6`,
          [
            s.id, observed.standing, branch, detail, wake, s.version,
            command, recentOutput, exitReason, stderr, startedAt, terminal, observedActivity, primaryChanged,
          ],
        )
        if (rowCount) await change(client, s)
      })
    } catch { console.warn('[coding] T3 status unavailable; will retry') }
  }))
}

export type CodingWakeKind = 'change' | 'waiting_again' | 'undecided' | 'running_quiet'

export interface CodingWakeBrief {
  title: string
  body: string
  source: 'coding'
}

/** Build the manager wake brief for coding status changes and periodic reminders.
 *  Prompting discipline: inspect before acting, never
 *  answer with secrets/credentials unless asked by a person in the room, point
 *  owners to the room's Coding tab without raw internal links, and never panic-
 *  cancel a quiet running session without a confirmed blocker. */
export function buildCodingWakeBrief(
  kind: CodingWakeKind,
  conversationId: string,
  sessions: ReadonlyArray<{ id: string; standing: CodingStanding; backend: 'byoa' | 't3' }>,
): CodingWakeBrief {
  const count = sessions.length
  const many = count !== 1
  if (kind === 'running_quiet') {
    const mins = Math.round(CODING_RUNNING_REMINDER_MS / 60_000)
    return {
      source: 'coding',
      title: many ? 'Coding sessions are still running' : 'A coding session is still running',
      body:
        `${count} coding session${many ? 's have' : ' has'} had no recorded activity for at least ${mins} minutes. ` +
        `Run \`cumora coding list ${conversationId}\` and \`cumora coding read <session>\` to inspect recent activity. ` +
        'Do not cancel, restart, or report a session just because it is quiet. Act only on a confirmed blocker, in this room.',
    }
  }
  if (kind === 'waiting_again') {
    return {
      source: 'coding',
      title: many ? 'Coding sessions still wait' : 'A coding session still waits',
      body:
        `${count} coding session${many ? 's still wait' : ' still waits'} for an answer or approval. ` +
        `Run \`cumora coding list ${conversationId}\` and \`cumora coding read <session>\`. ` +
        'Never answer with a secret or a credential unless a person in this room tells you to. ' +
        'Answer what is yours to give, or tell this room its title and project and that it is in the room’s Coding tab.',
    }
  }
  if (kind === 'undecided') {
    return {
      source: 'coding',
      title: many ? 'Coding sessions wait for your decision' : 'A coding session waits for your decision',
      body:
        `${count} coding session${many ? 's' : ''} came to rest and ${many ? 'are' : 'is'} still open. ` +
        `Run \`cumora coding list ${conversationId}\` and \`cumora coding read <session>\`, then for each, ${CODING_DECIDE}`,
    }
  }
  const waiting = sessions.some((s) => s.standing === 'waiting')
  const failed = sessions.some((s) => s.standing === 'failed')
  const one = count === 1 ? sessions[0] : null
  const inspect = one
    ? `Run \`cumora coding read ${one.id}\``
    : `Run \`cumora coding list ${conversationId}\` and \`cumora coding read <session>\``
  if (waiting) {
    return {
      source: 'coding',
      title: many ? 'Coding sessions need attention' : 'A coding session needs attention',
      body:
        `${inspect}. Never answer with a secret or a credential unless a person in this room tells you to. ` +
        'Answer what is yours to give, or ask this room — name its title and project and note that it is in the room’s Coding tab.',
    }
  }
  return {
    source: 'coding',
    title: failed
      ? (many ? 'Coding sessions finished with failures' : 'A coding session failed')
      : (many ? 'Coding sessions finished' : 'A coding session completed'),
    body:
      `${inspect}${failed ? ' (check `detail` and `computer` for exact stderr, internet/compatibility mode, and GitHub auth status — do not guess)' : ''} and tell this room how it went in a short message, unless you already did. ` +
      `Then ${CODING_DECIDE}`,
  }
}

async function wakeManagers() {
  // Persist the next reminder horizon before dispatch so replicas and restarts share the wake budget.
  const { rows } = await pool.query<{
    agent_id: string
    conversation_id: string
    sessions: Array<{ id: string; standing: CodingStanding; backend: 'byoa' | 't3' }>
  }>(
    `WITH due AS (
       SELECT s.company_id, s.agent_id, s.conversation_id
         FROM coding_sessions s JOIN participants p
           ON p.id = s.agent_id AND p.company_id = s.company_id AND p.kind = 'agent' AND p.departed_at IS NULL
         JOIN conversation_members cm ON cm.company_id = s.company_id AND cm.participant_id = s.agent_id AND cm.conversation_id = s.conversation_id
        WHERE s.wake_pending AND s.wake_after <= now()
        GROUP BY s.company_id, s.agent_id, s.conversation_id ORDER BY min(s.wake_after) LIMIT 4
     ), claimed AS (
       UPDATE coding_sessions s
          SET wake_pending = false,
              wake_after = now() + CASE
                WHEN s.standing = 'waiting' THEN interval '3 hours'
                ELSE interval '30 minutes'
              END
         FROM due
        WHERE s.company_id = due.company_id AND s.agent_id = due.agent_id
          AND s.conversation_id = due.conversation_id AND s.wake_pending
        RETURNING s.id, s.agent_id, s.conversation_id, s.standing,
                  CASE WHEN s.computer_id IS NOT NULL THEN 'byoa' ELSE 't3' END AS backend
     )
     SELECT agent_id, conversation_id,
            jsonb_agg(jsonb_build_object('id', id, 'standing', standing, 'backend', backend)) AS sessions
       FROM claimed GROUP BY agent_id, conversation_id`,
  )
  await Promise.all(rows.map(async (recipient) => {
    const brief = buildCodingWakeBrief('change', recipient.conversation_id, recipient.sessions)
    const woke = await wakeAgent(recipient.agent_id, 'manual', recipient.conversation_id, null, {
      backgroundBrief: brief,
    }).catch(() => false)
    if (!woke) {
      await pool.query(
        "UPDATE coding_sessions SET wake_pending = true, wake_after = now() + interval '1 minute' WHERE id = ANY($1::text[])",
        [recipient.sessions.map((s) => s.id)],
      )
    }
  }))
}

async function remindCodingSessions() {
  // Periodic reminders: quiet running runs (30m), waiting questions/approvals (3h -> 6h),
  // and undecided resting sessions (30m -> 3h -> 6h, capped at 7 days so archived history stays quiet).
  const { rows } = await pool.query<{
    agent_id: string
    conversation_id: string
    reminder_kind: 'running_quiet' | 'waiting_again' | 'undecided'
    sessions: Array<{ id: string; standing: CodingStanding; backend: 'byoa' | 't3' }>
  }>(
    `WITH eligible AS (
       SELECT s.id, s.company_id, s.agent_id, s.conversation_id, s.standing, s.updated_at,
              CASE WHEN s.computer_id IS NOT NULL THEN 'byoa' ELSE 't3' END AS backend,
              CASE
                WHEN s.standing = 'running' THEN 'running_quiet'
                WHEN s.standing = 'waiting' THEN 'waiting_again'
                ELSE 'undecided'
              END AS reminder_kind
         FROM coding_sessions s
         JOIN participants p ON p.id = s.agent_id AND p.company_id = s.company_id AND p.kind = 'agent' AND p.departed_at IS NULL
         JOIN conversation_members cm ON cm.company_id = s.company_id AND cm.participant_id = s.agent_id AND cm.conversation_id = s.conversation_id
        WHERE NOT s.wake_pending
          AND s.wake_after <= now()
          AND s.updated_at > now() - interval '7 days'
          AND (
            (s.standing = 'running' AND COALESCE(s.last_activity_at, s.updated_at) <= now() - interval '30 minutes')
            OR (s.standing = 'waiting' AND s.updated_at <= now() - interval '3 hours')
            OR (s.standing IN ('completed', 'failed')
                AND s.updated_at <= now() - interval '30 minutes'
                AND NOT EXISTS (SELECT 1 FROM coding_work w WHERE w.session_id = s.id AND w.state IN ('queued', 'running'))
                AND NOT EXISTS (SELECT 1 FROM coding_publish_requests r WHERE r.session_id = s.id AND r.state IN ('pending', 'queued', 'running')))
          )
     ), due AS (
       SELECT company_id, agent_id, conversation_id, reminder_kind
         FROM eligible
        GROUP BY company_id, agent_id, conversation_id, reminder_kind
        ORDER BY min(updated_at)
        LIMIT 4
     ), claimed AS (
       UPDATE coding_sessions s
          SET wake_after = now() + CASE
                WHEN e.reminder_kind = 'running_quiet' THEN interval '30 minutes'
                WHEN e.reminder_kind = 'waiting_again' THEN interval '6 hours'
                WHEN s.updated_at > now() - interval '3 hours' THEN interval '3 hours'
                ELSE interval '6 hours'
              END
         FROM eligible e
         JOIN due d ON d.company_id = e.company_id AND d.agent_id = e.agent_id
                   AND d.conversation_id = e.conversation_id AND d.reminder_kind = e.reminder_kind
        WHERE s.id = e.id AND NOT s.wake_pending AND s.wake_after <= now()
        RETURNING s.id, s.agent_id, s.conversation_id, s.standing, e.backend, e.reminder_kind
     )
     SELECT agent_id, conversation_id, reminder_kind,
            jsonb_agg(jsonb_build_object('id', id, 'standing', standing, 'backend', backend)) AS sessions
       FROM claimed
      GROUP BY agent_id, conversation_id, reminder_kind`,
  )
  await Promise.all(rows.map(async (recipient) => {
    const brief = buildCodingWakeBrief(recipient.reminder_kind, recipient.conversation_id, recipient.sessions)
    const woke = await wakeAgent(recipient.agent_id, 'manual', recipient.conversation_id, null, {
      backgroundBrief: brief,
    }).catch(() => false)
    if (!woke) {
      await pool.query(
        "UPDATE coding_sessions SET wake_after = now() + interval '1 minute' WHERE id = ANY($1::text[])",
        [recipient.sessions.map((s) => s.id)],
      )
    }
  }))
}

async function runLockedJob(lockKey: number, fn: () => Promise<void>): Promise<void> {
  const lease = await pool.connect()
  let destroyOnRelease = false
  try {
    const { rows: [lock] } = await lease.query<{ acquired: boolean }>('SELECT pg_try_advisory_lock(174937, $1) AS acquired', [lockKey])
    if (!lock.acquired) return
    try {
      await fn()
    } finally {
      await lease.query('SELECT pg_advisory_unlock(174937, $1)', [lockKey]).catch(() => { destroyOnRelease = true })
    }
  } finally {
    // Destroy the connection if unlock failed so a leaked session advisory lock never returns to the pool.
    lease.release(destroyOnRelease)
  }
}

export function startCodingPoller(): () => Promise<void> {
  let stopped = false
  let fastInFlight: Promise<void> | null = null
  let slowInFlight: Promise<void> | null = null

  // Separate fast DB-only sweep from slow external T3 HTTP / manager wake jobs so a
  // slow T3 server can never starve DB maintenance across tenants.
  const fastHandle = setInterval(() => {
    if (stopped || fastInFlight) return
    fastInFlight = runLockedJob(17, sweepCodingWork)
      .catch(() => console.warn('[coding] fast sweep failed; will retry'))
      .finally(() => { fastInFlight = null })
  }, 5_000)
  fastHandle.unref()

  const slowHandle = setInterval(() => {
    if (stopped || slowInFlight) return
    slowInFlight = runLockedJob(18, async () => {
      const outcomes = await Promise.allSettled([dispatchT3(), pollT3(), wakeManagers(), remindCodingSessions()])
      if (outcomes.some((o) => o.status === 'rejected')) console.warn('[coding] a network poll job failed; will retry')
    })
      .catch(() => console.warn('[coding] network poller failed; will retry'))
      .finally(() => { slowInFlight = null })
  }, 5_000)
  slowHandle.unref()

  return async () => {
    stopped = true
    clearInterval(fastHandle)
    clearInterval(slowHandle)
    await Promise.race([
      Promise.allSettled([fastInFlight, slowInFlight]),
      new Promise((r) => setTimeout(r, 8_000)),
    ])
  }
}

type AuthRequest = Request & AuthedRequest

export function registerCodingRoutes(api: Router, auth: {
  requireCompany: (req: AuthRequest) => Promise<{ companyId: string; userId: string }>
  requireCompanyRole: (req: AuthRequest) => Promise<{ companyId: string; userId: string }>
  requireDevice: (req: AuthRequest) => Promise<{ companyId: string; computerId: string }>
}) {
  // Coupling RFC1918/Tailscale T3 connectivity directly to `users.is_admin` guarantees
  // non-instance admins can never register internal network endpoints.
  const requireOperator = async (req: AuthRequest) => {
    const { companyId, userId } = await auth.requireCompanyRole(req)
    const { rowCount } = await pool.query('SELECT 1 FROM users WHERE id = $1 AND is_admin AND deleted_at IS NULL', [userId])
    if (!rowCount) throw new HttpError(403, 'T3 destinations are configured by a Cumora instance administrator')
    return companyId
  }

  api.get('/conversations/:id/coding', async (req: AuthRequest, res: Response) => {
    const { companyId, userId } = await auth.requireCompany(req)
    res.json({ sessions: await listCoding(companyId, userId, String(req.params.id)) })
  })
  api.get('/coding/sessions/:id', async (req: AuthRequest, res: Response) => {
    const { companyId, userId } = await auth.requireCompany(req)
    res.json(await readCoding(companyId, userId, String(req.params.id)))
  })
  api.post('/coding/sessions/:id/stop', async (req: AuthRequest, res: Response) => {
    const { companyId, userId } = await auth.requireCompanyRole(req)
    res.json(await stopCodingSession({ kind: 'admin', companyId, userId }, String(req.params.id)))
  })
  api.post('/coding/sessions/:id/kill', async (req: AuthRequest, res: Response) => {
    const { companyId, userId } = await auth.requireCompanyRole(req)
    if (req.body?.confirm !== true) {
      throw new HttpError(400, 'confirm: true is required to force kill a coding session')
    }
    res.json(await killCodingSession({ kind: 'admin', companyId, userId }, String(req.params.id)))
  })
  api.post('/coding/sessions/:id/queued/cancel', async (req: AuthRequest, res: Response) => {
    const { companyId, userId } = await auth.requireCompanyRole(req)
    res.json(await cancelQueuedCodingWork({ kind: 'admin', companyId, userId }, String(req.params.id)))
  })
  api.post('/coding/sessions/:id/retry', async (req: AuthRequest, res: Response) => {
    const { companyId, userId } = await auth.requireCompanyRole(req)
    res.json(await retryCodingSession({ kind: 'admin', companyId, userId }, String(req.params.id)))
  })
  api.post('/coding/sessions/:id/cancel', async (req: AuthRequest, res: Response) => {
    const { companyId, userId } = await auth.requireCompanyRole(req)
    const sessionId = String(req.params.id)
    // For active T3 Code sessions, interrupt the remote thread BEFORE closing in DB
    // so closing never silently abandons a live remote thread or marks it closed on RPC failure.
    const { rows: [precheck] } = await pool.query<Session & { has_running_work: boolean }>(
      `SELECT s.*,
              EXISTS (SELECT 1 FROM coding_work w WHERE w.session_id = s.id AND w.state = 'running') AS has_running_work
         FROM coding_sessions s
        WHERE s.company_id = $1 AND s.id = $2`,
      [companyId, sessionId],
    )
    if (!precheck) throw new HttpError(404, 'coding session not found')
    await roomMember(companyId, userId, precheck.conversation_id, 'coding session not found')
    if (
      precheck.server_id &&
      precheck.thread_id &&
      precheck.standing !== 'closed' &&
      (precheck.has_running_work || precheck.standing === 'running' || precheck.standing === 'queued' || precheck.standing === 'waiting')
    ) {
      const srv = await serverFor(precheck.company_id, precheck.server_id)
      await t3Backend(srv).interrupt(precheck.thread_id).catch(() => {
        throw new HttpError(502, 'T3 Code did not confirm stop request before closing')
      })
    }
    const outcome = await withOutboxTransaction(async (client) => {
      const { rows: [s] } = await client.query<Session>(
        'SELECT * FROM coding_sessions WHERE company_id = $1 AND id = $2 FOR UPDATE',
        [companyId, sessionId],
      )
      if (!s) throw new HttpError(404, 'coding session not found')
      await roomMember(companyId, userId, s.conversation_id, 'coding session not found')
      // Dismiss any pending approval cards when cancelling a session so decider badges do not stick.
      const { rows: staleAsks } = await client.query<{ message_id: string }>(
        "UPDATE coding_publish_requests SET state = 'stale' WHERE session_id = $1 AND state = 'pending' RETURNING message_id",
        [s.id],
      )
      const askIds = staleAsks.map((r) => r.message_id).filter(Boolean)
      if (askIds.length) {
        await client.query(
          `UPDATE message_asks
              SET dismissed_by = $2, dismissed_at = NOW(), dismissed_reason = 'coding session cancelled', rev = rev + 1
            WHERE message_id = ANY($1::text[]) AND answered_at IS NULL AND dismissed_at IS NULL`,
          [askIds, userId],
        )
      }
      const { rows: [runningWork] } = await client.query<{ id: string }>(
        `UPDATE coding_work
            SET state = 'failed', cancel_mode = 'force', cancel_requested_at = now()
          WHERE session_id = $1 AND state = 'running'
          RETURNING id`,
        [s.id],
      )
      const { rows: [queuedWork] } = await client.query<{ operation: CodingOperation }>(
        `UPDATE coding_work
            SET state = 'failed', cancel_mode = 'graceful', cancel_requested_at = now()
          WHERE session_id = $1 AND state = 'queued'
          RETURNING operation`,
        [s.id],
      )
      const neverCreatedWorktree = !runningWork && !s.head_sha && !s.resume_id && queuedWork?.operation.kind === 'launch'
      const wasActive = Boolean(runningWork || queuedWork || s.standing === 'running' || s.standing === 'queued' || s.standing === 'waiting')
      if (wasActive) {
        await client.query(
          `UPDATE coding_sessions
              SET end_reason = COALESCE(end_reason, 'cancelled')
            WHERE id = $1`,
          [s.id],
        )
      }
      if (s.computer_id && s.standing !== 'closed' && !neverCreatedWorktree) {
        const { rowCount: alive } = await client.query(
          'SELECT 1 FROM computers WHERE id = $1 AND company_id = $2 AND revoked_at IS NULL',
          [s.computer_id, s.company_id],
        )
        if (alive) {
          const cleanupWork = await queue(client, s, { kind: 'cleanup' })
          return {
            cleanupWork,
            killTarget: runningWork ? { computerId: s.computer_id, sessionId: s.id, workId: runningWork.id } : null,
          }
        }
      }
      await client.query(
        `UPDATE coding_sessions
            SET standing = 'closed',
                end_reason = CASE WHEN $2 THEN COALESCE(end_reason, 'cancelled') ELSE end_reason END,
                detail = 'Closed by workspace admin',
                exit_reason = 'Closed by workspace admin',
                finished_at = now(),
                last_activity_at = now(),
                version = version + 1,
                updated_at = now()
          WHERE id = $1`,
        [s.id, wasActive],
      )
      await change(client, s)
      return {
        cleanupWork: null,
        killTarget: runningWork && s.computer_id
          ? { computerId: s.computer_id, sessionId: s.id, workId: runningWork.id }
          : null,
      }
    })
    if (outcome.killTarget) {
      await deliverCodingControl(outcome.killTarget.computerId, {
        action: 'kill',
        sessionId: outcome.killTarget.sessionId,
        workId: outcome.killTarget.workId,
      }).catch(() => {
        console.warn('[coding] immediate kill signal during close failed; daemon poll will apply it')
      })
    }
    await nudgeCodingWork(outcome.cleanupWork)
    res.json({ ok: true })
  })
  api.get('/coding/servers', async (req: AuthRequest, res: Response) => {
    const companyId = await requireOperator(req)
    const { rows } = await pool.query('SELECT id, label, url FROM coding_servers WHERE company_id = $1 ORDER BY label', [companyId])
    res.json({ servers: rows })
  })
  api.post('/coding/servers', async (req: AuthRequest, res: Response) => {
    const companyId = await requireOperator(req)
    const label = lineField(req.body?.label, 80, 'label')
    const rawUrl = lineField(req.body?.url, 2048, 'url')
    const { url } = await resolveT3Target(rawUrl)
    const token = req.body?.token
    if (typeof token !== 'string' || !/^[\x21-\x7e]{1,8192}$/.test(token)) throw new HttpError(400, 'invalid T3 token')
    const server = { id: randomUUID(), company_id: companyId, url: url.href }
    const sealed = sealToken(token, server)
    await withOutboxTransaction(async (client) => {
      await client.query('SELECT id FROM companies WHERE id = $1 FOR UPDATE', [companyId])
      const { rowCount } = await client.query(
        `INSERT INTO coding_servers(id,company_id,label,url,sealed_token)
         SELECT $1,$2,$3,$4,$5 WHERE (SELECT count(*) FROM coding_servers WHERE company_id = $2) < 10`,
        [server.id, companyId, label, server.url, sealed],
      )
      if (!rowCount) throw new HttpError(409, 'the workspace already has 10 coding servers')
    })
    res.status(201).json({ id: server.id, label, url: server.url })
  })
  api.delete('/coding/servers/:id', async (req: AuthRequest, res: Response) => {
    const companyId = await requireOperator(req)
    const { rowCount } = await pool.query('DELETE FROM coding_servers WHERE company_id = $1 AND id = $2', [companyId, req.params.id])
    if (!rowCount) throw new HttpError(404, 'coding server not found')
    res.json({ ok: true })
  })
  api.get('/coding/trust', async (req: AuthRequest, res: Response) => {
    const { companyId } = await auth.requireCompanyRole(req)
    const { rows } = await pool.query(
      `SELECT conversation_id AS "conversationId", agent_id AS "agentId", computer_id AS "computerId",
              project_key AS "projectKey", granted_by AS "grantedBy", created_at AS "createdAt"
         FROM coding_trust WHERE company_id = $1 ORDER BY created_at DESC LIMIT 200`,
      [companyId],
    )
    res.json({ grants: rows })
  })
  api.delete('/coding/trust', async (req: AuthRequest, res: Response) => {
    const { companyId } = await auth.requireCompanyRole(req)
    const { conversationId, agentId, projectKey } = (req.body ?? {}) as Record<string, unknown>
    const { rowCount } = await pool.query(
      `DELETE FROM coding_trust
        WHERE company_id = $1
          AND ($2::text IS NULL OR conversation_id = $2)
          AND ($3::text IS NULL OR agent_id = $3)
          AND ($4::text IS NULL OR project_key = $4)`,
      [
        companyId,
        typeof conversationId === 'string' ? conversationId : null,
        typeof agentId === 'string' ? agentId : null,
        typeof projectKey === 'string' ? projectKey : null,
      ],
    )
    res.json({ revoked: rowCount ?? 0 })
  })
  api.put('/coding/sessions/:id/trust', async (req: AuthRequest, res: Response) => {
    const { companyId, userId } = await auth.requireCompanyRole(req)
    const enabled = req.body?.enabled
    if (typeof enabled !== 'boolean') throw new HttpError(400, 'enabled must be a boolean')
    const sessionId = String(req.params.id)
    await withOutboxTransaction(async (client) => {
      // Lock active owner/admin membership first (matching DELETE /companies/:id/members order).
      const { rowCount: adminOk } = await client.query(
        `SELECT 1 FROM company_members m
           JOIN participants p ON p.id = m.user_id AND p.company_id = m.company_id AND p.kind = 'human' AND p.departed_at IS NULL
           JOIN users u ON u.id = p.id AND u.deleted_at IS NULL
          WHERE m.company_id = $1 AND m.user_id = $2 AND m.role IN ('owner','admin') FOR SHARE OF m`,
        [companyId, userId],
      )
      if (!adminOk) throw new HttpError(403, 'a workspace owner or admin must manage coding trust')
      const { rows: [s] } = await client.query<Session>(
        'SELECT * FROM coding_sessions WHERE company_id = $1 AND id = $2 FOR SHARE',
        [companyId, sessionId],
      )
      if (!s?.computer_id || !s.project_binding) throw new HttpError(404, 'BYOA coding session not found')
      const { rowCount: inRoom } = await client.query(
        `SELECT 1 FROM conversation_members cm
          WHERE cm.company_id = $1 AND cm.conversation_id = $2 AND cm.participant_id = $3`,
        [companyId, s.conversation_id, userId],
      )
      if (!inRoom) throw new HttpError(404, 'BYOA coding session not found')
      if (enabled) {
        const { rows: [comp] } = await client.query<{ credential_hash: string | null }>(
          'SELECT credential_hash FROM computers WHERE id = $1 AND company_id = $2 AND revoked_at IS NULL',
          [s.computer_id, companyId],
        )
        if (!comp?.credential_hash) throw new HttpError(409, 'coding computer is revoked or unpaired')
        await client.query(
          `INSERT INTO coding_trust(
             company_id, conversation_id, agent_id, computer_id, project_key, project_binding,
             computer_credential_hash, granted_by
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
           ON CONFLICT (company_id, conversation_id, agent_id, computer_id, project_key, project_binding)
           DO UPDATE SET computer_credential_hash = EXCLUDED.computer_credential_hash,
                         granted_by = EXCLUDED.granted_by, created_at = now()`,
          [companyId, s.conversation_id, s.agent_id, s.computer_id, s.project_key, s.project_binding, comp.credential_hash, userId],
        )
      } else {
        await client.query(
          `DELETE FROM coding_trust
            WHERE company_id = $1 AND conversation_id = $2 AND agent_id = $3
              AND computer_id = $4 AND project_key = $5 AND project_binding = $6`,
          [companyId, s.conversation_id, s.agent_id, s.computer_id, s.project_key, s.project_binding],
        )
      }
      await change(client, s)
    })
    res.json({ enabled })
  })
  api.post('/computers/me/coding/claim', async (req: AuthRequest, res: Response) => {
    const { companyId, computerId } = await auth.requireDevice(req)
    res.json(await claimComputer(computerId, companyId, req.body?.projects, {
      maxConcurrentTurns: req.body?.maxConcurrentTurns,
      activeWorkIds: req.body?.activeWorkIds,
    }))
  })
  api.post('/computers/me/coding/work/:id/progress', async (req: AuthRequest, res: Response) => {
    const { companyId, computerId } = await auth.requireDevice(req)
    await reportProgress(computerId, companyId, String(req.params.id), req.body)
    res.json({ ok: true })
  })
  api.post('/computers/me/coding/work/:id/result', async (req: AuthRequest, res: Response) => {
    const { companyId, computerId } = await auth.requireDevice(req)
    await reportComputer(computerId, companyId, String(req.params.id), req.body)
    res.json({ ok: true })
  })
}
