import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { chmod, lstat, mkdir, mkdtemp, open, readdir, readFile, realpath, rename, rm, rmdir, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, sep } from 'node:path'
import { promisify } from 'node:util'
import {
  CODING_COMMAND_MAX_CHARS, CODING_EXIT_REASON_MAX_CHARS,
  CODING_OUTPUT_MAX_CHARS, CODING_STDERR_MAX_CHARS, codingEngine, codingKey, codingKeyFromRepoUrl,
  codingProjects, codingSha, normalizeCodingRepoUrl, normalizeCodingSingleLine, truncateCodingTail,
  type CodingControlDirective, type CodingEndReason, type CodingProject, type CodingWork,
  type CodingWorkProgress, type CodingWorkResult,
} from '../../../../shared/coding.js'
import { redact } from '../../redact.js'
import {
  allowUnsandboxedByoa, CodingTurnAbortedError, CodingTurnError, isByoaNetworkAllowed, runCodingWorktreeTurn,
  type CodingTurnTelemetry, type CodingWorktreeTurnInput, type CodingWorktreeTurnResult,
} from './engine.js'
import {
  describeGithubAuthStatus, githubAuthPath, githubGitAuthOverlay, invalidateGithubAuthProbeCache,
  probeGithubAuthStatus, readStoredGithubAuth, sanitizeGithubErrorText,
} from './github-auth.js'
import { providerProfileEnv, readProviderProfiles, redactProviderSecret, type ProviderProfile } from './provider-profiles.js'

const run = promisify(execFile)
const stateDir = join(homedir(), '.cumora')
const registryPath = join(stateDir, 'coding-projects.json')
const providersPath = join(stateDir, 'providers.json')
const worktreeRoot = join(stateDir, 'coding-worktrees')
const repoCacheRoot = join(stateDir, 'coding-repos')
export const CODING_REPO_CACHE_TTL_MS = 7 * 24 * 60 * 60_000
export const CODING_REPO_CACHE_MAX_BYTES = 2 * 1024 * 1024 * 1024
const CODING_REPO_GC_INTERVAL_MS = 10 * 60_000
const STALE_CLONE_TMP_MS = 60 * 60_000
const CODING_PROGRESS_INTERVAL_MS = 3_000
const CODING_PROGRESS_COMMAND_MIN_MS = 1_000
const REPO_CACHE_META_FILE = 'cumora-cache.json'
const SESSION_META_FILE = 'cumora-session.json'
const remoteName = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/
const sessionIdFormat = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/
const safeGitArgs = [
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.fsmonitor=false',
  '-c', 'protocol.ext.allow=never',
  '-c', 'submodule.recurse=false',
]
const gitEnv = () => ({
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
  GIT_TERMINAL_PROMPT: '0',
  GIT_NO_REPLACE_OBJECTS: '1',
})

export function codingRepoUrlBinding(canonicalRepoUrl: string): string {
  return createHash('sha256').update(`repo-url\0${canonicalRepoUrl}`).digest('hex')
}

function codingRepoCacheParts(canonicalRepoUrl: string): { parentParts: string[]; leaf: string } {
  const normalized = normalizeCodingRepoUrl(canonicalRepoUrl)
  if (!normalized || normalized !== canonicalRepoUrl) {
    throw new Error('invalid coding repository URL')
  }
  const parsed = new URL(normalized)
  const host = parsed.hostname.toLowerCase()
  const hostDir = parsed.port ? `${host}_${parsed.port}` : host
  const segments = parsed.pathname.split('/').filter(Boolean).map((segment) => segment.toLowerCase())
  const leaf = `${segments.pop()!}.git`
  return { parentParts: [hostDir, ...segments], leaf }
}

/** Map a canonical HTTPS Git URL to its Cumora-managed ghq-style bare cache path:
 *  `<reposRoot>/<host[_port]>/<owner>/.../<repo>.git` (lowercased for macOS/Linux consistency). */
export function codingRepoCachePath(reposRoot: string, canonicalRepoUrl: string): string {
  const { parentParts, leaf } = codingRepoCacheParts(canonicalRepoUrl)
  return join(reposRoot, ...parentParts, leaf)
}

export interface LocalCodingProject extends CodingProject {
  path: string
  base: string
  remote: string
  remoteDigest: string
}

export function codingProjectBinding(project: LocalCodingProject): string {
  return createHash('sha256')
    .update(JSON.stringify([project.path, project.base, project.remote, project.remoteDigest]))
    .digest('hex')
}

export function parseGithubRepoFromRemote(url: string): string | null {
  const match = /^(?:https:\/\/(?:[^/@\s]+@)?github\.com\/|ssh:\/\/git@github\.com\/|git@github\.com:)([a-zA-Z0-9][a-zA-Z0-9._-]*\/[a-zA-Z0-9][a-zA-Z0-9._-]*?)(?:\.git)?$/.exec(url.trim())
  if (!match) return null
  const repo = match[1]
  return repo.includes('..') ? null : repo
}

function ownerMatches(uid: number): boolean {
  return typeof process.getuid !== 'function' || uid === process.getuid()
}

export async function readCodingProjects(path = registryPath): Promise<LocalCodingProject[]> {
  let fd: Awaited<ReturnType<typeof open>>
  try {
    fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw new Error('coding-projects.json must be a regular file owned by the daemon user')
  }
  try {
    const stat = await fd.stat()
    if (!stat.isFile() || stat.size > 128 * 1024 ||
        (process.platform !== 'win32' && ((stat.mode & 0o777) !== 0o600 || !ownerMatches(stat.uid)))) {
      throw new Error('coding-projects.json must be a regular file owned by the daemon user with mode 0600')
    }
    const value = JSON.parse(await fd.readFile('utf8'))
    if (value?.version !== 1) throw new Error('invalid coding-projects.json version')
    return codingProjects(value.projects).map((metadata, i) => {
      const { path: repo, base, remote, remoteDigest } = value.projects[i]
      if (typeof repo !== 'string' || !isAbsolute(repo) || /[\x00-\x1f\x7f]/.test(repo) ||
          typeof base !== 'string' || !base || base.startsWith('-') ||
          typeof remote !== 'string' || !remoteName.test(remote) ||
          !codingSha(remoteDigest) || remoteDigest.length !== 64) {
        throw new Error('invalid coding project repository, base branch or remote')
      }
      return { ...metadata, path: repo, base, remote, remoteDigest }
    })
  } finally {
    await fd.close()
  }
}

async function repoGit(projectPath: string): Promise<string> {
  if (await realpath(projectPath) !== projectPath) throw new Error('registered repository path changed')
  const gitDir = join(projectPath, '.git')
  if (!(await lstat(gitDir)).isDirectory() || await realpath(gitDir) !== gitDir) {
    throw new Error('register the primary clone with a real .git directory')
  }
  return gitDir
}

type ExecError = NodeJS.ErrnoException & { stderr?: string; stdout?: string }

function gitErrorDetail(error: unknown, secrets: readonly (string | null | undefined)[] = []): string {
  const err = error as ExecError
  const raw = typeof err?.stderr === 'string' && err.stderr.trim()
    ? err.stderr
    : typeof err?.stdout === 'string' && err.stdout.trim()
      ? err.stdout
      : err instanceof Error ? err.message : String(error)
  return sanitizeGithubErrorText(raw, secrets)
}

function isGithubRemoteUrl(url: string | null | undefined): boolean {
  if (!url) return false
  return /(?:^https:\/\/(?:[^/@\s]+@)?github\.com\/|^ssh:\/\/git@github\.com\/|^git@github\.com:)/i.test(url.trim())
}

async function formatHostGitFailure(args: {
  operation: string
  error: unknown
  remoteUrl?: string | null
  authToken?: string | null
  githubAuthFile?: string
}): Promise<Error> {
  const detail = gitErrorDetail(args.error, [args.authToken])
  const githubRemote = isGithubRemoteUrl(args.remoteUrl)
  if (githubRemote && /auth|token|credential|username|permission|denied|401|403|not found/i.test(detail)) {
    invalidateGithubAuthProbeCache()
  }
  const githubAuth = await probeGithubAuthStatus({
    filePath: args.githubAuthFile ?? githubAuthPath,
    ...(githubRemote ? { force: false } : {}),
  }).catch(() => null)
  const diag = [
    `internet=${isByoaNetworkAllowed() ? 'on' : 'off'}`,
    `compatibility_mode=${allowUnsandboxedByoa() ? 'on' : 'off'}`,
    'coding_turn_sandbox=always_enforced',
    `github_auth=${describeGithubAuthStatus(githubAuth)}`,
  ].join(', ')
  const parts = [
    `${args.operation} failed (host daemon, outside coding sandbox)${detail ? `: ${detail}` : ''}`,
    `[computer: ${diag}]`,
  ]
  if (githubRemote && (!githubAuth || githubAuth.state !== 'connected')) {
    parts.push('Action: connect a GitHub account for this computer in Settings → Computers (GitHub browser login or PAT).')
  }
  const errObj = args.error as ExecError | null
  const code = errObj?.code
  const rawStderr = typeof errObj?.stderr === 'string' && errObj.stderr.trim() ? errObj.stderr : undefined
  const exitReason = normalizeCodingSingleLine(`${args.operation} failed`, CODING_EXIT_REASON_MAX_CHARS)
  return Object.assign(
    new Error(parts.join(' ')),
    code ? { code } : {},
    rawStderr ? { stderr: rawStderr } : {},
    { exitReason },
  )
}

