/** Host-local GitHub authentication for BYOA Coding Machines.
 *
 *  Stores a Cumora-managed token in `~/.cumora/coding-github.json` (regular file,
 *  mode 0600, daemon-owned, never persisted on the Cumora server and never exposed
 *  to sandboxed agent/coding turns). Supports:
 *  - GitHub OAuth Device Flow (`POST https://github.com/login/device/code` using
 *    GitHub CLI's public Device Flow client_id; no client_secret or OAuth app setup)
 *  - Personal Access Token (Fine-grained or Classic PAT) validated via GitHub API
 *  - Fallback status detection of host `gh auth status` when no Cumora token exists */
import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, open, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { sanitizeGithubLogin, type ComputerGithubAuthStatus } from '../../../../shared/github-auth.js'

const execFileAsync = promisify(execFile)

/** GitHub CLI (`cli/cli`) official public Device Flow OAuth client id.
 *  Device Flow uses no client_secret and grants user-approved repo access. */
const GITHUB_DEVICE_CLIENT_ID = '178c6fc778ccc68e1d6a'
const GITHUB_DEVICE_SCOPE = 'repo read:org'
const GITHUB_API_HEADERS = {
  Accept: 'application/vnd.github+json',
  'User-Agent': 'cumora-computer',
}
const PROBE_CACHE_MS = 5 * 60_000
const TOKEN_PATTERN = /\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)\b/g
const URL_CREDS_PATTERN = /(https?:\/\/)([^/@\s]+)@/gi

export const githubAuthPath = join(homedir(), '.cumora', 'coding-github.json')

export interface StoredGithubAuth {
  version: 1
  method: 'device' | 'pat'
  login: string
  token: string
  savedAt: string
}

function ownerMatches(uid: number): boolean {
  return typeof process.getuid !== 'function' || uid === process.getuid()
}

export function sanitizeGithubErrorText(raw: string, secrets: readonly (string | null | undefined)[] = []): string {
  let clean = raw
  for (const secret of secrets) {
    if (secret && secret.length >= 6) clean = clean.replaceAll(secret, '<redacted>')
  }
  const home = homedir()
  if (home) clean = clean.replaceAll(home, '~')
  clean = clean
    .replace(TOKEN_PATTERN, '<redacted>')
    .replace(URL_CREDS_PATTERN, '$1<redacted>@')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[\x00-\x1f\x7f]/g, ' ').trim())
    .filter(Boolean)
    .join(' | ')
  return clean.slice(0, 600)
}

export async function readStoredGithubAuth(filePath = githubAuthPath): Promise<StoredGithubAuth | null> {
  let fd: Awaited<ReturnType<typeof open>>
  try {
    fd = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw new Error('coding-github.json must be a regular file owned by the daemon user')
  }
  try {
    const stat = await fd.stat()
    if (!stat.isFile() || stat.size > 16 * 1024 ||
        (process.platform !== 'win32' && ((stat.mode & 0o777) !== 0o600 || !ownerMatches(stat.uid)))) {
      throw new Error('coding-github.json must be a regular file owned by the daemon user with mode 0600')
    }
    const parsed = JSON.parse(await fd.readFile('utf8')) as Partial<StoredGithubAuth>
    const login = sanitizeGithubLogin(parsed?.login)
    if (parsed?.version !== 1 || (parsed.method !== 'device' && parsed.method !== 'pat') ||
        !login || typeof parsed.token !== 'string' || !parsed.token.trim() ||
        typeof parsed.savedAt !== 'string') {
      throw new Error('coding-github.json is malformed')
    }
    return {
      version: 1,
      method: parsed.method,
      login,
      token: parsed.token.trim(),
      savedAt: parsed.savedAt,
    }
  } finally {
    await fd.close()
  }
}

