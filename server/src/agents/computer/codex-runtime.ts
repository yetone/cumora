import { createHash, randomUUID } from 'node:crypto'
import { type BigIntStats, lstatSync, mkdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'

// Keep pointers to the isolated runtime separate from pre-upgrade threads.
export const CODEX_SESSION_SCOPE = 'runtime'
export const CODEX_LOGIN_COMMAND = 'cumora agent computer --codex-login'
export const CODEX_MIGRATE_COMMAND = 'cumora agent computer --migrate-codex-sessions'
export const CODEX_RUNTIME_CONFIG_ARGS = [
  '-c', 'memories.generate_memories=false',
  '-c', 'memories.use_memories=false',
]

export function codexRuntimeHome(): string {
  return join(homedir(), '.cumora', 'codex-runtime')
}

interface SharedAuth { source: string; fileId: string; symlink?: true }
let sharingFailureNoted = false

function fileId(info: BigIntStats): string { return `${info.dev}:${info.ino}` }

function samePath(left: string, right: string): boolean {
  if (relative(left, right) === '') return true
  try { return relative(realpathSync(left), realpathSync(right)) === '' }
  catch { return false }
}

function authLinkSource(path: string): string | undefined {
  try { return resolve(dirname(path), readlinkSync(path)) }
  catch (err) {
    const { code } = err as NodeJS.ErrnoException
    if (code === 'ENOENT' || code === 'EINVAL' || code === 'ENOTDIR') return undefined
    throw err
  }
}

function isLegacyAuthPair(current: BigIntStats, source: string, target: string): boolean {
  if (!current.isFile() || current.nlink < 2n || samePath(source, target)) return false
  const original = statSync(source, { bigint: true, throwIfNoEntry: false })
  return original !== undefined && fileId(current) === fileId(original)
}

function authFileText(path: string): string | null {
  try { return readFileSync(path, 'utf8') }
  catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw err
  }
}

/** Share auth.json in place, retaining ownership information across daemon restarts. */
function syncSharedAuth(home: string, sourceHome?: string): void {
  const target = join(home, 'auth.json')
  const marker = join(home, 'auth.shared.json')
  const text = authFileText(marker)
  let shared: SharedAuth | null = null
  if (text !== null) {
    try { shared = JSON.parse(text) }
    catch { throw new Error(`Invalid Codex authentication link metadata: ${marker}`) }
    if (!shared || typeof shared.source !== 'string' || !isAbsolute(shared.source)
      || typeof shared.fileId !== 'string' || !/^\d+:\d+$/.test(shared.fileId)
      || (shared.symlink !== undefined && shared.symlink !== true)) {
      throw new Error(`Invalid Codex authentication link metadata: ${marker}`)
    }
  }
  const sourceRoot = sourceHome && resolve(sourceHome)
  let source = sourceRoot && !samePath(sourceRoot, home)
    ? join(sourceRoot, 'auth.json') : shared?.source
  if (!source) return
  const current = lstatSync(target, { bigint: true, throwIfNoEntry: false })
  if (current && shared && source !== shared.source) {
    const redirected = authLinkSource(source)
    if (samePath(source, target) || (redirected && samePath(redirected, target))) source = shared.source
  }
  const linkedSource = current?.isSymbolicLink() ? authLinkSource(target) : undefined
  if (current?.isSymbolicLink() && !linkedSource) return
  const followsSource = linkedSource !== undefined && relative(linkedSource, source) === ''
  const recordedLink = linkedSource !== undefined && shared && relative(linkedSource, shared.source) === ''
  const recordedLegacy = current?.isFile() && !shared?.symlink && shared?.fileId === fileId(current)
  if (current && !followsSource && !recordedLink && !recordedLegacy && !isLegacyAuthPair(current, source, target)) {
    // An independently configured runtime login always takes precedence.
    if (shared) rmSync(marker, { force: true })
    return
  }
  if (recordedLegacy && samePath(source, target)) return
  const original = statSync(source, { bigint: true, throwIfNoEntry: false })
  if (original && !original.isFile()) throw new Error(`Codex authentication source is not a file: ${source}`)
  let linkedId = current ? fileId(current) : shared?.fileId
  let createdId: string | undefined
  if (!followsSource || !original) {
    if (current) {
      const latest = lstatSync(target, { bigint: true, throwIfNoEntry: false })
      if (latest && fileId(latest) !== linkedId) return
      rmSync(target, { force: true })
    }
    if (original) {
      try {
        symlinkSync(source, target, 'file')
        const created = lstatSync(target, { bigint: true, throwIfNoEntry: false })
        if (!created?.isSymbolicLink()) return
        createdId = linkedId = fileId(created)
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'EEXIST') return
        if (!sharingFailureNoted) {
          sharingFailureNoted = true
          console.warn(`[codex] cannot share the personal login (${(err as NodeJS.ErrnoException).code ?? 'filesystem error'}); run ${CODEX_LOGIN_COMMAND} to sign in separately.`)
        }
      }
    }
  }
  if (!linkedId || (shared?.source === source && shared.symlink)) return
  const temporary = `${marker}.${randomUUID()}.tmp`
  try {
    writeFileSync(temporary, JSON.stringify({ source, fileId: linkedId, symlink: true }), { flag: 'wx', mode: 0o600 })
    renameSync(temporary, marker)
  } catch (err) {
    const linked = lstatSync(target, { bigint: true, throwIfNoEntry: false })
    if (linked?.isSymbolicLink() && fileId(linked) === createdId) rmSync(target, { force: true })
    throw err
  } finally { rmSync(temporary, { force: true }) }
}

/** Idle app-server processes must reload after login, logout or token rotation. */
export function codexAuthFingerprint(home = codexRuntimeHome()): string | null | undefined {
  syncSharedAuth(home)
  const text = authFileText(join(home, 'auth.json'))
  if (text === null) return null
  try { JSON.parse(text) } catch { return undefined }
  return createHash('sha256').update(text).digest('hex')
}

/** Only Codex children get this environment; other engines keep their homes. */
export function codexRuntimeEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const home = codexRuntimeHome()
  mkdirSync(home, { recursive: true, mode: 0o700 })
  syncSharedAuth(home, env.CODEX_HOME || join(homedir(), '.codex'))
  return { ...env, CODEX_HOME: home, CODEX_SQLITE_HOME: home }
}
