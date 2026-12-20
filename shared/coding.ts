export type CodingEngine = 'claude' | 'codex'
export const CODING_PUBLISH_ACTIONS = ['push', 'pr', 'delete_branch'] as const
export type CodingPublishAction = typeof CODING_PUBLISH_ACTIONS[number]
export type CodingStanding = 'queued' | 'running' | 'waiting' | 'completed' | 'failed' | 'closed'
export const CODING_END_REASONS = ['graceful_stop', 'force_kill', 'timeout', 'cancelled'] as const
export type CodingEndReason = typeof CODING_END_REASONS[number]
export type CodingStopMode = 'graceful' | 'force'

/** Default per-job max runtime (45 minutes), matching historical worker behavior. */
export const CODING_DEFAULT_MAX_RUNTIME_SEC = 45 * 60
export const CODING_MIN_TIMEOUT_SEC = 60
export const CODING_MAX_TIMEOUT_SEC = 24 * 60 * 60

export interface CodingTimeouts {
  /** Inactivity timeout in seconds; null disables idle timeouts (default). */
  idleTimeoutSec: number | null
  /** Maximum wall-clock runtime in seconds; null uses CODING_DEFAULT_MAX_RUNTIME_SEC. */
  maxRuntimeSec: number | null
}

export const CODING_COMMAND_MAX_CHARS = 500
export const CODING_OUTPUT_MAX_CHARS = 4000
export const CODING_STDERR_MAX_CHARS = 4000
export const CODING_EXIT_REASON_MAX_CHARS = 500

export interface CodingProject {
  key: string
  label: string
}

export interface CodingSession {
  id: string
  conversationId: string
  agentId: string
  backend: 'byoa' | 't3'
  projectKey: string
  repoUrl?: string | null
  title: string
  standing: CodingStanding
  endReason?: CodingEndReason | null
  stopRequested?: CodingStopMode | null
  branch: string | null
  headSha: string | null
  detail: string | null
  link: string | null
  startedAt: string | null
  finishedAt: string | null
  lastActivityAt: string | null
  elapsedMs: number | null
  command: string | null
  recentOutput: string | null
  exitReason: string | null
  stderr: string | null
  updatedAt: string
}

export type CodingOperation =
  | { kind: 'launch'; prompt: string; retry?: boolean }
  | { kind: 'send'; prompt: string }
  | { kind: 'cleanup' }
  | { kind: CodingPublishAction; approvedHeadSha: string }

export interface CodingWorkSummary {
  id: string
  kind: CodingOperation['kind']
  state: 'queued' | 'running' | 'completed' | 'failed'
  cancelMode: CodingStopMode | null
  cancelRequestedAt: string | null
  claimedAt: string | null
  createdAt: string
}

export interface CodingControlDirective {
  workId: string
  sessionId: string
  mode: CodingStopMode
}

export interface CodingWork {
  id: string
  sessionId: string
  projectKey: string
  projectBinding: string
  /** Canonical HTTPS git URL for Cumora-managed cached clones; null/omitted for pre-registered repos. */
  repoUrl?: string | null
  engine: CodingEngine
  branch: string
  title: string
  resumeId: string | null
  /** Optional provider profile and model pins mirrored from the managing agent so
   *  coding turns use the same Claude/Codex provider namespace (e.g. providers.json). */
  providerProfile?: string | null
  model?: string | null
  fastModel?: string | null
  /** Optional per-computer inactivity timeout in milliseconds; null/omitted disables idle timeout. */
  idleTimeoutMs?: number | null
  /** Optional per-computer max wall-clock runtime in milliseconds; omitted uses CODING_DEFAULT_MAX_RUNTIME_SEC * 1000. */
  maxRuntimeMs?: number
  operation: CodingOperation
}

export interface CodingWorkProgress {
  command?: string | null
  recentOutput?: string | null
  stderr?: string | null
  lastActivityAt?: string | null
}

export interface CodingWorkResult {
  ok: boolean
  detail: string
  endReason?: CodingEndReason
  headSha?: string
  resumeId?: string
  link?: string
  command?: string | null
  recentOutput?: string | null
  exitReason?: string | null
  stderr?: string | null
  lastActivityAt?: string | null
}

/** Keep the most recent `maxChars` characters of a log/output stream. */
export function truncateCodingTail(text: string, maxChars: number): string {
  if (maxChars <= 0) return ''
  return text.length <= maxChars ? text : text.slice(-maxChars)
}

/** Normalize a command or exit reason into one clean, bounded line. */
export function normalizeCodingSingleLine(text: string, maxChars: number): string {
  const collapsed = text.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim()
  return collapsed.length <= maxChars ? collapsed : collapsed.slice(0, maxChars)
}

