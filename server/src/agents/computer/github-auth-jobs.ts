/** Ephemeral Redis coordinator for web-initiated GitHub login (Device Flow and
 *  one-time PAT delivery) and disconnect on a paired BYOA computer.
 *
 *  Security boundaries:
 *  - Tokens are NEVER stored in Postgres and NEVER published on the SSE control bus.
 *  - PAT tokens are sealed with AES-256-GCM bound to `(computerId, jobId)`, stored in
 *    Redis for at most 60s, and atomically `GETDEL`-ed on the owning daemon's first claim.
 *  - Device Flow tokens never touch the Cumora server at all: the daemon exchanges
 *    the device code directly with GitHub and writes `~/.cumora/coding-github.json` (0600). */
import { createCipheriv, createDecipheriv, createHmac, randomBytes, randomUUID } from 'node:crypto'
import {
  GITHUB_AUTH_DEVICE_TTL_SECONDS,
  GITHUB_AUTH_LOGOUT_TTL_SECONDS,
  GITHUB_AUTH_PAT_SECRET_TTL_SECONDS,
  GITHUB_AUTH_PAT_TTL_SECONDS,
  GITHUB_AUTH_QUEUE_TIMEOUT_MS,
  sanitizeGithubLogin,
  type GithubAuthJob,
  type GithubAuthJobMode,
  type GithubAuthJobStatus,
} from '../../../../shared/github-auth.js'
import { env } from '../../env.js'
import { redis } from '../../redis.js'

export interface GithubAuthJobRecord extends GithubAuthJob {
  companyId: string
  computerId: string
  /** Epoch milliseconds when this job was queued; used to fast-fail unclaimed jobs. */
  createdAt?: number
}

export const GITHUB_AUTH_QUEUE_TIMEOUT_ERROR =
  'The daemon did not pick up this request in time. It may be running an outdated version or have lost its connection — update or restart the daemon and try again.'

const jobKey = (id: string) => `cumora:github-auth:job:${id}`
const activeKey = (computerId: string) => `cumora:github-auth:active:${computerId}`
const patKey = (id: string) => `cumora:github-auth:pat:${id}`

const USER_CODE = /^[A-Z0-9-]{4,32}$/i
const PAT_FORMAT = /^[\x21-\x7e]{10,4096}$/
const TOKEN_REDACT = /\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)\b/g

function patKeyBytes(): Buffer {
  return createHmac('sha256', env.AGENT_RUNTIME_SECRET)
    .update('cumora:computer-github-pat-v1')
    .digest()
}

function sealPat(token: string, computerId: string, jobId: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', patKeyBytes(), iv)
  cipher.setAAD(Buffer.from(`${computerId}:${jobId}`))
  const ciphertext = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()])
  return [iv, cipher.getAuthTag(), ciphertext].map((part) => part.toString('base64url')).join('.')
}

function unsealPat(sealed: string, computerId: string, jobId: string): string | null {
  const parts = sealed.split('.')
  if (parts.length !== 3) return null
  try {
    const [iv, tag, data] = parts.map((part) => Buffer.from(part, 'base64url'))
    const decipher = createDecipheriv('aes-256-gcm', patKeyBytes(), iv)
    decipher.setAAD(Buffer.from(`${computerId}:${jobId}`))
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8')
  } catch {
    return null
  }
}

function ttlFor(mode: GithubAuthJobMode): number {
  if (mode === 'device') return GITHUB_AUTH_DEVICE_TTL_SECONDS
  if (mode === 'pat') return GITHUB_AUTH_PAT_TTL_SECONDS
  return GITHUB_AUTH_LOGOUT_TTL_SECONDS
}

function sanitizeError(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  const clean = raw
    .replace(TOKEN_REDACT, '<redacted>')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, 400)
  return clean || undefined
}

function sanitizeVerificationUri(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined
  try {
    const parsed = new URL(raw.trim())
    if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'github.com') return undefined
    if (!parsed.pathname.startsWith('/login/device')) return undefined
    return parsed.href
  } catch {
    return undefined
  }
}

export function isValidGithubPatInput(token: unknown): token is string {
  return typeof token === 'string' && PAT_FORMAT.test(token.trim())
}

export function publicGithubAuthJob(record: GithubAuthJobRecord): GithubAuthJob {
  const { id, mode, status, userCode, verificationUri, expiresAt, login, error } = record
  return {
    id,
    mode,
    status,
    ...(userCode ? { userCode } : {}),
    ...(verificationUri ? { verificationUri } : {}),
    ...(expiresAt ? { expiresAt } : {}),
    ...(login ? { login } : {}),
    ...(error ? { error } : {}),
  }
}

