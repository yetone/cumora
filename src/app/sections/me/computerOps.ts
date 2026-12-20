/**
 * The slow operations on a paired computer. Each asks the computer's daemon
 * to act and waits for the daemon's own report of that act: the request lands
 * on the daemon's next heartbeat, so a cached read or an unrelated engine scan
 * must never pass for the result.
 */
import { api, getPairingServerOrigin } from '@/api/client'
import type { MessageKey } from '@/lib/i18n'
import { useComputers } from '@/stores/computers'
import type { Computer } from '@/types'
import type { CodingTimeouts } from '../../../../shared/coding'
import { ENGINE_UPDATE_TTL_SECONDS } from '../../../../shared/engine-update'
import {
  GITHUB_AUTH_DEVICE_TTL_SECONDS,
  type ComputerGithubAuthStatus,
  type GithubAuthJob,
  type GithubAuthJobMode,
} from '../../../../shared/github-auth'
import { computerSupportsCapability } from '../../../../shared/host-info'

type Translate = (key: MessageKey, vars?: Record<string, string | number>) => string

export const DAEMON_COMMAND = 'npx cumora@latest agent computer'

/** The command that pairs a computer, or pairs it again, with `code`. */
export function pairCommand(code: string, flags = ''): string {
  const origin = getPairingServerOrigin()
  return `${DAEMON_COMMAND} --pair ${code}${origin ? ` --server ${origin}` : ''}${flags}`
}

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
  if (signal?.aborted) { resolve(); return }
  const onAbort = () => { clearTimeout(timer); resolve() }
  const timer = setTimeout(() => {
    signal?.removeEventListener('abort', onAbort)
    resolve()
  }, ms)
  signal?.addEventListener('abort', onAbort, { once: true })
})

/** A computer's compatibility mode as Settings shows it. It comes from the
 *  computer record alone, so a reload or a remount shows the same state. */
export function compatState(c: Computer): { on: boolean; active: boolean; applying: boolean } {
  const on = Boolean(c.unsandboxedEnabled)
  const active = Boolean(c.unsandboxedActive)
  return { on, active, applying: on !== active }
}

/** A computer's sandboxed internet-access override as Settings shows it. */
export function networkState(c: Computer): { on: boolean; active: boolean; applying: boolean } {
  const on = Boolean(c.networkEnabled)
  const active = Boolean(c.networkActive)
  return { on, active, applying: on !== active }
}

/** Whether this computer's daemon supports web-initiated GitHub sign-in. */
export function supportsGithubAuth(c: Computer): boolean {
  return computerSupportsCapability(c.hostInfo, 'github.auth')
}

/** Whether this computer's daemon supports toggling sandboxed internet access. */
export function supportsNetworkMode(c: Computer): boolean {
  return computerSupportsCapability(c.hostInfo, 'network.mode')
}

/** A computer's reported GitHub authentication status for Coding Machines. */
export function githubAuthState(c: Computer): ComputerGithubAuthStatus & { managed: boolean } {
  const gh = c.hostInfo?.githubAuth
  if (!gh) {
    return { state: 'not_connected', login: null, source: 'none', error: null, checkedAt: null, managed: false }
  }
  return { ...gh, managed: gh.source === 'device' || gh.source === 'pat' }
}

/** Poll an active GitHub auth job until it finishes or `signal` aborts.
 *  Cancels the server-side job on timeout so any sealed PAT is purged immediately. */
export async function pollGithubAuthJob(
  computerId: string,
  jobId: string,
  options: {
    mode?: GithubAuthJobMode
    onUpdate?: (job: GithubAuthJob) => void
    signal?: AbortSignal
    pollMs?: number
    timeoutMs?: number
    timeoutMessage?: string
  } = {},
): Promise<GithubAuthJob> {
  const pollMs = options.pollMs ?? 1200
  let mode: GithubAuthJobMode = options.mode ?? 'device'
  const deadline = Date.now() + (options.timeoutMs ?? GITHUB_AUTH_DEVICE_TTL_SECONDS * 1000)
  while (Date.now() < deadline) {
    if (options.signal?.aborted) {
      return { id: jobId, mode, status: 'cancelled' }
    }
    const job = await api.getComputerGithubAuthJob(computerId, jobId)
    mode = job.mode
    options.onUpdate?.(job)
    if (job.status === 'succeeded' || job.status === 'failed' || job.status === 'cancelled') {
      if (job.status === 'succeeded') await useComputers.getState().refresh()
      return job
    }
    await sleep(pollMs, options.signal)
  }
  if (options.signal?.aborted) {
    return { id: jobId, mode, status: 'cancelled' }
  }
  await api.cancelComputerGithubAuthJob(computerId, jobId).catch(() => {})
  return { id: jobId, mode, status: 'failed', error: options.timeoutMessage ?? 'GitHub sign-in timed out.' }
}