async function git(
  gitDir: string,
  worktree: string,
  args: string[],
  signal?: AbortSignal,
  authToken?: string | null,
): Promise<string> {
  const overlay = githubGitAuthOverlay(authToken)
  const result = await run('git', [...overlay.gitArgs, `--git-dir=${gitDir}`, `--work-tree=${worktree}`, ...safeGitArgs, ...args], {
    // Run from outside model-written files. Every repository location is explicit.
    cwd: dirname(gitDir), env: { ...gitEnv(), ...overlay.env }, timeout: 60_000, maxBuffer: 1024 * 1024, signal,
  }).catch((error: ExecError) => {
    const detail = gitErrorDetail(error, [authToken])
    throw Object.assign(new Error(detail ? `git ${args[0]} failed: ${detail}` : `git ${args[0]} failed`), {
      code: error.code,
      stderr: error.stderr,
    })
  })
  return result.stdout.trim()
}

async function pushTarget(gitRead: (args: string[]) => Promise<string>, remote: string): Promise<string> {
  const url = await gitRead(['remote', 'get-url', '--push', '--all', remote])
  if (!url || /[\r\n]/.test(url)) throw new Error('coding projects require one push destination')
  return url
}

const digestTarget = (url: string) => createHash('sha256').update(url).digest('hex')

export async function checkCodingBranch(gitDir: string, worktree: string, branch: string): Promise<void> {
  if (!branch || branch.startsWith('-')) throw new Error('invalid coding branch')
  await git(gitDir, worktree, ['check-ref-format', `refs/heads/${branch}`])
}

async function ensureOwnedDir(path: string, strictMode = false): Promise<string> {
  await mkdir(path, { recursive: true, mode: 0o700 })
  const stat = await lstat(path)
  const modeMask = strictMode ? 0o077 : 0o022
  if (!stat.isDirectory() || (process.platform !== 'win32' && (!ownerMatches(stat.uid) || (stat.mode & modeMask) !== 0))) {
    throw new Error('coding state directory must be owned by the daemon user')
  }
  return realpath(path)
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

async function acquireRegistryLock(lockPath: string): Promise<Awaited<ReturnType<typeof open>>> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const fd = await open(lockPath, 'wx', 0o600)
      await fd.writeFile(JSON.stringify({ pid: process.pid, at: Date.now() }) + '\n')
      return fd
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || attempt === 1) throw error
      // Reclaim a lock left behind by a killed process so the CLI never wedges permanently.
      const raw = await readFile(lockPath, 'utf8').catch(() => '')
      let stale = false
      try {
        const parsed = JSON.parse(raw) as { pid?: number; at?: number }
        if (typeof parsed.pid === 'number' && !isPidAlive(parsed.pid)) stale = true
        else if (typeof parsed.at === 'number' && Date.now() - parsed.at > 60_000) stale = true
      } catch {
        const stat = await lstat(lockPath).catch(() => null)
        if (stat && Date.now() - stat.mtimeMs > 60_000) stale = true
      }
      if (!stale) throw new Error('another coding project registration is in progress; retry shortly')
      await rm(lockPath, { force: true })
    }
  }
  throw new Error('could not acquire coding-projects.json lock')
}