export async function writeStoredGithubAuth(auth: StoredGithubAuth, filePath = githubAuthPath): Promise<void> {
  const dir = dirname(filePath)
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const dirStat = await lstat(dir)
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory() ||
      (process.platform !== 'win32' && !ownerMatches(dirStat.uid))) {
    throw new Error('coding auth directory must be owned by the daemon user')
  }
  const temp = `${filePath}.${randomUUID()}`
  try {
    await writeFile(temp, JSON.stringify(auth, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    await rename(temp, filePath)
  } finally {
    await rm(temp, { force: true }).catch(() => {})
  }
  invalidateGithubAuthProbeCache()
}

export async function deleteStoredGithubAuth(filePath = githubAuthPath): Promise<void> {
  await rm(filePath, { force: true })
  invalidateGithubAuthProbeCache()
}

export type VerifyGithubTokenResult =
  | { ok: true; login: string }
  | { ok: false; status: number | null; networkError: boolean; error: string }

export async function verifyGithubToken(
  token: string,
  fetchFn: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<VerifyGithubTokenResult> {
  const trimmed = token.trim()
  if (!trimmed) return { ok: false, status: null, networkError: false, error: 'GitHub token is empty' }
  try {
    const reqSignal = signal
      ? AbortSignal.any([signal, AbortSignal.timeout(10_000)])
      : AbortSignal.timeout(10_000)
    const response = await fetchFn('https://api.github.com/user', {
      headers: {
        ...GITHUB_API_HEADERS,
        Authorization: `Bearer ${trimmed}`,
      },
      signal: reqSignal,
    })
    if (!response.ok) {
      if (response.status === 401 || response.status === 403) {
        return {
          ok: false,
          status: response.status,
          networkError: false,
          error: `GitHub rejected this token (HTTP ${response.status}). Check that it is valid and not expired.`,
        }
      }
      return {
        ok: false,
        status: response.status,
        networkError: false,
        error: `GitHub API returned HTTP ${response.status} while verifying the token.`,
      }
    }
    const body = await response.json().catch(() => null) as { login?: unknown } | null
    const login = sanitizeGithubLogin(body?.login)
    if (!login) {
      return {
        ok: false,
        status: response.status,
        networkError: false,
        error: 'GitHub API response did not include a valid account login.',
      }
    }
    return { ok: true, login }
  } catch (error) {
    if (signal?.aborted) throw error
    return {
      ok: false,
      status: null,
      networkError: true,
      error: `Could not reach api.github.com (${sanitizeGithubErrorText(error instanceof Error ? error.message : String(error), [trimmed])})`,
    }
  }
}

export async function saveGithubPatLogin(
  token: string,
  options: { filePath?: string; fetchFn?: typeof fetch; signal?: AbortSignal } = {},
): Promise<{ login: string }> {
  const filePath = options.filePath ?? githubAuthPath
  const verified = await verifyGithubToken(token, options.fetchFn, options.signal)
  if (!verified.ok) throw new Error(verified.error)
  await writeStoredGithubAuth({
    version: 1,
    method: 'pat',
    login: verified.login,
    token: token.trim(),
    savedAt: new Date().toISOString(),
  }, filePath)
  return { login: verified.login }
}

function abortableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason ?? new Error('aborted'))
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(signal?.reason ?? new Error('aborted'))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export interface GithubDeviceCodeInfo {
  userCode: string
  verificationUri: string
  expiresAt: string
}

/** Run GitHub OAuth Device Flow directly from the host daemon and store the
 *  resulting token in `~/.cumora/coding-github.json` (mode 0600). */
export async function runGithubDeviceLogin(options: {
  onCode: (info: GithubDeviceCodeInfo) => Promise<void> | void
  signal?: AbortSignal
  filePath?: string
  fetchFn?: typeof fetch
  sleepFn?: (ms: number, signal?: AbortSignal) => Promise<void>
}): Promise<{ login: string }> {
  const fetchFn = options.fetchFn ?? fetch
  const sleepFn = options.sleepFn ?? abortableSleep
  const filePath = options.filePath ?? githubAuthPath

  const startRes = await fetchFn('https://github.com/login/device/code', {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
      'User-Agent': 'cumora-computer',
    },
    body: new URLSearchParams({
      client_id: GITHUB_DEVICE_CLIENT_ID,
      scope: GITHUB_DEVICE_SCOPE,
    }).toString(),
    signal: options.signal
      ? AbortSignal.any([options.signal, AbortSignal.timeout(15_000)])
      : AbortSignal.timeout(15_000),
  })
  if (!startRes.ok) {
    throw new Error(`GitHub device sign-in could not start (HTTP ${startRes.status})`)
  }
  const startData = await startRes.json().catch(() => null) as {
    device_code?: unknown
    user_code?: unknown
    verification_uri?: unknown
    expires_in?: unknown
    interval?: unknown
    error_description?: unknown
  } | null
  if (!startData || typeof startData.device_code !== 'string' || typeof startData.user_code !== 'string' ||
      typeof startData.verification_uri !== 'string') {
    const desc = typeof startData?.error_description === 'string' ? `: ${startData.error_description}` : ''
    throw new Error(`GitHub device sign-in returned an invalid payload${desc}`)
  }

  const expiresInSec = typeof startData.expires_in === 'number' && startData.expires_in > 0
    ? Math.min(startData.expires_in, 1800)
    : 900
  let intervalSec = typeof startData.interval === 'number' && startData.interval >= 1
    ? Math.min(startData.interval, 30)
    : 5
  const deadlineMs = Date.now() + expiresInSec * 1000
  const expiresAt = new Date(deadlineMs).toISOString()

  await options.onCode({
    userCode: startData.user_code,
    verificationUri: startData.verification_uri,
    expiresAt,
  })

  while (Date.now() < deadlineMs) {
    await sleepFn(intervalSec * 1000, options.signal)
    options.signal?.throwIfAborted()

    const pollRes = await fetchFn('https://github.com/login/oauth/access_token', {
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': 'cumora-computer',
      },
      body: new URLSearchParams({
        client_id: GITHUB_DEVICE_CLIENT_ID,
        device_code: startData.device_code,
        grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      }).toString(),
      signal: options.signal
        ? AbortSignal.any([options.signal, AbortSignal.timeout(15_000)])
        : AbortSignal.timeout(15_000),
    })
    if (!pollRes.ok) {
      throw new Error(`GitHub device token poll failed (HTTP ${pollRes.status})`)
    }
    const pollData = await pollRes.json().catch(() => null) as {
      access_token?: unknown
      error?: unknown
      error_description?: unknown
      interval?: unknown
    } | null

    if (typeof pollData?.access_token === 'string' && pollData.access_token.trim()) {
      const token = pollData.access_token.trim()
      const verified = await verifyGithubToken(token, fetchFn, options.signal)
      if (!verified.ok) throw new Error(verified.error)
      await writeStoredGithubAuth({
        version: 1,
        method: 'device',
        login: verified.login,
        token,
        savedAt: new Date().toISOString(),
      }, filePath)
      return { login: verified.login }
    }

    const errCode = typeof pollData?.error === 'string' ? pollData.error : ''
    if (errCode === 'authorization_pending') continue
    if (errCode === 'slow_down') {
      intervalSec = typeof pollData?.interval === 'number' && pollData.interval > intervalSec
        ? Math.min(pollData.interval, 60)
        : Math.min(intervalSec + 5, 60)
      continue
    }
    if (errCode === 'access_denied') {
      throw new Error('GitHub sign-in was cancelled on GitHub.')
    }
    if (errCode === 'expired_token') {
      throw new Error('GitHub sign-in code expired before approval. Start again.')
    }
    const desc = typeof pollData?.error_description === 'string' ? pollData.error_description : errCode || 'unknown error'
    throw new Error(`GitHub sign-in failed: ${sanitizeGithubErrorText(desc)}`)
  }
  throw new Error('GitHub sign-in code expired before approval. Start again.')
}