/** Disconnect the Cumora-managed GitHub account on a paired computer. */
export async function disconnectGithubAuth(c: Computer, t: Translate): Promise<string> {
  const { job } = await api.disconnectComputerGithubAuth(c.id)
  const final = await pollGithubAuthJob(c.id, job.id, {
    mode: 'logout',
    pollMs: 500,
    timeoutMs: 20_000,
    timeoutMessage: t('me.github.timedOut'),
  })
  await useComputers.getState().refresh()
  if (final.status === 'failed') throw new Error(final.error || t('me.github.disconnectFailed'))
  return t('me.github.disconnected', { name: c.name })
}

/** Ask for a fresh engine scan and wait until the daemon reports one. */
export async function rescanEngines(id: string, timeoutMessage: string): Promise<void> {
  const before = useComputers.getState().byId[id]?.enginesDetectedAt ?? null
  await api.requestComputerEngineDetect(id)
  const deadline = Date.now() + 50_000
  while (Date.now() < deadline) {
    await sleep(750)
    await useComputers.getState().refresh()
    const after = useComputers.getState().byId[id]?.enginesDetectedAt ?? null
    if (after && after !== before) return
  }
  throw new Error(timeoutMessage)
}

/** Run an engine update on a computer. Resolves 'done' once this update
 *  succeeded, or 'waiting' when the daemon said nothing within the update's
 *  lifetime; rejects with the daemon's error when it failed. */
export async function runEngineUpdate(computerId: string, engine: string, failedMessage: string): Promise<'done' | 'waiting'> {
  const { updateId } = await api.updateComputerEngine(computerId, engine)
  const deadline = Date.now() + ENGINE_UPDATE_TTL_SECONDS * 1000
  while (Date.now() < deadline) {
    const result = await api.getComputerEngineUpdate(computerId, updateId)
    if (result.status === 'failed') throw new Error(result.error || failedMessage)
    if (result.status === 'succeeded') {
      await useComputers.getState().refresh()
      return 'done'
    }
    await sleep(2000)
    await useComputers.getState().refresh()
  }
  return 'waiting'
}

/** A compatibility mode saved before a reload is still waiting on its
 *  daemon: read the computers every second, for 45 s at most. Returns the stop. */
export function pollPendingMode(): () => void {
  const interval = setInterval(() => { void useComputers.getState().refresh() }, 1000)
  const timeout = setTimeout(() => clearInterval(interval), 45_000)
  return () => {
    clearInterval(interval)
    clearTimeout(timeout)
  }
}

/** Save a computer's compatibility mode, then follow it until its daemon
 *  applies it. `onWait` hears that a supervised daemon is restarting; the
 *  result is what to tell the person in the end. */
export async function applyCompatibility(c: Computer, enabled: boolean, t: Translate, onWait: (message: string) => void): Promise<string> {
  const applied = async () => {
    // The daemon reports the mode before its post-restart engine scan; wait
    // for that scan so the engine list cannot claim success with stale rows.
    await rescanEngines(c.id, t('me.computers.refreshTimedOut'))
    return t(enabled ? 'me.compat.active' : 'me.compat.off')
  }
  const result = await api.setComputerUnsandboxedMode(c.id, enabled)
  await useComputers.getState().refresh()
  if (result.active === enabled) return applied()
  if (!result.online) return t('me.compat.offline')
  if (result.supervised === false) return t('me.compat.manual', { command: DAEMON_COMMAND })
  if (result.supervised !== true) return t('me.compat.unconfirmed')
  onWait(t('me.compat.restarting'))
  const deadline = Date.now() + 45_000
  while (Date.now() < deadline) {
    await sleep(1000)
    await useComputers.getState().refresh()
    if (useComputers.getState().byId[c.id]?.unsandboxedActive === enabled) return applied()
  }
  return t('me.compat.unconfirmed')
}

/** Save a computer's sandboxed internet-access override and wait briefly for its
 *  connected daemon to confirm the live mode via heartbeat. */
export async function applyNetworkAccess(c: Computer, enabled: boolean, t: Translate): Promise<string> {
  const result = await api.setComputerNetworkMode(c.id, enabled)
  await useComputers.getState().refresh()
  if (result.active === enabled) return t(enabled ? 'me.network.active' : 'me.network.off')
  if (!result.online) return t('me.network.offline')
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    await sleep(500)
    await useComputers.getState().refresh()
    if (useComputers.getState().byId[c.id]?.networkActive === enabled) {
      return t(enabled ? 'me.network.active' : 'me.network.off')
    }
  }
  return t('me.network.unconfirmed')
}

/** Save per-computer coding session inactivity and max-runtime timeout overrides. */
export async function applyCodingTimeouts(c: Computer, timeouts: CodingTimeouts, t: Translate): Promise<string> {
  await api.setComputerCodingTimeouts(c.id, timeouts)
  await useComputers.getState().refresh()
  return t('me.codingTimeouts.saved')
}
