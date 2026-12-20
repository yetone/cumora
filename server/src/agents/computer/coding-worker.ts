import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, mkdir, mkdtemp, open, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join } from 'node:path'
import { promisify } from 'node:util'
import {
  codingEngine, codingKey, codingKeyFromRepoUrl, codingProjects, codingSha, normalizeCodingRepoUrl,
  type CodingProject, type CodingWork, type CodingWorkResult,
} from '../../../../shared/coding.js'
import { runCodingWorktreeTurn, type CodingWorktreeTurnInput } from './engine.js'
import { providerProfileEnv, readProviderProfiles, redactProviderSecret, type ProviderProfile } from './provider-profiles.js'

const run = promisify(execFile)
const stateDir = join(homedir(), '.cumora')
const registryPath = join(stateDir, 'coding-projects.json')
const providersPath = join(stateDir, 'providers.json')
const worktreeRoot = join(stateDir, 'coding-worktrees')
const ephemeralRoot = join(stateDir, 'coding-ephemeral')
export const EPHEMERAL_GC_MS = 24 * 60 * 60_000
const EPHEMERAL_GC_INTERVAL_MS = 10 * 60_000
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

export function ephemeralCodingProjectBinding(canonicalRepoUrl: string): string {
  return createHash('sha256').update(`ephemeral\0${canonicalRepoUrl}`).digest('hex')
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

async function git(gitDir: string, worktree: string, args: string[], signal?: AbortSignal): Promise<string> {
  const result = await run('git', [`--git-dir=${gitDir}`, `--work-tree=${worktree}`, ...safeGitArgs, ...args], {
    // Run from outside model-written files. Every repository location is explicit.
    cwd: dirname(gitDir), env: gitEnv(), timeout: 60_000, maxBuffer: 1024 * 1024, signal,
  }).catch((error: NodeJS.ErrnoException) => {
    // Git error output can include credential-bearing remote URLs.
    throw Object.assign(new Error(`git ${args[0]} failed`), { code: error.code })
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

function sanitizeWorkerError(message: string, projectPath: string, profile?: ProviderProfile | null): string {
  let clean = redactProviderSecret(message, profile ?? undefined)
  const home = homedir()
  if (projectPath) clean = clean.replaceAll(projectPath, '<repo>')
  if (home) clean = clean.replaceAll(home, '~')
  return clean.slice(0, 4000)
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

async function gitBare(gitDir: string, args: string[], signal?: AbortSignal): Promise<string> {
  const result = await run('git', [`--git-dir=${gitDir}`, ...safeGitArgs, ...args], {
    cwd: dirname(gitDir), env: gitEnv(), timeout: 60_000, maxBuffer: 1024 * 1024, signal,
  }).catch((error: NodeJS.ErrnoException) => {
    throw Object.assign(new Error(`git ${args[0]} failed`), { code: error.code })
  })
  return result.stdout.trim()
}

async function cloneBareRepo(repoUrl: string, bareRepo: string, signal: AbortSignal): Promise<void> {
  await run('git', [
    ...safeGitArgs, 'clone', '--bare', '--no-local', '--depth=50', '--', repoUrl, bareRepo,
  ], {
    cwd: dirname(bareRepo), env: gitEnv(), timeout: 180_000, maxBuffer: 2 * 1024 * 1024, signal,
  }).catch((error: NodeJS.ErrnoException) => {
    throw Object.assign(new Error('git clone failed — check repository URL and host git/gh credentials'), { code: error.code })
  })
}

interface EphemeralMeta {
  version: 1
  sessionId: string
  repoUrl: string
  base: string
  lastActiveAt: number
}

async function writeEphemeralMeta(metaPath: string, meta: EphemeralMeta): Promise<void> {
  const temp = `${metaPath}.${randomUUID()}`
  try {
    await writeFile(temp, JSON.stringify(meta, null, 2) + '\n', { mode: 0o600, flag: 'wx' })
    await rename(temp, metaPath)
  } finally {
    await rm(temp, { force: true }).catch(() => {})
  }
}

async function readEphemeralMeta(metaPath: string): Promise<EphemeralMeta> {
  const fd = await open(metaPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await fd.stat()
    if (!stat.isFile() || stat.size > 16 * 1024 ||
        (process.platform !== 'win32' && ((stat.mode & 0o777) !== 0o600 || !ownerMatches(stat.uid)))) {
      throw new Error('ephemeral coding metadata has invalid permissions')
    }
    const parsed = JSON.parse(await fd.readFile('utf8')) as Partial<EphemeralMeta>
    if (parsed?.version !== 1 || typeof parsed.sessionId !== 'string' ||
        typeof parsed.repoUrl !== 'string' || typeof parsed.base !== 'string' || !parsed.base ||
        typeof parsed.lastActiveAt !== 'number') {
      throw new Error('ephemeral coding metadata is malformed')
    }
    return parsed as EphemeralMeta
  } finally {
    await fd.close()
  }
}

/** Remove stale ephemeral clone directories older than `maxAgeMs` so interrupted
 *  or abandoned URL sessions never accumulate disk usage on the host. */
export async function gcEphemeralCodingClones(
  root = ephemeralRoot,
  activeSessionId: string | null = null,
  maxAgeMs = EPHEMERAL_GC_MS,
  now = Date.now(),
): Promise<string[]> {
  let ownedRoot: string
  try {
    const stat = await lstat(root)
    if (!stat.isDirectory() || (process.platform !== 'win32' && !ownerMatches(stat.uid))) return []
    ownedRoot = await realpath(root)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
  const removed: string[] = []
  const entries = await readdir(ownedRoot)
  for (const name of entries) {
    if (!sessionIdFormat.test(name) || name === activeSessionId) continue
    const sessionDir = join(ownedRoot, name)
    const stat = await lstat(sessionDir).catch(() => null)
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) continue
    const meta = await readEphemeralMeta(join(sessionDir, 'meta.json')).catch(() => null)
    const touchedAt = meta?.lastActiveAt ?? stat.mtimeMs
    if (now - touchedAt >= maxAgeMs) {
      await rm(sessionDir, { recursive: true, force: true }).catch(() => {})
      removed.push(name)
    }
  }
  return removed
}

export async function runCodingWork(
  work: CodingWork,
  project: LocalCodingProject | null,
  signal: AbortSignal,
  root = worktreeRoot,
  turn: (input: CodingWorktreeTurnInput) => Promise<{ detail: string; resumeId: string }> = runCodingWorktreeTurn,
  providersFile = providersPath,
  ephemeralDir = ephemeralRoot,
  cloneRepo: (repoUrl: string, bareRepo: string, signal: AbortSignal) => Promise<void> = cloneBareRepo,
): Promise<CodingWorkResult> {
  const op = work.operation
  if (work.repoUrl) {
    const canonicalUrl = normalizeCodingRepoUrl(work.repoUrl)
    if (!canonicalUrl || canonicalUrl !== work.repoUrl ||
        !sessionIdFormat.test(work.sessionId) || work.branch !== `cumora/${work.sessionId}` ||
        !codingEngine(work.engine) || work.projectKey !== codingKeyFromRepoUrl(canonicalUrl) ||
        work.projectBinding !== ephemeralCodingProjectBinding(canonicalUrl)) {
      throw new Error('invalid or changed ephemeral coding session identity')
    }
    const ownedEphemeral = await ensureOwnedDir(ephemeralDir, true)
    const sessionDir = join(ownedEphemeral, work.sessionId)
    const bareRepo = join(sessionDir, 'repo.git')
    const wt = join(sessionDir, 'worktree')
    const admin = join(bareRepo, 'worktrees', 'worktree')
    const metaPath = join(sessionDir, 'meta.json')

    if (op.kind === 'cleanup') {
      const stat = await lstat(sessionDir).catch((e: NodeJS.ErrnoException) => {
        if (e.code === 'ENOENT') return null
        throw e
      })
      if (stat) {
        if (stat.isSymbolicLink()) throw new Error('refusing to remove symlinked ephemeral session path')
        await rm(sessionDir, { recursive: true, force: true })
      }
      return { ok: true, detail: 'Ephemeral clone, worktree, and local session branch removed' }
    }

    let base: string
    if (op.kind === 'launch') {
      if (await lstat(sessionDir).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'ENOENT') throw e })) {
        throw new Error('ephemeral coding session directory already exists')
      }
      await mkdir(sessionDir, { mode: 0o700 })
      try {
        await cloneRepo(canonicalUrl, bareRepo, signal)
        base = await gitBare(bareRepo, ['symbolic-ref', '--short', 'HEAD'], signal).catch(() => '')
        if (!base || base.startsWith('-')) throw new Error('repository has no default branch')
        await gitBare(bareRepo, ['check-ref-format', `refs/heads/${base}`], signal)
        await gitBare(bareRepo, ['rev-parse', '--verify', `refs/heads/${base}^{commit}`], signal)
        await gitBare(bareRepo, ['check-ref-format', `refs/heads/${work.branch}`], signal)
        await writeEphemeralMeta(metaPath, {
          version: 1, sessionId: work.sessionId, repoUrl: canonicalUrl, base, lastActiveAt: Date.now(),
        })
        await gitBare(bareRepo, ['worktree', 'add', '-b', work.branch, wt, `refs/heads/${base}`], signal)
      } catch (error) {
        await rm(sessionDir, { recursive: true, force: true }).catch(() => {})
        throw error
      }
    } else {
      const meta = await readEphemeralMeta(metaPath)
      if (meta.sessionId !== work.sessionId || meta.repoUrl !== canonicalUrl) {
        throw new Error('ephemeral coding session metadata mismatch')
      }
      base = meta.base
      await writeEphemeralMeta(metaPath, { ...meta, lastActiveAt: Date.now() })
    }

    return executeWorktreeOperation({
      work,
      op,
      common: bareRepo,
      wt,
      admin,
      remote: 'origin',
      base,
      remoteDigest: digestTarget(canonicalUrl),
      sanitizePath: sessionDir,
      ghCwd: sessionDir,
      signal,
      turn,
      providersFile,
    })
  }

  if (!project || !sessionIdFormat.test(work.sessionId) || work.branch !== `cumora/${work.sessionId}` ||
      !codingEngine(work.engine) || work.projectKey !== project.key || work.projectBinding !== codingProjectBinding(project) ||
      !remoteName.test(project.remote)) {
    throw new Error('invalid or changed coding worktree identity')
  }
  const common = await repoGit(project.path)
  const ownedRoot = await ensureOwnedDir(root, true)
  const wt = join(ownedRoot, work.sessionId)
  const admin = join(common, 'worktrees', basename(wt))

  // Handle cleanup BEFORE strict `.git` verification so a failed launch, corrupted
  // worktree, or dirty crashed turn can always be torn down cleanly.
  if (op.kind === 'cleanup') {
    const stat = await lstat(wt).catch((e: NodeJS.ErrnoException) => {
      if (e.code === 'ENOENT') return null
      throw e
    })
    if (stat) {
      if (stat.isSymbolicLink()) throw new Error('refusing to remove symlinked worktree path')
      await git(common, project.path, ['worktree', 'remove', '--force', wt], signal).catch(async () => {
        await rm(wt, { recursive: true, force: true })
        await git(common, project.path, ['worktree', 'prune'], signal)
      })
    } else {
      await git(common, project.path, ['worktree', 'prune'], signal)
    }
    // Reclaim the session's local branch so repeated sessions do not leak refs.
    await git(common, project.path, ['branch', '-D', '--', work.branch], signal).catch(() => {})
    return { ok: true, detail: 'Worktree and local session branch removed' }
  }

  if (op.kind === 'launch') {
    // Bootstrap uses the registered clone before a linked worktree exists.
    await checkCodingBranch(common, project.path, work.branch)
    await checkCodingBranch(common, project.path, project.base)
    if (await lstat(wt).catch((e: NodeJS.ErrnoException) => { if (e.code !== 'ENOENT') throw e })) {
      throw new Error('coding worktree already exists')
    }
    await git(common, project.path, ['worktree', 'add', '-b', work.branch, wt, `refs/heads/${project.base}`], signal)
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
    turn,
    providersFile,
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
  turn: (input: CodingWorktreeTurnInput) => Promise<{ detail: string; resumeId: string }>
  providersFile: string
}): Promise<CodingWorkResult> {
  const { work, op, common, wt, admin, remote, base, remoteDigest, sanitizePath, ghCwd, signal, turn, providersFile } = ctx
  const workGit = async (args: string[], gitSignal?: AbortSignal) => {
    await verifyCodingGitFile(wt, admin)
    return git(admin, wt, args, gitSignal)
  }

  await verifyCodingGitFile(wt, admin)
  await workGit(['check-ref-format', `refs/heads/${work.branch}`], signal)
  if (await workGit(['symbolic-ref', 'HEAD'], signal) !== `refs/heads/${work.branch}`) {
    throw new Error('coding worktree branch changed')
  }
  signal.throwIfAborted()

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
        'If you run git status or git diff in Claude bash, prefix with GIT_CONFIG_GLOBAL=/dev/null.',
        'Report checks run and any blockers concisely.',
        '',
        op.prompt,
      ].join('\n')
      const result = await turn({
        engine: work.engine, worktree: wt, repoGitDir: common, workerTmp,
        prompt, resumeId: work.resumeId, signal, baseEnv, model, fastModel,
      })
      signal.throwIfAborted()
      await workGit(['add', '--all', '--', '.'], signal)
      if (await workGit(['diff', '--cached', '--name-only'], signal)) {
        const identity = await resolveCommitIdentityArgs((a) => workGit(a, signal))
        await workGit([...identity, 'commit', '--no-gpg-sign', '-m', 'Implement Cumora coding task'], signal)
      }
      return {
        ok: true,
        detail: sanitizeWorkerError(result.detail, sanitizePath, profile),
        resumeId: result.resumeId,
        headSha: await workGit(['rev-parse', 'HEAD'], signal),
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'coding turn failed'
      throw new Error(sanitizeWorkerError(msg, sanitizePath, profile))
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
    await workGit([
      'push', '--no-follow-tags', '--recurse-submodules=no',
      `--force-with-lease=${ref}:${op.approvedHeadSha}`, '--', remote, `:${ref}`,
    ])
    return { ok: true, detail: 'Remote coding branch deleted' }
  }
  let githubRepo: string | undefined
  if (op.kind === 'pr') {
    githubRepo = parseGithubRepoFromRemote(url) ?? undefined
    if (!githubRepo) throw new Error('pull requests require a github.com push remote')
  }
  // Never abort mid-push once started; let git finish so the outcome stays known.
  await workGit(['push', '--no-follow-tags', '--recurse-submodules=no', '--', remote, `${op.approvedHeadSha}:${ref}`])
  if (!githubRepo) return { ok: true, detail: 'Approved commit pushed' }
  await verifyCodingGitFile(wt, admin)
  const prUrl = await run('gh', [
    'pr', 'create', '--repo', githubRepo, '--base', base,
    '--head', work.branch, `--title=${work.title}`, `--body=Cumora coding session ${work.sessionId}`,
  ], { cwd: ghCwd, env: gitEnv(), timeout: 60_000, maxBuffer: 1024 * 1024 })
    .then(({ stdout }) => stdout.trim())
    .catch(async () => {
      // If a PR already exists for this branch (e.g. second turn pushed), return its URL cleanly.
      const existing = await run('gh', [
        'pr', 'view', work.branch, '--repo', githubRepo!, '--json', 'url', '--jq', '.url',
      ], { cwd: ghCwd, env: gitEnv(), timeout: 30_000, maxBuffer: 256 * 1024 })
        .then(({ stdout }) => stdout.trim())
        .catch(() => '')
      if (existing.startsWith('https://github.com/')) return existing
      throw new Error('Approved commit was pushed, but pull request creation failed')
    })
  return { ok: true, detail: 'Pull request ready', link: prUrl }
}

type CodingApi = <T>(path: string, body: object) => Promise<T>

function isTerminalClientError(error: unknown): boolean {
  const status = (error as { status?: unknown } | null)?.status
  if (typeof status === 'number') return status >= 400 && status < 500 && status !== 408 && status !== 429
  const msg = error instanceof Error ? error.message : String(error)
  const match = /\bHTTP (4\d\d)\b|\b(400|401|403|404|409|422)\b/.exec(msg)
  const code = match ? Number(match[1] ?? match[2]) : 0
  return code >= 400 && code < 500 && code !== 408 && code !== 429
}

export function createCodingWorker(api: CodingApi, projectsFile = registryPath, ephemeralDir = ephemeralRoot) {
  const stop = new AbortController()
  let stopping = false
  let active: Promise<void> | undefined
  let busy = false
  let activeSessionId: string | null = null
  let requested = false
  let lastGcAt = 0
  let pending: { id: string; result: CodingWorkResult } | undefined

  const report = async () => {
    const current = pending
    if (!current) return
    try {
      await api(`/api/computers/me/coding/work/${current.id}/result`, current.result)
      pending = undefined
    } catch (error) {
      // A terminal 4xx (e.g. session/room deleted while job ran) will never succeed on retry;
      // drop it so one deleted session cannot permanently deadlock subsequent work.
      if (isTerminalClientError(error)) {
        console.warn(`[coding] dropping unreportable result for job ${current.id}: ${error instanceof Error ? error.message : String(error)}`)
        pending = undefined
        return
      }
      throw error
    }
  }

  const drain = async () => {
    do {
      requested = false
      await report()
      if (stopping || stop.signal.aborted) return
      if (Date.now() - lastGcAt >= EPHEMERAL_GC_INTERVAL_MS) {
        lastGcAt = Date.now()
        await gcEphemeralCodingClones(ephemeralDir, activeSessionId).catch((error) => {
          console.warn(`[coding] ephemeral GC warning: ${error instanceof Error ? error.message : String(error)}`)
        })
      }
      let projects: LocalCodingProject[]
      try {
        projects = await readCodingProjects(projectsFile)
      } catch (error) {
        console.warn(`[coding] invalid coding-projects.json: ${error instanceof Error ? error.message : String(error)}`)
        return
      }
      // Always claim even with zero pre-registered projects so ephemeral URL coding sessions work out of the box.
      const { work } = await api<{ work: CodingWork | null }>('/api/computers/me/coding/claim', {
        projects: projects.map(({ key, label, ...entry }) => ({ key, label, binding: codingProjectBinding({ key, label, ...entry }) })),
      })
      if (!work) continue
      const project = work.repoUrl ? null : (projects.find((p) => p.key === work.projectKey) ?? null)
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(45 * 60_000)])
      busy = true
      activeSessionId = work.sessionId
      let result: CodingWorkResult
      try {
        if (!work.repoUrl && !project) throw new Error('coding project is no longer registered')
        result = await runCodingWork(work, project, signal, worktreeRoot, runCodingWorktreeTurn, providersPath, ephemeralDir)
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'coding work failed'
        result = { ok: false, detail: sanitizeWorkerError(msg, project?.path ?? '') }
      } finally {
        busy = false
        activeSessionId = null
      }
      pending = { id: work.id, result: { ...result, detail: result.detail.slice(0, 4000) } }
      requested = true
    } while (requested || pending)
  }

  return {
    get isBusy(): boolean { return busy },
    pull(_force = false) {
      if (stopping || stop.signal.aborted) return
      requested = true
      active ??= drain().catch(() => {
        console.warn('[coding] could not pull or report coding work; retry on the next heartbeat')
      }).finally(() => { active = undefined })
    },
    /** Stop accepting new jobs while letting an in-flight coding turn finish during shutdown grace. */
    beginStop() {
      stopping = true
    },
    async stop() {
      stopping = true
      stop.abort()
      await active
      // Report a completed operation before exit even when shutdown aborted the next pull.
      if (pending) await report().catch(() => console.warn('[coding] could not report final coding work before exit'))
    },
  }
}