async function readRawGithubAuthJob(id: string): Promise<GithubAuthJobRecord | null> {
  const raw = await redis.get(jobKey(id))
  return raw ? JSON.parse(raw) as GithubAuthJobRecord : null
}

/** Atomically fail a job that stayed `queued` past `queueTimeoutMs` and purge
 *  any waiting sealed PAT so an old or half-open daemon never stalls callers
 *  until the full client timeout. Uses CAS so a concurrent daemon claim wins. */
async function expireQueuedGithubAuthJob(
  job: GithubAuthJobRecord,
  now: number,
  queueTimeoutMs: number,
): Promise<GithubAuthJobRecord> {
  if (job.status !== 'queued' || typeof job.createdAt !== 'number' || now - job.createdAt < queueTimeoutMs) {
    return job
  }
  const next: GithubAuthJobRecord = {
    ...job,
    status: 'failed',
    error: GITHUB_AUTH_QUEUE_TIMEOUT_ERROR,
  }
  const saved = await redis.eval(
    `local raw = redis.call('GET', KEYS[1])
     if not raw or raw ~= ARGV[1] then return 0 end
     redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
     redis.call('DEL', KEYS[3])
     if redis.call('GET', KEYS[2]) == ARGV[4] then
       redis.call('DEL', KEYS[2])
     end
     return 1`,
    3, jobKey(job.id), activeKey(job.computerId), patKey(job.id),
    JSON.stringify(job), JSON.stringify(next), String(ttlFor(job.mode)), job.id,
  )
  if (saved) return next
  return (await readRawGithubAuthJob(job.id)) ?? next
}

export async function getGithubAuthJob(
  id: string,
  options: { now?: number; queueTimeoutMs?: number } = {},
): Promise<GithubAuthJobRecord | null> {
  const job = await readRawGithubAuthJob(id)
  if (!job) return null
  return expireQueuedGithubAuthJob(
    job,
    options.now ?? Date.now(),
    options.queueTimeoutMs ?? GITHUB_AUTH_QUEUE_TIMEOUT_MS,
  )
}

/** Start a GitHub auth job for one computer. If an earlier job is still open on
 *  the same computer (for example a closed browser tab left a Device Flow open),
 *  it is cleanly cancelled and its id is returned in `replacedJobId` so the
 *  caller can signal the daemon to stop polling it. */
export async function startGithubAuthJob(args: {
  computerId: string
  companyId: string
  mode: GithubAuthJobMode
  patToken?: string
  now?: number
}): Promise<{ job: GithubAuthJobRecord; replacedJobId: string | null }> {
  const { computerId, companyId, mode } = args
  if (mode === 'pat' && !isValidGithubPatInput(args.patToken)) {
    throw new Error('invalid GitHub personal access token format')
  }
  const ttl = ttlFor(mode)
  const job: GithubAuthJobRecord = {
    id: randomUUID(),
    companyId,
    computerId,
    mode,
    status: 'queued',
    createdAt: args.now ?? Date.now(),
  }

  let replacedJobId: string | null = null
  const previousId = await redis.get(activeKey(computerId))
  if (previousId) {
    replacedJobId = previousId
    const prev = await readRawGithubAuthJob(previousId)
    if (prev && prev.computerId === computerId && !['succeeded', 'failed', 'cancelled'].includes(prev.status)) {
      await redis.set(
        jobKey(previousId),
        JSON.stringify({ ...prev, status: 'cancelled' satisfies GithubAuthJobStatus }),
        'EX',
        60,
      )
    }
    await redis.del(patKey(previousId))
  }

  await redis.set(activeKey(computerId), job.id, 'EX', ttl)
  try {
    if (mode === 'pat' && args.patToken) {
      await redis.set(
        patKey(job.id),
        sealPat(args.patToken.trim(), computerId, job.id),
        'EX',
        GITHUB_AUTH_PAT_SECRET_TTL_SECONDS,
      )
    }
    await redis.set(jobKey(job.id), JSON.stringify(job), 'EX', ttl)
  } catch (error) {
    await redis.del(patKey(job.id)).catch(() => {})
    await releaseActive(computerId, job.id).catch(() => {})
    throw error
  }
  return { job, replacedJobId }
}

async function releaseActive(computerId: string, id: string): Promise<void> {
  await redis.eval(
    "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end return 0",
    1, activeKey(computerId), id,
  )
}