export async function runCodingProjectCli(args: string[], registry = registryPath): Promise<void> {
  const [action, key, path, base = 'main', remote = 'origin'] = args
  if (action === 'list' && args.length === 1) {
    console.log(JSON.stringify(await readCodingProjects(registry), null, 2))
    return
  }
  if (!codingKey(key) || (action !== 'add' && action !== 'remove') ||
      (action === 'add' ? !path || args.length > 5 : args.length !== 2)) {
    throw new Error('usage: cumora agent computer project add <key> <repo> [base] [remote] | list | remove <key>')
  }
  await ensureOwnedDir(dirname(registry), false)
  const lockPath = `${registry}.lock`
  const lock = await acquireRegistryLock(lockPath)
  try {
    const current = await readCodingProjects(registry)
    const registered = current.some((p) => p.key === key)
    if (action === 'add') {
      if (registered) throw new Error('coding project key is already registered')
      if (current.length >= 50 || !remoteName.test(remote)) throw new Error('invalid remote or coding project limit reached')
      const repo = await realpath(path)
      const gitDir = await repoGit(repo)
      await checkCodingBranch(gitDir, repo, base)
      await git(gitDir, repo, ['rev-parse', '--verify', `refs/heads/${base}^{commit}`])
      const url = await pushTarget((a) => git(gitDir, repo, a), remote)
      current.push({ key, label: key, path: repo, base, remote, remoteDigest: digestTarget(url) })
    } else {
      if (!registered) throw new Error('coding project key is not registered')
      current.splice(current.findIndex((p) => p.key === key), 1)
    }
    const temp = `${registry}.${randomUUID()}`
    try {
      await writeFile(temp, JSON.stringify({ version: 1, projects: current }, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
      await rename(temp, registry)
    } finally {
      await rm(temp, { force: true })
    }
  } finally {
    await lock.close().catch(() => {})
    await rm(lockPath, { force: true }).catch(() => {})
  }
}

export async function verifyCodingGitFile(worktree: string, gitDir: string): Promise<void> {
  try {
    if (await realpath(worktree) !== worktree || await realpath(gitDir) !== gitDir) throw new Error()
    const fd = await open(join(worktree, '.git'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await fd.stat()
      const expected = Buffer.from(`gitdir: ${gitDir}\n`)
      if (!stat.isFile() || stat.size !== expected.length || !(await fd.readFile()).equals(expected)) throw new Error()
    } finally {
      await fd.close()
    }
  } catch {
    throw new Error('coding worktree .git has changed or is not a regular file')
  }
}

export function sanitizeCodingTelemetryText(
  message: string,
  maxChars: number,
  projectPath = '',
  profile?: ProviderProfile | null,
  authToken?: string | null,
): string {
  let clean = redactProviderSecret(message, profile ?? undefined)
  if (authToken && authToken.length >= 6) clean = clean.replaceAll(authToken, '[redacted]')
  clean = redact(clean)
  clean = clean.replace(/\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+)\b/g, '[redacted]')
  const home = homedir()
  if (projectPath) clean = clean.replaceAll(projectPath, '<repo>')
  if (home) clean = clean.replaceAll(home, '~')
  clean = clean.replaceAll('\0', '').replace(/\r\n?/g, '\n')
  return truncateCodingTail(clean, maxChars)
}

export function sanitizeCodingCommand(
  command: string,
  projectPath = '',
  profile?: ProviderProfile | null,
  authToken?: string | null,
): string {
  return normalizeCodingSingleLine(
    sanitizeCodingTelemetryText(command, CODING_COMMAND_MAX_CHARS * 2, projectPath, profile, authToken),
    CODING_COMMAND_MAX_CHARS,
  )
}

function sanitizeWorkerError(
  message: string,
  projectPath: string,
  profile?: ProviderProfile | null,
  authToken?: string | null,
): string {
  return sanitizeCodingTelemetryText(message, 4000, projectPath, profile, authToken)
}

type TelemetryError = Error & { stderr?: string; exitReason?: string }

function sanitizeErrorTelemetry(
  error: unknown,
  fallback: CodingTurnTelemetry,
  projectPath: string,
  profile?: ProviderProfile | null,
  authToken?: string | null,
): CodingTurnTelemetry {
  if (error instanceof CodingTurnError) {
    const t = error.telemetry
    return {
      command: t.command ? sanitizeCodingCommand(t.command, projectPath, profile, authToken) : fallback.command,
      recentOutput: t.recentOutput
        ? sanitizeCodingTelemetryText(t.recentOutput, CODING_OUTPUT_MAX_CHARS, projectPath, profile, authToken)
        : fallback.recentOutput,
      exitReason: t.exitReason
        ? normalizeCodingSingleLine(
            sanitizeCodingTelemetryText(t.exitReason, CODING_EXIT_REASON_MAX_CHARS * 2, projectPath, profile, authToken),
            CODING_EXIT_REASON_MAX_CHARS,
          )
        : fallback.exitReason,
      stderr: t.stderr
        ? sanitizeCodingTelemetryText(t.stderr, CODING_STDERR_MAX_CHARS, projectPath, profile, authToken)
        : fallback.stderr,
      lastActivityAt: t.lastActivityAt ?? fallback.lastActivityAt ?? new Date().toISOString(),
    }
  }
  const err = error as TelemetryError | null
  const rawStderr = typeof err?.stderr === 'string' && err.stderr.trim() ? err.stderr : null
  const rawExit = typeof err?.exitReason === 'string' && err.exitReason.trim()
    ? err.exitReason
    : (err instanceof Error ? err.message : 'coding work failed')
  return {
    command: fallback.command,
    recentOutput: fallback.recentOutput,
    exitReason: normalizeCodingSingleLine(
      sanitizeCodingTelemetryText(rawExit, CODING_EXIT_REASON_MAX_CHARS * 2, projectPath, profile, authToken),
      CODING_EXIT_REASON_MAX_CHARS,
    ),
    stderr: rawStderr
      ? sanitizeCodingTelemetryText(rawStderr, CODING_STDERR_MAX_CHARS, projectPath, profile, authToken)
      : fallback.stderr,
    lastActivityAt: new Date().toISOString(),
  }
}

async function resolveCommitIdentityArgs(workGit: (args: string[]) => Promise<string>): Promise<string[]> {
  // Hosts without global git user.name/user.email (e.g. fresh containers/VPS) would fail
  // git commit after the worker finished editing; supply a local fallback only when unset.
  const name = await workGit(['config', '--get', 'user.name']).catch(() => '')
  const email = await workGit(['config', '--get', 'user.email']).catch(() => '')
  const args: string[] = []
  if (!name) args.push('-c', 'user.name=Cumora Coding')
  if (!email) args.push('-c', 'user.email=cumora-coding@local')
  return args
}

async function gitBare(
  gitDir: string,
  args: string[],
  signal?: AbortSignal,
  authToken?: string | null,
): Promise<string> {
  const overlay = githubGitAuthOverlay(authToken)
  const result = await run('git', [...overlay.gitArgs, `--git-dir=${gitDir}`, ...safeGitArgs, ...args], {
    cwd: dirname(gitDir), env: { ...gitEnv(), ...overlay.env }, timeout: 60_000, maxBuffer: 1024 * 1024, signal,
  }).catch((error: ExecError) => {
    const detail = gitErrorDetail(error, [authToken])
    throw Object.assign(new Error(detail ? `git ${args[0]} failed: ${detail}` : `git ${args[0]} failed`), {
      code: error.code,
      stderr: error.stderr,
    })
  })
  return result.stdout.trim()
}

async function cloneBareRepo(
  remoteUrl: string,
  bareRepo: string,
  signal: AbortSignal,
  authToken?: string | null,
  githubAuthFile?: string,
): Promise<void> {
  const overlay = githubGitAuthOverlay(authToken)
  try {
    await run('git', [
      ...overlay.gitArgs, ...safeGitArgs, 'clone', '--bare', '--no-local', '--depth=50', '--', remoteUrl, bareRepo,
    ], {
      cwd: dirname(bareRepo), env: { ...gitEnv(), ...overlay.env }, timeout: 180_000, maxBuffer: 2 * 1024 * 1024, signal,
    })
  } catch (error) {
    throw await formatHostGitFailure({
      operation: 'git clone',
      error,
      remoteUrl,
      authToken,
      githubAuthFile,
    })
  }
}

function parseSymrefHead(output: string): string | null {
  const match = /^ref:\s+refs\/heads\/([^\s]+)\tHEAD$/m.exec(output)
  return match ? match[1] : null
}

async function fetchBareRepo(
  bareRepo: string,
  remoteUrl: string,
  signal: AbortSignal,
  authToken?: string | null,
  githubAuthFile?: string,
): Promise<string> {
  let symrefOut: string
  try {
    symrefOut = await gitBare(bareRepo, ['ls-remote', '--symref', '--', 'origin', 'HEAD'], signal, authToken)
  } catch (error) {
    throw await formatHostGitFailure({
      operation: 'git fetch',
      error,
      remoteUrl,
      authToken,
      githubAuthFile,
    })
  }
  let base = parseSymrefHead(symrefOut)
  if (!base) {
    base = await gitBare(bareRepo, ['symbolic-ref', '--short', 'HEAD'], signal).catch(() => '')
  }
  if (!base || base.startsWith('-')) throw new Error('repository has no default branch')
  await gitBare(bareRepo, ['check-ref-format', `refs/heads/${base}`], signal)
  const overlay = githubGitAuthOverlay(authToken)
  try {
    await run('git', [
      ...overlay.gitArgs, `--git-dir=${bareRepo}`, ...safeGitArgs,
      'fetch', '--depth=50', '--no-tags', '--', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`,
    ], {
      cwd: dirname(bareRepo), env: { ...gitEnv(), ...overlay.env }, timeout: 180_000, maxBuffer: 2 * 1024 * 1024, signal,
    })
  } catch (error) {
    throw await formatHostGitFailure({
      operation: 'git fetch',
      error,
      remoteUrl,
      authToken,
      githubAuthFile,
    })
  }
  const fetchedSha = await gitBare(bareRepo, ['rev-parse', '--verify', `refs/remotes/origin/${base}^{commit}`], signal)
  await gitBare(bareRepo, ['update-ref', `refs/heads/${base}`, fetchedSha], signal)
  await gitBare(bareRepo, ['symbolic-ref', 'HEAD', `refs/heads/${base}`], signal)
  return base
}

async function ensureOwnedNestedDir(ownedRoot: string, parts: string[]): Promise<string> {
  let current = ownedRoot
  for (const part of parts) {
    current = join(current, part)
    const existing = await lstat(current).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (!existing) {
      await mkdir(current, { mode: 0o700 })
    }
    const stat = await lstat(current)
    if (stat.isSymbolicLink() || !stat.isDirectory() ||
        (process.platform !== 'win32' && (!ownerMatches(stat.uid) || (stat.mode & 0o077) !== 0))) {
      throw new Error('coding repository cache directory must be owned by the daemon user')
    }
    const resolved = await realpath(current)
    if (resolved !== current) throw new Error('coding repository cache path contains a symlink')
  }
  return current
}

async function verifyOwnedBareRepo(bareRepo: string, expectedRemoteUrl: string, signal?: AbortSignal): Promise<void> {
  const stat = await lstat(bareRepo)
  if (stat.isSymbolicLink() || !stat.isDirectory() ||
      (process.platform !== 'win32' && (!ownerMatches(stat.uid) || (stat.mode & 0o077) !== 0))) {
    throw new Error('cached coding repository must be an owned directory with mode 0700')
  }
  if (await realpath(bareRepo) !== bareRepo) {
    throw new Error('cached coding repository path contains a symlink')
  }
  for (const required of ['HEAD', 'config']) {
    const fileStat = await lstat(join(bareRepo, required)).catch(() => null)
    if (!fileStat || fileStat.isSymbolicLink() || !fileStat.isFile()) {
      throw new Error('cached coding repository is missing git metadata')
    }
  }
  const actualOrigin = await pushTarget((a) => gitBare(bareRepo, a, signal), 'origin')
  if (digestTarget(actualOrigin) !== digestTarget(expectedRemoteUrl)) {
    throw new Error('cached coding repository remote does not match URL')
  }
}

interface RepoCacheMeta {
  version: 1
  repoUrl: string
  lastUsedAt: number
}

interface UrlSessionMeta {
  version: 1
  sessionId: string
  repoUrl: string
  base: string
}

async function writeJsonMeta(metaPath: string, data: RepoCacheMeta | UrlSessionMeta): Promise<void> {
  const temp = `${metaPath}.${randomUUID()}`
  try {
    await writeFile(temp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    await rename(temp, metaPath)
  } finally {
    await rm(temp, { force: true }).catch(() => {})
  }
}

async function readJsonMeta(metaPath: string): Promise<Record<string, unknown>> {
  const fd = await open(metaPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await fd.stat()
    if (!stat.isFile() || stat.size > 16 * 1024 ||
        (process.platform !== 'win32' && ((stat.mode & 0o777) !== 0o600 || !ownerMatches(stat.uid)))) {
      throw new Error('coding metadata has invalid permissions')
    }
    const parsed = JSON.parse(await fd.readFile('utf8'))
    if (!parsed || typeof parsed !== 'object') throw new Error('coding metadata is malformed')
    return parsed as Record<string, unknown>
  } finally {
    await fd.close()
  }
}

async function readRepoCacheMeta(metaPath: string): Promise<RepoCacheMeta> {
  const parsed = await readJsonMeta(metaPath)
  if (parsed.version !== 1 || typeof parsed.repoUrl !== 'string' || typeof parsed.lastUsedAt !== 'number') {
    throw new Error('coding repository cache metadata is malformed')
  }
  return parsed as unknown as RepoCacheMeta
}

async function readUrlSessionMeta(metaPath: string): Promise<UrlSessionMeta> {
  const parsed = await readJsonMeta(metaPath)
  if (parsed.version !== 1 || typeof parsed.sessionId !== 'string' ||
      typeof parsed.repoUrl !== 'string' || typeof parsed.base !== 'string' || !parsed.base) {
    throw new Error('coding session metadata is malformed')
  }
  return parsed as unknown as UrlSessionMeta
}

async function syncCachedBareRepo(
  bareRepo: string,
  canonicalUrl: string,
  remoteUrl: string,
  signal: AbortSignal,
  authToken?: string | null,
  githubAuthFile?: string,
): Promise<string> {
  const existing = await lstat(bareRepo).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  if (!existing) {
    const tmpBare = `${bareRepo}.tmp-${randomUUID()}`
    try {
      await cloneBareRepo(remoteUrl, tmpBare, signal, authToken, githubAuthFile)
      if (process.platform !== 'win32') await chmod(tmpBare, 0o700)
      const base = await gitBare(tmpBare, ['symbolic-ref', '--short', 'HEAD'], signal).catch(() => '')
      if (!base || base.startsWith('-')) throw new Error('repository has no default branch')
      await gitBare(tmpBare, ['check-ref-format', `refs/heads/${base}`], signal)
      const headSha = await gitBare(tmpBare, ['rev-parse', '--verify', `refs/heads/${base}^{commit}`], signal)
      await gitBare(tmpBare, ['update-ref', `refs/remotes/origin/${base}`, headSha], signal)
      await writeJsonMeta(join(tmpBare, REPO_CACHE_META_FILE), {
        version: 1, repoUrl: canonicalUrl, lastUsedAt: Date.now(),
      })
      await rename(tmpBare, bareRepo)
      return base
    } catch (error) {
      await rm(tmpBare, { recursive: true, force: true }).catch(() => {})
      throw error
    }
  }
  await verifyOwnedBareRepo(bareRepo, remoteUrl, signal)
  const base = await fetchBareRepo(bareRepo, remoteUrl, signal, authToken, githubAuthFile)
  await writeJsonMeta(join(bareRepo, REPO_CACHE_META_FILE), {
    version: 1, repoUrl: canonicalUrl, lastUsedAt: Date.now(),
  })
  return base
}

async function hasActiveWorktrees(bareRepo: string, isActive: boolean): Promise<boolean> {
  if (isActive) return true
  const headStat = await lstat(join(bareRepo, 'HEAD')).catch(() => null)
  if (headStat && !headStat.isSymbolicLink() && headStat.isFile()) {
    await gitBare(bareRepo, ['worktree', 'prune']).catch(() => {})
  }
  const worktreesDir = join(bareRepo, 'worktrees')
  try {
    const entries = await readdir(worktreesDir)
    return entries.length > 0
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
    // Fail safe: if we cannot verify worktree state, treat the repo as in use.
    return true
  }
}

async function directorySizeBytes(rootPath: string): Promise<number> {
  let total = 0
  const stack = [rootPath]
  while (stack.length > 0) {
    const dir = stack.pop()!
    let entries: string[]
    try {
      entries = await readdir(dir)
    } catch {
      continue
    }
    for (const name of entries) {
      const full = join(dir, name)
      const stat = await lstat(full).catch(() => null)
      if (!stat || stat.isSymbolicLink()) continue
      if (stat.isDirectory()) stack.push(full)
      else if (stat.isFile()) total += stat.size
    }
  }
  return total
}

async function pruneEmptyParentDirs(startDir: string, stopRoot: string): Promise<void> {
  let current = startDir
  while (current !== stopRoot && current.startsWith(`${stopRoot}${sep}`)) {
    try {
      await rmdir(current)
    } catch {
      break
    }
    current = dirname(current)
  }
}

export interface CodingRepoGcOptions {
  activeRepoDirs?: ReadonlySet<string>
  maxAgeMs?: number
  maxBytes?: number
  staleTmpMs?: number
  now?: number
}

export interface CodingRepoGcResult {
  removedByTtl: string[]
  removedBySize: string[]
  removedStaleTmp: string[]
  keptBytes: number
}

/** Reclaim unused ghq-cached bare repositories under `~/.cumora/coding-repos`
 *  once they have no active worktrees and either exceed `maxAgeMs` (7 days) or
 *  push total cache size over `maxBytes` (2 GiB, evicted LRU). Also removes
 *  abandoned `.git.tmp-*` clone directories and prunes empty parent folders. */
export async function gcCodingRepoCache(
  reposRoot = repoCacheRoot,
  options: CodingRepoGcOptions = {},
): Promise<CodingRepoGcResult> {
  const maxAgeMs = options.maxAgeMs ?? CODING_REPO_CACHE_TTL_MS
  const maxBytes = options.maxBytes ?? CODING_REPO_CACHE_MAX_BYTES
  const staleTmpMs = options.staleTmpMs ?? STALE_CLONE_TMP_MS
  const now = options.now ?? Date.now()
  const result: CodingRepoGcResult = { removedByTtl: [], removedBySize: [], removedStaleTmp: [], keptBytes: 0 }

  let ownedRoot: string
  try {
    const stat = await lstat(reposRoot)
    if (stat.isSymbolicLink() || !stat.isDirectory() || (process.platform !== 'win32' && !ownerMatches(stat.uid))) {
      return result
    }
    ownedRoot = await realpath(reposRoot)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return result
    throw error
  }

  const activeSet = new Set<string>()
  for (const dir of options.activeRepoDirs ?? []) {
    activeSet.add(await realpath(dir).catch(() => dir))
  }

  interface CachedRepoEntry {
    path: string
    inUse: boolean
    lastUsedAt: number
    sizeBytes: number
  }
  const repos: CachedRepoEntry[] = []

  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 8) return
    const entries = await readdir(dir).catch(() => [])
    for (const name of entries) {
      const full = join(dir, name)
      const stat = await lstat(full).catch(() => null)
      if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) continue
      if (process.platform !== 'win32' && !ownerMatches(stat.uid)) continue
      if (/\.git\.tmp-[0-9a-f-]+$/i.test(name)) {
        if (now - stat.mtimeMs >= staleTmpMs) {
          await rm(full, { recursive: true, force: true }).catch(() => {})
          await pruneEmptyParentDirs(dir, ownedRoot)
          result.removedStaleTmp.push(full)
        }
        continue
      }
      if (name.endsWith('.git')) {
        const inUse = await hasActiveWorktrees(full, activeSet.has(full))
        const meta = await readRepoCacheMeta(join(full, REPO_CACHE_META_FILE)).catch(() => null)
        const lastUsedAt = meta?.lastUsedAt ?? stat.mtimeMs
        const sizeBytes = await directorySizeBytes(full)
        repos.push({ path: full, inUse, lastUsedAt, sizeBytes })
        continue
      }
      await walk(full, depth + 1)
    }
  }
  await walk(ownedRoot, 0)

  const kept: CachedRepoEntry[] = []
  for (const repo of repos) {
    if (!repo.inUse && now - repo.lastUsedAt >= maxAgeMs) {
      await rm(repo.path, { recursive: true, force: true }).catch(() => {})
      await pruneEmptyParentDirs(dirname(repo.path), ownedRoot)
      result.removedByTtl.push(repo.path)
    } else {
      kept.push(repo)
    }
  }

  let totalBytes = kept.reduce((sum, repo) => sum + repo.sizeBytes, 0)
  if (totalBytes > maxBytes) {
    const evictable = kept
      .filter((repo) => !repo.inUse)
      .sort((a, b) => (a.lastUsedAt - b.lastUsedAt) || a.path.localeCompare(b.path))
    for (const repo of evictable) {
      if (totalBytes <= maxBytes) break
      await rm(repo.path, { recursive: true, force: true }).catch(() => {})
      await pruneEmptyParentDirs(dirname(repo.path), ownedRoot)
      totalBytes -= repo.sizeBytes
      result.removedBySize.push(repo.path)
    }
  }
  result.keptBytes = totalBytes
  return result
}

const DEFAULT_MAX_CONCURRENT_CODING_TURNS = 8
const DEFAULT_TIMEOUT_FORCE_GRACE_MS = 5_000
const repoAdminLocks = new Map<string, Promise<void>>()

/** Serialize brief git admin mutations (clone/fetch/worktree add/remove/branch -D)
 *  on the same repository while keeping long-running coding turns fully concurrent
 *  across independent session worktrees. */
async function withRepoAdminLock<T>(repoKey: string, fn: () => Promise<T>): Promise<T> {
  const prev = repoAdminLocks.get(repoKey) ?? Promise.resolve()
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const tail = prev.then(() => gate, () => gate)
  repoAdminLocks.set(repoKey, tail)
  await prev.catch(() => {})
  try {
    return await fn()
  } finally {
    release()
    if (repoAdminLocks.get(repoKey) === tail) repoAdminLocks.delete(repoKey)
  }
}

function formatTimeoutDuration(ms: number): string {
  const secs = Math.max(1, Math.round(ms / 1000))
  if (secs % 3600 === 0) return `${secs / 3600}h`
  if (secs % 60 === 0) return `${secs / 60}m`
  if (secs >= 60) return `${Math.floor(secs / 60)}m ${secs % 60}s`
  return `${secs}s`
}

export interface RunCodingWorkOptions {
  /** Separate SIGKILL signal when two-stage stop -> force kill is used. */
  forceSignal?: AbortSignal
  /** Called when the engine turn begins and whenever stdout/stderr activity arrives. */
  onActivity?: () => void
  /** Called once the engine turn exits (before host git add/commit) so idle timeout only guards the turn itself. */
  onTurnEnd?: () => void
}

export async function runCodingWork(
  work: CodingWork,
  project: LocalCodingProject | null,
  signal: AbortSignal,
  root = worktreeRoot,
  turn: (input: CodingWorktreeTurnInput) => Promise<CodingWorktreeTurnResult> = runCodingWorktreeTurn,
  providersFile = providersPath,
  reposDir = repoCacheRoot,
  resolveRemoteUrl: (canonicalUrl: string) => string = (url) => url,
  githubAuthFile = githubAuthPath,
  onProgress?: (progress: CodingWorkProgress) => void,
  options?: RunCodingWorkOptions,
): Promise<CodingWorkResult> {
  const op = work.operation
  const storedGithub = await readStoredGithubAuth(githubAuthFile).catch(() => null)
  const authToken = storedGithub?.token ?? null
  const telemetry: CodingTurnTelemetry = {
    command: null,
    recentOutput: null,
    exitReason: null,
    stderr: null,
    lastActivityAt: new Date().toISOString(),
  }
  const emitStep = (
    patch: Partial<CodingWorkProgress>,
    sanitizePath = project?.path ?? '',
    profile: ProviderProfile | null = null,
  ) => {
    if (patch.command !== undefined) {
      telemetry.command = patch.command ? sanitizeCodingCommand(patch.command, sanitizePath, profile, authToken) : null
    }
    if (patch.recentOutput !== undefined) {
      telemetry.recentOutput = patch.recentOutput
        ? sanitizeCodingTelemetryText(patch.recentOutput, CODING_OUTPUT_MAX_CHARS, sanitizePath, profile, authToken)
        : null
    }
    if (patch.stderr !== undefined) {
      telemetry.stderr = patch.stderr
        ? sanitizeCodingTelemetryText(patch.stderr, CODING_STDERR_MAX_CHARS, sanitizePath, profile, authToken)
        : null
    }
    telemetry.lastActivityAt = patch.lastActivityAt ?? new Date().toISOString()
    try {
      onProgress?.({
        command: telemetry.command,
        recentOutput: telemetry.recentOutput,
        stderr: telemetry.stderr,
        lastActivityAt: telemetry.lastActivityAt,
      })
    } catch { /* Best-effort progress reporting never breaks job execution. */ }
  }

  if (work.repoUrl) {
    const canonicalUrl = normalizeCodingRepoUrl(work.repoUrl)
    if (!canonicalUrl || canonicalUrl !== work.repoUrl ||
        !sessionIdFormat.test(work.sessionId) || work.branch !== `cumora/${work.sessionId}` ||
        !codingEngine(work.engine) || work.projectKey !== codingKeyFromRepoUrl(canonicalUrl) ||
        work.projectBinding !== codingRepoUrlBinding(canonicalUrl)) {
      throw new Error('invalid or changed coding session identity')
    }
    const ownedRoot = await ensureOwnedDir(root, true)
    const wt = join(ownedRoot, work.sessionId)

    if (op.kind === 'cleanup') {
      emitStep({ command: `git worktree remove ${work.branch}` })
      const wtStat = await lstat(wt).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      if (wtStat?.isSymbolicLink()) throw new Error('refusing to remove symlinked worktree path')
      const reposRootStat = await lstat(reposDir).catch((error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null
        throw error
      })
      let bareRepo: string | null = null
      if (reposRootStat && !reposRootStat.isSymbolicLink() && reposRootStat.isDirectory() &&
          (process.platform === 'win32' || ownerMatches(reposRootStat.uid))) {
        const ownedReposRoot = await realpath(reposDir)
        const candidate = codingRepoCachePath(ownedReposRoot, canonicalUrl)
        const bareStat = await lstat(candidate).catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return null
          throw error
        })
        if (bareStat && !bareStat.isSymbolicLink() && bareStat.isDirectory() &&
            (process.platform === 'win32' || ownerMatches(bareStat.uid)) &&
            await realpath(candidate).catch(() => '') === candidate) {
          bareRepo = candidate
        }
      }
      if (bareRepo) {
        await withRepoAdminLock(bareRepo, async () => {
          if (wtStat) {
            await gitBare(bareRepo, ['worktree', 'remove', '--force', wt], signal).catch(async () => {
              await rm(wt, { recursive: true, force: true })
              await gitBare(bareRepo, ['worktree', 'prune'], signal)
            })
          } else {
            await gitBare(bareRepo, ['worktree', 'prune'], signal)
          }
          await gitBare(bareRepo, ['branch', '-D', '--', work.branch], signal).catch(() => {})
        })
      } else if (wtStat) {
        await rm(wt, { recursive: true, force: true })
      }
      return {
        ok: true,
        detail: 'Worktree and local session branch removed',
        command: telemetry.command,
        exitReason: 'Cleaned up',
        lastActivityAt: new Date().toISOString(),
      }
    }

    const ownedReposRoot = await ensureOwnedDir(reposDir, true)
    const { parentParts, leaf } = codingRepoCacheParts(canonicalUrl)
    const parentDir = await ensureOwnedNestedDir(ownedReposRoot, parentParts)
    const bareRepo = join(parentDir, leaf)
    const admin = join(bareRepo, 'worktrees', basename(wt))
    const sessionMetaPath = join(admin, SESSION_META_FILE)
    const remoteUrl = resolveRemoteUrl(canonicalUrl)

    let base: string
    if (op.kind === 'launch') {
      base = await withRepoAdminLock(bareRepo, async () => {
        const existingWt = await lstat(wt).catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') return null
          throw error
        })
        if (existingWt) {
          if (!op.retry) throw new Error('coding worktree already exists')
          if (existingWt.isSymbolicLink()) throw new Error('refusing to remove symlinked worktree path')
          const bareExists = await lstat(bareRepo).then((s) => !s.isSymbolicLink() && s.isDirectory()).catch(() => false)
          if (bareExists) {
            await gitBare(bareRepo, ['worktree', 'remove', '--force', wt], signal).catch(async () => {
              await rm(wt, { recursive: true, force: true })
              await gitBare(bareRepo, ['worktree', 'prune'], signal)
            })
          } else {
            await rm(wt, { recursive: true, force: true })
          }
        }
        const hasCache = Boolean(await lstat(bareRepo).catch(() => null))
        emitStep({ command: `${hasCache ? 'git fetch' : 'git clone'} ${canonicalUrl}` }, ownedReposRoot)
        try {
          const syncedBase = await syncCachedBareRepo(bareRepo, canonicalUrl, remoteUrl, signal, authToken, githubAuthFile)
          emitStep({ command: `git worktree add ${work.branch}` }, ownedReposRoot)
          await gitBare(bareRepo, ['check-ref-format', `refs/heads/${work.branch}`], signal)
          if (op.retry) {
            await gitBare(bareRepo, ['worktree', 'prune'], signal).catch(() => {})
            await gitBare(bareRepo, ['branch', '-D', '--', work.branch], signal).catch(() => {})
          }
          try {
            await gitBare(bareRepo, ['worktree', 'add', '--no-track', '-b', work.branch, wt, `refs/remotes/origin/${syncedBase}`], signal)
            await writeJsonMeta(sessionMetaPath, {
              version: 1, sessionId: work.sessionId, repoUrl: canonicalUrl, base: syncedBase,
            })
          } catch (error) {
            await gitBare(bareRepo, ['worktree', 'remove', '--force', wt], signal).catch(async () => {
              await rm(wt, { recursive: true, force: true }).catch(() => {})
              await gitBare(bareRepo, ['worktree', 'prune'], signal).catch(() => {})
            })
            await gitBare(bareRepo, ['branch', '-D', '--', work.branch], signal).catch(() => {})
            throw error
          }
          return syncedBase
        } catch (error) {
          if (error instanceof CodingTurnAbortedError) throw error
          const msg = sanitizeWorkerError(error instanceof Error ? error.message : 'coding launch failed', ownedReposRoot, null, authToken)
          throw new CodingTurnError(msg, sanitizeErrorTelemetry(error, telemetry, ownedReposRoot, null, authToken))
        }
      })
    } else {
      base = await withRepoAdminLock(bareRepo, async () => {
        await verifyOwnedBareRepo(bareRepo, remoteUrl, signal)
        const sessionMeta = await readUrlSessionMeta(sessionMetaPath)
        if (sessionMeta.sessionId !== work.sessionId || sessionMeta.repoUrl !== canonicalUrl) {
          throw new Error('coding session metadata mismatch')
        }
        await writeJsonMeta(join(bareRepo, REPO_CACHE_META_FILE), {
          version: 1, repoUrl: canonicalUrl, lastUsedAt: Date.now(),
        })
        return sessionMeta.base
      })
    }

    return executeWorktreeOperation({
      work,
      op,
      common: bareRepo,
      wt,
      admin,
      remote: 'origin',
      base,
      remoteDigest: digestTarget(remoteUrl),
      sanitizePath: ownedReposRoot,
      ghCwd: ownedRoot,
      signal,
      forceSignal: options?.forceSignal,
      onActivity: options?.onActivity,
      onTurnEnd: options?.onTurnEnd,
      turn,
      providersFile,
      authToken,
      githubAuthFile,
      telemetry,
      emitStep,
    })
  }

  if (!sessionIdFormat.test(work.sessionId) || work.branch !== `cumora/${work.sessionId}` || !codingEngine(work.engine)) {
    throw new Error('invalid or changed coding worktree identity')
  }
  const projectMatches = Boolean(
    project && work.projectKey === project.key && work.projectBinding === codingProjectBinding(project) && remoteName.test(project.remote),
  )

  // Handle cleanup BEFORE strict `.git` verification and even when the
  // registered repo was removed or moved, so a failed launch, corrupted
  // worktree, or 24h idle session can always be torn down cleanly.
  if (op.kind === 'cleanup') {
    emitStep({ command: `git worktree remove ${work.branch}` }, project?.path ?? '')
    const ownedRoot = await ensureOwnedDir(root, true)
    const wt = join(ownedRoot, work.sessionId)
    const stat = await lstat(wt).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return null
      throw e
    })
    if (stat?.isSymbolicLink()) throw new Error('refusing to remove symlinked worktree path')
    const common = project && projectMatches ? await repoGit(project.path).catch(() => null) : null
    if (common && project) {
      await withRepoAdminLock(common, async () => {
        if (stat) {
          await git(common, project.path, ['worktree', 'remove', '--force', wt], signal).catch(async () => {
            await rm(wt, { recursive: true, force: true })
            await git(common, project.path, ['worktree', 'prune'], signal)
          })
        } else {
          await git(common, project.path, ['worktree', 'prune'], signal)
        }
        // Reclaim the session's local branch so repeated sessions do not leak refs.
        await git(common, project.path, ['branch', '-D', '--', work.branch], signal).catch(() => {})
      })
      return {
        ok: true,
        detail: 'Worktree and local session branch removed',
        command: telemetry.command,
        exitReason: 'Cleaned up',
        lastActivityAt: new Date().toISOString(),
      }
    }
    if (stat) await rm(wt, { recursive: true, force: true })
    return {
      ok: true,
      detail: 'Worktree removed (coding project no longer available)',
      command: telemetry.command,
      exitReason: 'Cleaned up',
      lastActivityAt: new Date().toISOString(),
    }
  }

  if (!project || !projectMatches) {
    throw new Error('invalid or changed coding worktree identity')
  }
  const common = await repoGit(project.path)
  const ownedRoot = await ensureOwnedDir(root, true)
  const wt = join(ownedRoot, work.sessionId)
  const admin = join(common, 'worktrees', basename(wt))

  if (op.kind === 'launch') {
    await withRepoAdminLock(common, async () => {
      emitStep({ command: `git worktree add ${work.branch}` }, project.path)
      // Bootstrap uses the registered clone before a linked worktree exists.
      await checkCodingBranch(common, project.path, work.branch)
      await checkCodingBranch(common, project.path, project.base)
      const existingWt = await lstat(wt).catch((e: NodeJS.ErrnoException) => {
        if (e.code === 'ENOENT') return null
        throw e
      })
      if (existingWt) {
        if (!op.retry) throw new Error('coding worktree already exists')
        if (existingWt.isSymbolicLink()) throw new Error('refusing to remove symlinked worktree path')
        await git(common, project.path, ['worktree', 'remove', '--force', wt], signal).catch(async () => {
          await rm(wt, { recursive: true, force: true })
          await git(common, project.path, ['worktree', 'prune'], signal)
        })
      }
      if (op.retry) {
        await git(common, project.path, ['worktree', 'prune'], signal).catch(() => {})
        await git(common, project.path, ['branch', '-D', '--', work.branch], signal).catch(() => {})
      }
      await git(common, project.path, ['worktree', 'add', '-b', work.branch, wt, `refs/heads/${project.base}`], signal)
    })
  }

  return executeWorktreeOperation({
    work,
    op,
    common,
    wt,
    admin,
    remote: project.remote,
    base: project.base,
    remoteDigest: project.remoteDigest,
    sanitizePath: project.path,
    ghCwd: project.path,
    signal,
    forceSignal: options?.forceSignal,
    onActivity: options?.onActivity,
    onTurnEnd: options?.onTurnEnd,
    turn,
    providersFile,
    authToken,
    githubAuthFile,
    telemetry,
    emitStep,
  })
}

async function executeWorktreeOperation(ctx: {
  work: CodingWork
  op: CodingWork['operation']
  common: string
  wt: string
  admin: string
  remote: string
  base: string
  remoteDigest: string
  sanitizePath: string
  ghCwd: string
  signal: AbortSignal
  forceSignal?: AbortSignal
  onActivity?: () => void
  onTurnEnd?: () => void
  turn: (input: CodingWorktreeTurnInput) => Promise<CodingWorktreeTurnResult>
  providersFile: string
  authToken: string | null
  githubAuthFile: string
  telemetry: CodingTurnTelemetry
  emitStep: (patch: Partial<CodingWorkProgress>, sanitizePath?: string, profile?: ProviderProfile | null) => void
}): Promise<CodingWorkResult> {
  const {
    work, op, common, wt, admin, remote, base, remoteDigest, sanitizePath, ghCwd,
    signal, forceSignal, onActivity, onTurnEnd, turn, providersFile, authToken, githubAuthFile, telemetry, emitStep,
  } = ctx
  const workGit = async (args: string[], gitSignal?: AbortSignal, withAuth = false) => {
    await verifyCodingGitFile(wt, admin)
    return git(admin, wt, args, gitSignal, withAuth ? authToken : null)
  }

  await verifyCodingGitFile(wt, admin)
  await workGit(['check-ref-format', `refs/heads/${work.branch}`], signal)
  if (await workGit(['symbolic-ref', 'HEAD'], signal) !== `refs/heads/${work.branch}`) {
    throw new Error('coding worktree branch changed')
  }
  if (forceSignal?.aborted) throw new CodingTurnAbortedError('force')
  if (signal.aborted) throw new CodingTurnAbortedError('graceful')

  if (op.kind === 'launch' || op.kind === 'send') {
    let profile: ProviderProfile | null = null
    let baseEnv: NodeJS.ProcessEnv = { ...process.env }
    let model = work.model ?? null
    let fastModel = work.fastModel ?? null
    if (work.providerProfile) {
      // Fail closed if a Claude provider profile is bound but missing/corrupt or mismatched.
      if (work.engine !== 'claude') throw new Error('provider profiles are only supported for Claude coding workers')
      const profiles = await readProviderProfiles(providersFile)
      profile = profiles.find((p) => p.id === work.providerProfile) ?? null
      if (!profile) throw new Error(`coding provider profile "${work.providerProfile}" is not configured on this computer`)
      baseEnv = providerProfileEnv({ ...baseEnv, CUMORA_BYOA_ALLOW_UNSANDBOXED: '0' }, profile)
      model = work.model || profile.model
      fastModel = work.fastModel || profile.fastModel
    }
    const workerTmp = await realpath(await mkdtemp(join(tmpdir(), 'cumora-coding-')))
    try {
      const prompt = [
        'Implement and verify changes locally in this git worktree.',
        'Cumora handles git commit and publication after your turn; do not attempt to push.',
        'Report checks run and any blockers concisely.',
        '',
        op.prompt,
      ].join('\n')
      const initialEngineCmd = work.engine === 'claude'
        ? ['claude', ...(model ? ['--model', model] : [])].join(' ')
        : ['codex exec', ...(model ? ['--model', model] : [])].join(' ')
      emitStep({ command: initialEngineCmd }, sanitizePath, profile)
      onActivity?.()
      let result: CodingWorktreeTurnResult
      try {
        result = await turn({
          engine: work.engine, worktree: wt, repoGitDir: common, workerTmp,
          prompt, resumeId: work.resumeId, signal, forceSignal, onActivity, baseEnv, model, fastModel,
          onProgress: (update) => emitStep(update, sanitizePath, profile),
        })
      } finally {
        onTurnEnd?.()
      }
      if (forceSignal?.aborted) throw new CodingTurnAbortedError('force', undefined, sanitizeErrorTelemetry(null, telemetry, sanitizePath, profile, authToken))
      if (signal.aborted) throw new CodingTurnAbortedError('graceful', undefined, sanitizeErrorTelemetry(null, telemetry, sanitizePath, profile, authToken))
      const turnCommand = result.command
        ? sanitizeCodingCommand(result.command, sanitizePath, profile, authToken)
        : telemetry.command
      const turnOutput = result.recentOutput !== undefined
        ? (result.recentOutput ? sanitizeCodingTelemetryText(result.recentOutput, CODING_OUTPUT_MAX_CHARS, sanitizePath, profile, authToken) : null)
        : telemetry.recentOutput
      const turnStderr = result.stderr !== undefined
        ? (result.stderr ? sanitizeCodingTelemetryText(result.stderr, CODING_STDERR_MAX_CHARS, sanitizePath, profile, authToken) : null)
        : telemetry.stderr
      emitStep({ command: 'git commit' }, sanitizePath, profile)
      await workGit(['add', '--all', '--', '.'], signal)
      if (await workGit(['diff', '--cached', '--name-only'], signal)) {
        const identity = await resolveCommitIdentityArgs((a) => workGit(a, signal))
        await workGit([...identity, 'commit', '--no-gpg-sign', '-m', 'Implement Cumora coding task'], signal)
      }
      const detail = sanitizeWorkerError(result.detail, sanitizePath, profile, authToken)
      return {
        ok: true,
        detail,
        resumeId: result.resumeId,
        headSha: await workGit(['rev-parse', 'HEAD'], signal),
        command: turnCommand ?? telemetry.command,
        recentOutput: turnOutput || detail || null,
        exitReason: result.exitReason ?? 'Completed',
        stderr: turnStderr,
        lastActivityAt: result.lastActivityAt ?? new Date().toISOString(),
      }
    } catch (error) {
      if (error instanceof CodingTurnAbortedError) {
        throw new CodingTurnAbortedError(
          error.mode,
          sanitizeWorkerError(error.message, sanitizePath, profile, authToken),
          sanitizeErrorTelemetry(error, telemetry, sanitizePath, profile, authToken),
        )
      }
      const msg = sanitizeWorkerError(
        error instanceof Error ? error.message : 'coding turn failed',
        sanitizePath, profile, authToken,
      )
      throw new CodingTurnError(msg, sanitizeErrorTelemetry(error, telemetry, sanitizePath, profile, authToken))
    } finally {
      await rm(workerTmp, { recursive: true, force: true })
    }
  }

  if (!('approvedHeadSha' in op) || !codingSha(op.approvedHeadSha) ||
      await workGit(['rev-parse', 'HEAD'], signal) !== op.approvedHeadSha) {
    throw new Error('coding worktree HEAD no longer matches the approved SHA')
  }

  const url = await pushTarget((a) => workGit(a, signal), remote)
  if (digestTarget(url) !== remoteDigest) throw new Error('coding project push destination changed')
  const ref = `refs/heads/${work.branch}`
  signal.throwIfAborted()
  if (op.kind === 'delete_branch') {
    emitStep({ command: `git push --delete ${remote} ${work.branch}` }, sanitizePath)
    try {
      await workGit([
        'push', '--no-follow-tags', '--recurse-submodules=no',
        `--force-with-lease=${ref}:${op.approvedHeadSha}`, '--', remote, `:${ref}`,
      ], undefined, true)
    } catch (error) {
      const formatted = await formatHostGitFailure({
        operation: 'git push (delete remote branch)',
        error,
        remoteUrl: url,
        authToken,
        githubAuthFile,
      })
      throw new CodingTurnError(formatted.message, sanitizeErrorTelemetry(formatted, telemetry, sanitizePath, null, authToken))
    }
    return {
      ok: true,
      detail: 'Remote coding branch deleted',
      command: telemetry.command,
      exitReason: 'Completed',
      lastActivityAt: new Date().toISOString(),
    }
  }
  let githubRepo: string | undefined
  if (op.kind === 'pr') {
    githubRepo = parseGithubRepoFromRemote(url) ?? undefined
    if (!githubRepo) throw new Error('pull requests require a github.com push remote')
  }
  emitStep({ command: `git push ${remote} ${work.branch}` }, sanitizePath)
  // Never abort mid-push once started; let git finish so the outcome stays known.
  try {
    await workGit(['push', '--no-follow-tags', '--recurse-submodules=no', '--', remote, `${op.approvedHeadSha}:${ref}`], undefined, true)
  } catch (error) {
    const formatted = await formatHostGitFailure({
      operation: 'git push',
      error,
      remoteUrl: url,
      authToken,
      githubAuthFile,
    })
    throw new CodingTurnError(formatted.message, sanitizeErrorTelemetry(formatted, telemetry, sanitizePath, null, authToken))
  }
  if (!githubRepo) {
    return {
      ok: true,
      detail: 'Approved commit pushed',
      command: telemetry.command,
      exitReason: 'Completed',
      lastActivityAt: new Date().toISOString(),
    }
  }
  await verifyCodingGitFile(wt, admin)
  emitStep({ command: `gh pr create --repo ${githubRepo} --head ${work.branch}` }, sanitizePath)
  const ghEnv = authToken ? { ...gitEnv(), GH_TOKEN: authToken } : gitEnv()
  const prUrl = await run('gh', [
    'pr', 'create', '--repo', githubRepo, '--base', base,
    '--head', work.branch, `--title=${work.title}`, `--body=Cumora coding session ${work.sessionId}`,
  ], { cwd: ghCwd, env: ghEnv, timeout: 60_000, maxBuffer: 1024 * 1024 })
    .then(({ stdout }) => stdout.trim())
    .catch(async (createErr) => {
      // If a PR already exists for this branch (e.g. second turn pushed), return its URL cleanly.
      const existing = await run('gh', [
        'pr', 'view', work.branch, '--repo', githubRepo!, '--json', 'url', '--jq', '.url',
      ], { cwd: ghCwd, env: ghEnv, timeout: 30_000, maxBuffer: 256 * 1024 })
        .then(({ stdout }) => stdout.trim())
        .catch(() => '')
      if (existing.startsWith('https://github.com/')) return existing
      const formatted = await formatHostGitFailure({
        operation: 'gh pr create (commit was pushed)',
        error: createErr,
        remoteUrl: url,
        authToken,
        githubAuthFile,
      })
      throw new CodingTurnError(formatted.message, sanitizeErrorTelemetry(formatted, telemetry, sanitizePath, null, authToken))
    })
  return {
    ok: true,
    detail: 'Pull request ready',
    link: prUrl,
    command: telemetry.command,
    exitReason: 'Completed',
    lastActivityAt: new Date().toISOString(),
  }
}

type CodingApi = <T>(path: string, body: object) => Promise<T>

/** Coalesce live progress telemetry into bounded, single-in-flight HTTP POSTs.
 *  Never throws or delays final result submission once `close()` is called. */
export function createCodingProgressReporter(
  api: CodingApi,
  workId: string,
  options: { intervalMs?: number; commandMinMs?: number } = {},
) {
  const intervalMs = options.intervalMs ?? CODING_PROGRESS_INTERVAL_MS
  const commandMinMs = options.commandMinMs ?? CODING_PROGRESS_COMMAND_MIN_MS
  let closed = false
  let inFlight: Promise<void> | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let lastSentAt = 0
  let lastSentCommand: string | null | undefined
  let queued: CodingWorkProgress | null = null

  const clearTimer = () => {
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }

  const schedule = (delayMs: number) => {
    if (closed || timer || !queued) return
    timer = setTimeout(() => {
      timer = null
      flush()
    }, Math.max(0, delayMs))
    timer.unref?.()
  }

  const flush = () => {
    if (closed || inFlight || !queued) return
    const payload = queued
    queued = null
    lastSentAt = Date.now()
    lastSentCommand = payload.command
    inFlight = api(`/api/computers/me/coding/work/${workId}/progress`, payload)
      .then(() => {})
      .catch(() => { /* Best-effort telemetry: server will still receive final /result. */ })
      .finally(() => {
        inFlight = null
        if (!closed && queued) {
          const wait = Math.max(0, intervalMs - (Date.now() - lastSentAt))
          schedule(wait)
        }
      })
  }

  return {
    push(update: CodingWorkProgress) {
      if (closed) return
      queued = update
      const now = Date.now()
      const sinceLast = now - lastSentAt
      const commandChanged = update.command !== lastSentCommand
      if (lastSentAt === 0 || (commandChanged && sinceLast >= commandMinMs) || sinceLast >= intervalMs) {
        clearTimer()
        flush()
      } else {
        schedule((commandChanged ? commandMinMs : intervalMs) - sinceLast)
      }
    },
    async close() {
      closed = true
      queued = null
      clearTimer()
      if (inFlight) await inFlight.catch(() => {})
    },
  }
}

function isTerminalClientError(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status
  if (typeof status === 'number') return status >= 400 && status < 500 && status !== 408 && status !== 429
  const msg = error instanceof Error ? error.message : String(error)
  const match = /\bHTTP (4\d\d)\b|\b(400|401|403|404|409|422)\b/.exec(msg)
  const code = match ? Number(match[1] ?? match[2]) : 0
  return code >= 400 && code < 500 && code !== 408 && code !== 429
}

export interface CreateCodingWorkerOptions {
  /** Override the coding turn runner (for deterministic tests with fake sessions). */
  turn?: (input: CodingWorktreeTurnInput) => Promise<CodingWorktreeTurnResult>
  /** Maximum concurrent non-cleanup coding jobs per computer (default 8). Cleanup jobs never wait on this cap. */
  maxConcurrentTurns?: number
  /** Delay between SIGTERM and SIGKILL when a timeout fires (default 5s). */
  timeoutForceGraceMs?: number
  /** Override remote URL resolution for URL-cloned repos (used by local git tests). */
  resolveRemoteUrl?: (canonicalUrl: string) => string
}

interface ActiveCodingJob {
  workId: string
  sessionId: string
  isCleanup: boolean
  gracefulController: AbortController
  forceController: AbortController
  requestedEndReason: CodingEndReason | null
  timeoutKind: 'idle' | 'max_runtime' | null
  timeoutMs: number | null
  idleTimer: ReturnType<typeof setTimeout> | null
  maxRuntimeTimer: ReturnType<typeof setTimeout> | null
  forceEscalationTimer: ReturnType<typeof setTimeout> | null
  promise: Promise<void>
  requestGracefulStop: (reason?: CodingEndReason) => void
  requestForceKill: (reason?: CodingEndReason) => void
  resetIdleTimer: () => void
  clearIdleTimer: () => void
  clearTimers: () => void
}

export function createCodingWorker(
  api: CodingApi,
  projectsFile = registryPath,
  reposDir = repoCacheRoot,
  worktreesDir = worktreeRoot,
  options: CreateCodingWorkerOptions = {},
) {
  const stop = new AbortController()
  const turnRunner = options.turn ?? runCodingWorktreeTurn
  const maxConcurrentTurns = Math.max(1, options.maxConcurrentTurns ?? DEFAULT_MAX_CONCURRENT_CODING_TURNS)
  const timeoutForceGraceMs = Math.max(10, options.timeoutForceGraceMs ?? DEFAULT_TIMEOUT_FORCE_GRACE_MS)
  const resolveRemoteUrl = options.resolveRemoteUrl ?? ((url: string) => url)
  let stopping = false
  let claiming: Promise<void> | undefined
  let requested = false
  let lastGcAt = 0

  /** Active jobs keyed by sessionId so one stalled session never blocks others. */
  const activeJobs = new Map<string, ActiveCodingJob>()
  /** Controls arriving slightly before a job registers or during reconnects. */
  const queuedControls = new Map<string, 'stop' | 'kill'>()
  /** Reference counts of bare repo cache directories currently in use by concurrent jobs. */
  const activeRepoCounts = new Map<string, number>()
  /** Finished job results waiting for delivery to the server, keyed by workId. */
  const pendingReports = new Map<string, CodingWorkResult>()
  let flushingReports: Promise<void> | null = null

  const trackRepoDir = (dir: string | null) => {
    if (!dir) return
    activeRepoCounts.set(dir, (activeRepoCounts.get(dir) ?? 0) + 1)
  }
  const untrackRepoDir = (dir: string | null) => {
    if (!dir) return
    const next = (activeRepoCounts.get(dir) ?? 1) - 1
    if (next <= 0) activeRepoCounts.delete(dir)
    else activeRepoCounts.set(dir, next)
  }

  const reportAll = async () => {
    if (flushingReports) {
      await flushingReports
      return
    }
    flushingReports = (async () => {
      let transientError: unknown = null
      for (const [workId, result] of [...pendingReports.entries()]) {
        try {
          await api(`/api/computers/me/coding/work/${workId}/result`, result)
          pendingReports.delete(workId)
        } catch (error) {
          // A terminal 4xx (e.g. session/room deleted while job ran) will never succeed on retry;
          // drop it so one deleted session cannot permanently deadlock subsequent work.
          if (isTerminalClientError(error)) {
            console.warn(`[coding] dropping unreportable result for job ${workId}: ${error instanceof Error ? error.message : String(error)}`)
            pendingReports.delete(workId)
            continue
          }
          transientError ??= error
        }
      }
      if (transientError) throw transientError
    })().finally(() => { flushingReports = null })
    await flushingReports
  }

  const controlJob = (sessionId: string, workId: string, action: 'stop' | 'kill'): boolean => {
    const job = activeJobs.get(sessionId)
    if (!job || job.workId !== workId) {
      const existing = queuedControls.get(workId)
      if (existing !== 'kill') queuedControls.set(workId, action)
      if (queuedControls.size > 200) {
        const oldest = queuedControls.keys().next().value
        if (oldest) queuedControls.delete(oldest)
      }
      return false
    }
    if (action === 'kill') job.requestForceKill('force_kill')
    else job.requestGracefulStop('graceful_stop')
    return true
  }

  const applyControls = (controls: readonly CodingControlDirective[] | undefined) => {
    if (!Array.isArray(controls)) return
    for (const directive of controls) {
      controlJob(directive.sessionId, directive.workId, directive.mode === 'force' ? 'kill' : 'stop')
    }
  }

  const startJob = (work: CodingWork, project: LocalCodingProject | null) => {
    const previousJob = activeJobs.get(work.sessionId)
    if (previousJob) {
      // A new operation for the SAME session (e.g., admin close+cleanup after cancelling a
      // running job) must wait until the previous child exits before touching its worktree.
      previousJob.requestForceKill('cancelled')
    }

    const isCleanup = work.operation.kind === 'cleanup'
    const isTurn = work.operation.kind === 'launch' || work.operation.kind === 'send'
    const idleTimeoutMs = isTurn && typeof work.idleTimeoutMs === 'number' && work.idleTimeoutMs > 0
      ? work.idleTimeoutMs
      : null
    const maxRuntimeMs = typeof work.maxRuntimeMs === 'number' && work.maxRuntimeMs > 0
      ? work.maxRuntimeMs
      : null

    const gracefulController = new AbortController()
    const forceController = new AbortController()

    const job: ActiveCodingJob = {
      workId: work.id,
      sessionId: work.sessionId,
      isCleanup,
      gracefulController,
      forceController,
      requestedEndReason: null,
      timeoutKind: null,
      timeoutMs: null,
      idleTimer: null,
      maxRuntimeTimer: null,
      forceEscalationTimer: null,
      promise: Promise.resolve(),
      clearTimers() {
        if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null }
        if (this.maxRuntimeTimer) { clearTimeout(this.maxRuntimeTimer); this.maxRuntimeTimer = null }
        if (this.forceEscalationTimer) { clearTimeout(this.forceEscalationTimer); this.forceEscalationTimer = null }
      },
      requestGracefulStop(reason = 'graceful_stop') {
        if (this.forceController.signal.aborted) return
        if (!this.requestedEndReason) this.requestedEndReason = reason
        if (!this.gracefulController.signal.aborted) this.gracefulController.abort()
      },
      requestForceKill(reason = 'force_kill') {
        if (this.timeoutKind === null) this.requestedEndReason = reason
        if (this.forceEscalationTimer) { clearTimeout(this.forceEscalationTimer); this.forceEscalationTimer = null }
        if (!this.gracefulController.signal.aborted) this.gracefulController.abort()
        if (!this.forceController.signal.aborted) this.forceController.abort()
      },
      resetIdleTimer() {
        if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null }
        if (!idleTimeoutMs || this.gracefulController.signal.aborted || this.forceController.signal.aborted) return
        this.idleTimer = setTimeout(() => {
          triggerTimeout('idle', idleTimeoutMs)
        }, idleTimeoutMs)
        this.idleTimer.unref?.()
      },
      clearIdleTimer() {
        if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null }
      },
    }

    const triggerTimeout = (kind: 'idle' | 'max_runtime', ms: number) => {
      if (job.forceController.signal.aborted || job.timeoutKind !== null) return
      job.timeoutKind = kind
      job.timeoutMs = ms
      job.requestedEndReason = 'timeout'
      if (!job.gracefulController.signal.aborted) job.gracefulController.abort()
      if (!job.forceEscalationTimer) {
        job.forceEscalationTimer = setTimeout(() => {
          job.forceEscalationTimer = null
          if (!job.forceController.signal.aborted) job.forceController.abort()
        }, timeoutForceGraceMs)
        job.forceEscalationTimer.unref?.()
      }
    }

    const trackedRepoDir = work.repoUrl && normalizeCodingRepoUrl(work.repoUrl) === work.repoUrl
      ? codingRepoCachePath(reposDir, work.repoUrl)
      : null
    trackRepoDir(trackedRepoDir)
    activeJobs.set(work.sessionId, job)

    const pendingControl = queuedControls.get(work.id)
    if (pendingControl) {
      queuedControls.delete(work.id)
      if (pendingControl === 'kill') job.requestForceKill('force_kill')
      else job.requestGracefulStop('graceful_stop')
    }

    job.promise = (async () => {
      const progress = createCodingProgressReporter(api, work.id)
      let result: CodingWorkResult
      try {
        if (previousJob) await previousJob.promise.catch(() => {})
        if (stop.signal.aborted) job.requestForceKill(job.requestedEndReason ?? 'graceful_stop')

        if (maxRuntimeMs !== null) {
          job.maxRuntimeTimer = setTimeout(() => {
            triggerTimeout('max_runtime', maxRuntimeMs)
          }, maxRuntimeMs)
          job.maxRuntimeTimer.unref?.()
        }

        if (!work.repoUrl && !project && work.operation.kind !== 'cleanup') {
          throw new Error('coding project is no longer registered')
        }
        result = await runCodingWork(
          work,
          project,
          job.gracefulController.signal,
          worktreesDir,
          turnRunner,
          providersPath,
          reposDir,
          resolveRemoteUrl,
          githubAuthPath,
          (update) => progress.push(update),
          {
            forceSignal: job.forceController.signal,
            onActivity: () => job.resetIdleTimer(),
            onTurnEnd: () => job.clearIdleTimer(),
          },
        )
      } catch (error) {
        const errTelemetry = error instanceof CodingTurnError || error instanceof CodingTurnAbortedError
          ? error.telemetry
          : undefined
        const sharedTelemetry = errTelemetry
          ? {
              command: errTelemetry.command,
              recentOutput: errTelemetry.recentOutput,
              stderr: errTelemetry.stderr,
              lastActivityAt: errTelemetry.lastActivityAt ?? new Date().toISOString(),
            }
          : { lastActivityAt: new Date().toISOString() }
        if (job.timeoutKind) {
          const duration = formatTimeoutDuration(job.timeoutMs ?? maxRuntimeMs ?? idleTimeoutMs ?? 0)
          const detail = job.timeoutKind === 'idle'
            ? `Coding session timed out after ${duration} without activity`
            : `Coding session timed out after ${duration} (max runtime limit)`
          const exitReason = job.timeoutKind === 'idle'
            ? `Timed out (${duration} without activity)`
            : `Timed out (${duration} max runtime)`
          result = { ok: false, endReason: 'timeout', exitReason, detail, ...sharedTelemetry }
        } else if (
          job.requestedEndReason === 'force_kill' ||
          (error instanceof CodingTurnAbortedError && error.mode === 'force')
        ) {
          result = {
            ok: false,
            endReason: 'force_kill',
            exitReason: 'Force killed',
            detail: 'Coding session force-killed',
            ...sharedTelemetry,
          }
        } else if (
          job.requestedEndReason === 'graceful_stop' ||
          (error instanceof CodingTurnAbortedError && error.mode === 'graceful')
        ) {
          result = {
            ok: false,
            endReason: 'graceful_stop',
            exitReason: 'Stopped gracefully',
            detail: 'Coding session stopped gracefully',
            ...sharedTelemetry,
          }
        } else if (job.requestedEndReason === 'cancelled') {
          result = {
            ok: false,
            endReason: 'cancelled',
            exitReason: 'Cancelled',
            detail: 'Coding session cancelled',
            ...sharedTelemetry,
          }
        } else {
          const msg = error instanceof Error ? error.message : 'coding work failed'
          const sanitized = sanitizeWorkerError(msg, project?.path ?? '')
          if (errTelemetry) {
            result = {
              ok: false,
              detail: sanitized,
              command: errTelemetry.command,
              recentOutput: errTelemetry.recentOutput,
              exitReason: errTelemetry.exitReason,
              stderr: errTelemetry.stderr,
              lastActivityAt: errTelemetry.lastActivityAt,
            }
          } else {
            result = {
              ok: false,
              detail: sanitized,
              exitReason: normalizeCodingSingleLine(sanitized, CODING_EXIT_REASON_MAX_CHARS),
              lastActivityAt: new Date().toISOString(),
            }
          }
        }
      } finally {
        await progress.close()
        job.clearTimers()
        untrackRepoDir(trackedRepoDir)
        if (activeJobs.get(work.sessionId) === job) activeJobs.delete(work.sessionId)
      }

      pendingReports.set(work.id, { ...result, detail: result.detail.slice(0, 4000) })
      await reportAll().catch(() => {
        console.warn('[coding] could not report coding work result; will retry on next heartbeat')
      })
      if (!stopping && !stop.signal.aborted) scheduleClaim()
    })()
  }

  const claimLoop = async () => {
    do {
      requested = false
      await reportAll()
      if (stopping || stop.signal.aborted) return
      if (Date.now() - lastGcAt >= CODING_REPO_GC_INTERVAL_MS) {
        lastGcAt = Date.now()
        await gcCodingRepoCache(reposDir, { activeRepoDirs: new Set(activeRepoCounts.keys()) }).catch((error) => {
          console.warn(`[coding] repository cache GC warning: ${error instanceof Error ? error.message : String(error)}`)
        })
      }
      let projects: LocalCodingProject[]
      try {
        projects = await readCodingProjects(projectsFile)
      } catch (error) {
        console.warn(`[coding] invalid coding-projects.json: ${error instanceof Error ? error.message : String(error)}`)
        return
      }
      for (;;) {
        if (stopping || stop.signal.aborted) return
        const activeTurnCount = [...activeJobs.values()].filter((j) => !j.isCleanup).length
        const activeWorkIds = [...new Set([
          ...[...activeJobs.values()].map((j) => j.workId),
          ...pendingReports.keys(),
        ])]
        const { work, controls } = await api<{
          work: CodingWork | null
          controls?: CodingControlDirective[]
        }>('/api/computers/me/coding/claim', {
          projects: projects.map(({ key, label, ...entry }) => ({ key, label, binding: codingProjectBinding({ key, label, ...entry }) })),
          maxConcurrentTurns,
          activeTurns: activeTurnCount,
          activeWorkIds,
        })
        applyControls(controls)
        if (!work) break
        if (activeJobs.get(work.sessionId)?.workId === work.id) break
        const project = work.repoUrl ? null : (projects.find((p) => p.key === work.projectKey) ?? null)
        startJob(work, project)
      }
    } while (requested)
  }

  const scheduleClaim = () => {
    if (stopping || stop.signal.aborted) return
    requested = true
    claiming ??= claimLoop().catch(() => {
      console.warn('[coding] could not pull or report coding work; retry on the next heartbeat')
    }).finally(() => { claiming = undefined })
  }

  return {
    get isBusy(): boolean { return activeJobs.size > 0 },
    get activeSessionIds(): string[] { return [...activeJobs.keys()] },
    pull(_force = false) {
      scheduleClaim()
    },
    control(sessionId: string, workId: string, action: 'stop' | 'kill'): boolean {
      return controlJob(sessionId, workId, action)
    },
    /** Stop accepting new jobs while letting in-flight coding turns finish during shutdown grace. */
    beginStop() {
      stopping = true
    },
    async stop() {
      stopping = true
      stop.abort()
      for (const job of activeJobs.values()) job.requestForceKill('graceful_stop')
      await claiming
      await Promise.allSettled([...activeJobs.values()].map((j) => j.promise))
      // Report completed operations before exit even when shutdown aborted the next pull.
      if (pendingReports.size > 0) {
        await reportAll().catch(() => console.warn('[coding] could not report final coding work before exit'))
      }
    },
  }
}