/** Parse `gh auth status` output (stdout+stderr) into a non-secret status summary
 *  focused on github.com's active account. */
export function parseHostGhAuthStatus(output: string, checkedAt = new Date().toISOString()): ComputerGithubAuthStatus {
  const lines = output.split(/\r?\n/)
  let inGithub = false
  interface AccountBlock {
    login: string
    ok: boolean
    active: boolean
    reason: string | null
  }
  const blocks: AccountBlock[] = []
  let current: AccountBlock | null = null

  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line) continue
    if (/^[a-z0-9.-]+$/i.test(line) && line.includes('.')) {
      inGithub = line.toLowerCase() === 'github.com'
      current = null
      continue
    }
    if (!inGithub) continue
    const okMatch = /Logged in to github\.com account\s+([^\s(]+)/i.exec(line)
    if (okMatch) {
      const login = sanitizeGithubLogin(okMatch[1])
      if (login) {
        current = { login, ok: true, active: false, reason: null }
        blocks.push(current)
      }
      continue
    }
    const failMatch = /Failed to log in to github\.com account\s+([^\s(]+)/i.exec(line)
    if (failMatch) {
      const login = sanitizeGithubLogin(failMatch[1])
      if (login) {
        current = { login, ok: false, active: false, reason: null }
        blocks.push(current)
      }
      continue
    }
    if (!current) continue
    const activeMatch = /Active account:\s*(true|false)/i.exec(line)
    if (activeMatch) {
      current.active = activeMatch[1].toLowerCase() === 'true'
      continue
    }
    if (!current.ok && !current.reason && /token.*invalid|expired|keychain|denied|failed/i.test(line)) {
      current.reason = sanitizeGithubErrorText(line.replace(/^-\s*/, ''))
    }
  }

  const chosen = blocks.find((b) => b.active) ?? blocks[0]
  if (!chosen) {
    return { state: 'not_connected', login: null, source: 'none', error: null, checkedAt }
  }
  if (chosen.ok) {
    return { state: 'connected', login: chosen.login, source: 'host_gh', error: null, checkedAt }
  }
  return {
    state: 'invalid',
    login: chosen.login,
    source: 'host_gh',
    error: chosen.reason
      ? `Host gh account "${chosen.login}" failed: ${chosen.reason} Connect a GitHub account in Settings → Computers.`
      : `Host gh account "${chosen.login}" token is invalid or unavailable. Connect a GitHub account in Settings → Computers.`,
    checkedAt,
  }
}