/** Single-use PAT claim by the owning daemon. Atomically verifies the job is
 *  still `queued`, deletes the sealed secret from Redis, and transitions the
 *  job to `running` in one Lua script so expiry/cancel cannot race with claim. */
export async function claimGithubPatSecret(
  computerId: string,
  id: string,
  options: { now?: number; queueTimeoutMs?: number } = {},
): Promise<string | null> {
  const job = await getGithubAuthJob(id, options)
  if (!job || job.computerId !== computerId || job.mode !== 'pat' || job.status !== 'queued') {
    return null
  }
  const next: GithubAuthJobRecord = { ...job, status: 'running' }
  const sealed = await redis.eval(
    `local raw = redis.call('GET', KEYS[1])
     if not raw or raw ~= ARGV[1] then return nil end
     local secret = redis.call('GET', KEYS[2])
     if not secret then return nil end
     redis.call('DEL', KEYS[2])
     redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
     return secret`,
    2, jobKey(id), patKey(id),
    JSON.stringify(job), JSON.stringify(next), String(ttlFor('pat')),
  ) as string | null
  if (!sealed) return null
  return unsealPat(sealed, computerId, id)
}

const ALLOWED_TRANSITIONS: Record<GithubAuthJobStatus, ReadonlySet<GithubAuthJobStatus>> = {
  queued: new Set(['running', 'awaiting_user', 'succeeded', 'failed']),
  running: new Set(['awaiting_user', 'succeeded', 'failed']),
  awaiting_user: new Set(['succeeded', 'failed']),
  succeeded: new Set(['succeeded']),
  failed: new Set(['failed']),
  cancelled: new Set(),
}

/** Owning daemon reports progress or completion for a GitHub auth job. */
export async function reportGithubAuthJob(
  computerId: string,
  id: string,
  update: {
    status: 'running' | 'awaiting_user' | 'succeeded' | 'failed'
    userCode?: unknown
    verificationUri?: unknown
    expiresAt?: unknown
    login?: unknown
    error?: unknown
  },
): Promise<boolean> {
  const job = await readRawGithubAuthJob(id)
  if (!job || job.computerId !== computerId) return false
  if (!ALLOWED_TRANSITIONS[job.status].has(update.status)) return false

  const next: GithubAuthJobRecord = { ...job, status: update.status }
  if (update.status === 'awaiting_user') {
    const code = typeof update.userCode === 'string' && USER_CODE.test(update.userCode.trim())
      ? update.userCode.trim()
      : undefined
    const uri = sanitizeVerificationUri(update.verificationUri)
    if (!code || !uri) return false
    next.userCode = code
    next.verificationUri = uri
    if (typeof update.expiresAt === 'string' && !Number.isNaN(Date.parse(update.expiresAt))) {
      next.expiresAt = new Date(update.expiresAt).toISOString()
    }
  }
  if (update.status === 'succeeded') {
    const login = sanitizeGithubLogin(update.login)
    if (login) next.login = login
    delete next.error
  }
  if (update.status === 'failed') {
    const err = sanitizeError(update.error)
    if (err) next.error = err
  }

  const terminal = update.status === 'succeeded' || update.status === 'failed'
  const saved = await redis.eval(
    `local raw = redis.call('GET', KEYS[1])
     if not raw or raw ~= ARGV[1] then return 0 end
     redis.call('SET', KEYS[1], ARGV[2], 'EX', ARGV[3])
     if ARGV[4] == '1' and redis.call('GET', KEYS[2]) == ARGV[5] then
       redis.call('DEL', KEYS[2])
     end
     return 1`,
    2, jobKey(id), activeKey(computerId),
    JSON.stringify(job), JSON.stringify(next), String(ttlFor(job.mode)), terminal ? '1' : '0', id,
  )
  if (terminal) await redis.del(patKey(id)).catch(() => {})
  return Boolean(saved)
}

export async function cancelGithubAuthJob(companyId: string, computerId: string, id: string): Promise<boolean> {
  const job = await readRawGithubAuthJob(id)
  if (!job || job.companyId !== companyId || job.computerId !== computerId) return false
  if (['succeeded', 'failed', 'cancelled'].includes(job.status)) {
    await redis.del(patKey(id)).catch(() => {})
    return true
  }
  const next: GithubAuthJobRecord = { ...job, status: 'cancelled' }
  await redis.set(jobKey(id), JSON.stringify(next), 'EX', 60)
  await redis.del(patKey(id)).catch(() => {})
  await releaseActive(computerId, id).catch(() => {})
  return true
}