/** Compute elapsed runtime in milliseconds:
 *  - Terminal/resting states with startedAt + finishedAt return frozen duration.
 *  - Active runs (or states with startedAt and no finishedAt) tick from startedAt.
 *  - Queued sessions without startedAt tick wait time from updatedAt. */
export function computeCodingElapsedMs(
  session: Pick<CodingSession, 'standing' | 'startedAt' | 'finishedAt' | 'updatedAt'>,
  nowMs = Date.now(),
): number | null {
  const started = session.startedAt ? Date.parse(session.startedAt) : Number.NaN
  const finished = session.finishedAt ? Date.parse(session.finishedAt) : Number.NaN
  const terminal = session.standing === 'completed' || session.standing === 'failed' || session.standing === 'closed'
  if (terminal && Number.isFinite(started) && Number.isFinite(finished)) {
    return Math.max(0, finished - started)
  }
  if (Number.isFinite(started)) {
    return Math.max(0, nowMs - started)
  }
  if (session.standing === 'queued') {
    const queuedAt = Date.parse(session.updatedAt)
    if (Number.isFinite(queuedAt)) return Math.max(0, nowMs - queuedAt)
  }
  return null
}

export const isCodingEndReason = (value: unknown): value is CodingEndReason =>
  typeof value === 'string' && (CODING_END_REASONS as readonly string[]).includes(value)

export const isCodingStopMode = (value: unknown): value is CodingStopMode =>
  value === 'graceful' || value === 'force'

export const isValidCodingTimeoutSec = (value: unknown): value is number | null =>
  value === null || (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= CODING_MIN_TIMEOUT_SEC &&
    value <= CODING_MAX_TIMEOUT_SEC
  )

export const codingKey = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value)

export const codingEngine = (value: unknown): value is CodingEngine => value === 'claude' || value === 'codex'

export const codingSha = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)

const IPV4_HOST = /^\d{1,3}(?:\.\d{1,3}){3}$/
const DNS_HOST = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/
const REPO_SEGMENT = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/

/** Validate and canonicalize an HTTPS Git repository URL for Cumora-managed
 *  cached clones. Rejects credentials, non-HTTPS schemes, query/hash, raw IPs
 *  or localhost, path traversal, intermediate `.git` segments, and GitHub
 *  non-repo paths (e.g. /tree/ or /issues/). GitHub owner/repo slugs are
 *  lowercased because GitHub paths are case-insensitive. */
export function normalizeCodingRepoUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const raw = value.trim()
  if (!raw || raw.length > 512 || /[\x00-\x20\x7f]/.test(raw)) return null
  let parsed: URL
  try { parsed = new URL(raw) } catch { return null }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash) return null
  const host = parsed.hostname.toLowerCase()
  if (!host || !host.includes('.') || host === 'localhost' || host.endsWith('.localhost') ||
      host.includes('..') || !DNS_HOST.test(host) || IPV4_HOST.test(host)) {
    return null
  }
  const segments = parsed.pathname.replace(/\/+$/, '').split('/').filter(Boolean)
  if (segments.length < 2 || segments.length > 6) return null
  const lastIndex = segments.length - 1
  segments[lastIndex] = segments[lastIndex].replace(/\.git$/i, '')
  if (host === 'github.com' && segments.length !== 2) return null
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]
    if (!REPO_SEGMENT.test(segment) || segment === '.' || segment === '..' || segment.includes('..')) return null
    if (i < lastIndex && segment.toLowerCase().endsWith('.git')) return null
    if (host === 'github.com') segments[i] = segment.toLowerCase()
  }
  const port = parsed.port ? `:${parsed.port}` : ''
  return `https://${host}${port}/${segments.join('/')}`
}

/** Derive a deterministic, valid `codingKey` from a canonical repository URL. */
export function codingKeyFromRepoUrl(canonicalUrl: string): string {
  const parsed = new URL(canonicalUrl)
  const segments = parsed.pathname.split('/').filter(Boolean)
  const raw = segments.slice(-2).join('-').toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
  const trimmed = raw.slice(0, 64).replace(/-+$/, '')
  return codingKey(trimmed) ? trimmed : 'repo'
}

export function codingProjects(value: unknown): CodingProject[] {
  if (!Array.isArray(value) || value.length > 50) throw new Error('expected up to 50 coding projects')
  const keys = new Set<string>()
  return value.map((project) => {
    const { key, label } = project ?? {}
    if (!codingKey(key) || keys.has(key) || typeof label !== 'string' || !label.trim() ||
        label.length > 100 || /[\x00-\x1f\x7f]/.test(label)) throw new Error('invalid coding project')
    keys.add(key)
    return { key, label: label.trim() }
  })
}