async function runHostGhStatus(): Promise<string | null> {
  try {
    const { stdout, stderr } = await execFileAsync('gh', ['auth', 'status'], {
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', NO_COLOR: '1' },
      timeout: 5_000,
      maxBuffer: 256 * 1024,
    })
    return `${stdout}\n${stderr}`
  } catch (error) {
    const err = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string }
    if (err.code === 'ENOENT') return null
    const combined = `${err.stdout ?? ''}\n${err.stderr ?? ''}`.trim()
    return combined || null
  }
}

interface ProbeCacheEntry {
  filePath: string
  mtimeMs: number | null
  at: number
  status: ComputerGithubAuthStatus
}

let probeCache: ProbeCacheEntry | null = null

export function invalidateGithubAuthProbeCache(): void {
  probeCache = null
}

/** Check effective GitHub authentication status for this computer, caching
 *  verified results for 5 minutes unless `force` is set or `coding-github.json` changed. */
export async function probeGithubAuthStatus(options: {
  force?: boolean
  filePath?: string
  fetchFn?: typeof fetch
  runGhStatus?: () => Promise<string | null>
  now?: number
} = {}): Promise<ComputerGithubAuthStatus> {
  const filePath = options.filePath ?? githubAuthPath
  const now = options.now ?? Date.now()
  const fileStat = await lstat(filePath).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    return 'error' as const
  })
  const mtimeMs = fileStat && fileStat !== 'error' ? fileStat.mtimeMs : null

  if (!options.force && probeCache && probeCache.filePath === filePath &&
      probeCache.mtimeMs === mtimeMs && now - probeCache.at < PROBE_CACHE_MS) {
    return probeCache.status
  }

  const checkedAt = new Date(now).toISOString()
  let status: ComputerGithubAuthStatus
  if (fileStat !== null) {
    let stored: StoredGithubAuth | null = null
    try {
      stored = await readStoredGithubAuth(filePath)
    } catch (error) {
      status = {
        state: 'invalid',
        login: null,
        source: 'pat',
        error: sanitizeGithubErrorText(error instanceof Error ? error.message : String(error)),
        checkedAt,
      }
      probeCache = { filePath, mtimeMs, at: now, status }
      return status
    }
    if (stored) {
      const verified = await verifyGithubToken(stored.token, options.fetchFn)
      if (verified.ok) {
        status = { state: 'connected', login: verified.login, source: stored.method, error: null, checkedAt }
      } else if (verified.networkError) {
        status = {
          state: 'connected',
          login: stored.login,
          source: stored.method,
          error: `Unverified (network unreachable): ${verified.error}`,
          checkedAt,
        }
      } else {
        status = {
          state: 'invalid',
          login: stored.login,
          source: stored.method,
          error: `${verified.error} Reconnect in Settings → Computers.`,
          checkedAt,
        }
      }
      probeCache = { filePath, mtimeMs, at: now, status }
      return status
    }
  }

  const ghOut = await (options.runGhStatus ?? runHostGhStatus)()
  status = ghOut
    ? parseHostGhAuthStatus(ghOut, checkedAt)
    : { state: 'not_connected', login: null, source: 'none', error: null, checkedAt }
  probeCache = { filePath, mtimeMs, at: now, status }
  return status
}

/** Git CLI flags and subprocess environment variables that supply the
 *  Cumora-managed GitHub token ONLY to `https://github.com` without exposing
 *  the token in command arguments, `.git/config`, or remote URLs. */
export function githubGitAuthOverlay(token: string | null | undefined): {
  gitArgs: string[]
  env: Record<string, string>
} {
  const trimmed = token?.trim()
  if (!trimmed) return { gitArgs: [], env: {} }
  return {
    gitArgs: [
      '-c', 'credential.https://github.com.helper=',
      '-c', 'credential.https://github.com.helper=!f() { test "$1" = get && printf "protocol=https\\nhost=github.com\\nusername=x-access-token\\npassword=%s\\n" "$CUMORA_GH_TOKEN"; }; f',
    ],
    env: {
      CUMORA_GH_TOKEN: trimmed,
      GH_TOKEN: trimmed,
    },
  }
}

export function describeGithubAuthStatus(status: ComputerGithubAuthStatus | null | undefined): string {
  if (!status || status.state === 'not_connected') return 'not_connected'
  const who = status.login ? `@${status.login}` : 'unknown'
  const via = status.source === 'device' ? 'device login'
    : status.source === 'pat' ? 'PAT'
      : status.source === 'host_gh' ? 'host gh'
        : 'none'
  if (status.state === 'connected') {
    return status.error ? `connected (${who} via ${via}; ${status.error})` : `connected (${who} via ${via})`
  }
  return `invalid (${who} via ${via}${status.error ? `: ${status.error}` : ''})`
}
