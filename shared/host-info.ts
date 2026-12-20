/**
 * What a paired computer's daemon says about the machine it runs on. It comes
 * with every heartbeat, and the daemon is its only source, so the server keeps
 * only the known keys, in bounded sizes, before it stores and shows them to the
 * workspace.
 */
import { sanitizeGithubAuthStatus, type ComputerGithubAuthStatus } from './github-auth.js'

/** Control-stream event kinds that a paired Computer daemon can handle.
 *  Every entry matches a `ComputerControlEvent['kind']` in
 *  `server/src/agents/computer/control-event.ts`. */
export const COMPUTER_CAPABILITIES = [
  'coding.work',
  'coding.control',
  'engine.detect',
  'engine.update',
  'security.mode',
  'network.mode',
  'github.auth',
] as const

export type ComputerCapability = (typeof COMPUTER_CAPABILITIES)[number]

const KNOWN_CAPABILITIES: ReadonlySet<string> = new Set(COMPUTER_CAPABILITIES)

/** Capabilities already present on pre-capabilities `fix/subagent-support`
 *  daemons that report `hostInfo.githubAuth` (npm 0.20.0 and older `main`
 *  builds never report `githubAuth`). */
const PRE_CAPABILITIES_GITHUB_RELEASE: ReadonlySet<ComputerCapability> = new Set([
  'coding.work',
  'network.mode',
  'github.auth',
])

export interface HostAddress {
  iface: string
  address: string
}

export interface HostInfo {
  hostname: string | null
  /** Node's platform id: darwin, linux, win32 and so on. */
  platform: string | null
  /** The release name, such as "macOS 15.2" or "Ubuntu 24.04.1 LTS". */
  osName: string | null
  kernel: string | null
  arch: string | null
  /** An x64 Node translated by Rosetta on Apple silicon. */
  rosetta: boolean
  cpuModel: string | null
  cpuCores: number | null
  memoryBytes: number | null
  /** The hypervisor's name, false when the machine is not a VM, null when the daemon could not tell. */
  vm: string | false | null
  /** The container runtime's name, null outside a container. */
  container: string | null
  nodeVersion: string | null
  timezone: string | null
  bootedAt: string | null
  user: string | null
  home: string | null
  /** The folder that holds one working folder per agent. */
  agentsDir: string | null
  addresses: HostAddress[]
  memoryFreeBytes: number | null
  loadAverage: [number, number, number] | null
  diskFreeBytes: number | null
  diskTotalBytes: number | null
  /** Non-secret GitHub auth health for BYOA coding machines on this host. */
  githubAuth?: ComputerGithubAuthStatus | null
  /** Control-stream capabilities explicitly advertised by the daemon. Absent on
   *  older daemons that predate capability reporting. */
  capabilities?: ComputerCapability[]
  /** The server left out the account, the home and the addresses for a viewer who is not an owner or admin. */
  restricted: boolean
}

const MAX_ADDRESSES = 8

function text(value: unknown, max = 200): string | null {
  if (typeof value !== 'string') return null
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max)
  return clean || null
}

function amount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function instant(value: unknown): string | null {
  const at = typeof value === 'string' ? Date.parse(value) : Number.NaN
  return Number.isNaN(at) ? null : new Date(at).toISOString()
}

function addresses(value: unknown): HostAddress[] {
  if (!Array.isArray(value)) return []
  return value.slice(0, MAX_ADDRESSES).flatMap((item) => {
    const iface = text((item as Partial<HostAddress> | null)?.iface, 40)
    const address = text((item as Partial<HostAddress> | null)?.address, 64)
    return iface && address ? [{ iface, address }] : []
  })
}

function sanitizeCapabilities(value: unknown): ComputerCapability[] | undefined {
  if (!Array.isArray(value)) return undefined
  const seen = new Set<ComputerCapability>()
  for (const item of value.slice(0, 32)) {
    if (typeof item === 'string' && KNOWN_CAPABILITIES.has(item)) {
      seen.add(item as ComputerCapability)
    }
  }
  return [...seen]
}

/** Whether a paired computer's daemon supports a control-stream capability.
 *
 *  An explicit `capabilities` array is authoritative (immune to transient probe
 *  failures and future capability removals). When `capabilities` is absent on
 *  daemons predating capability reporting, a non-null `githubAuth` proves the
 *  daemon is at least on the GitHub-login build (which shipped after
 *  `coding.work` and `network.mode` and does not exist on npm 0.20.0). */
export function computerSupportsCapability(
  hostInfo: HostInfo | null | undefined,
  capability: ComputerCapability,
): boolean {
  if (!hostInfo) return false
  if (Array.isArray(hostInfo.capabilities)) {
    return hostInfo.capabilities.includes(capability)
  }
  if (PRE_CAPABILITIES_GITHUB_RELEASE.has(capability)) {
    return hostInfo.githubAuth != null
  }
  return false
}

/** The host info in a daemon's request, or null when it sent none or sent something else. */
export function sanitizeHostInfo(raw: unknown): HostInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const load = Array.isArray(r.loadAverage) && r.loadAverage.length === 3 && r.loadAverage.every((n) => amount(n) !== null)
    ? (r.loadAverage as [number, number, number])
    : null
  const capabilities = sanitizeCapabilities(r.capabilities)
  return {
    hostname: text(r.hostname),
    platform: text(r.platform, 20),
    osName: text(r.osName),
    kernel: text(r.kernel),
    arch: text(r.arch, 20),
    rosetta: r.rosetta === true,
    cpuModel: text(r.cpuModel),
    cpuCores: amount(r.cpuCores),
    memoryBytes: amount(r.memoryBytes),
    vm: r.vm === false ? false : text(r.vm, 60),
    container: text(r.container, 60),
    nodeVersion: text(r.nodeVersion, 40),
    timezone: text(r.timezone, 60),
    bootedAt: instant(r.bootedAt),
    user: text(r.user, 100),
    home: text(r.home, 500),
    agentsDir: text(r.agentsDir, 500),
    addresses: addresses(r.addresses),
    memoryFreeBytes: amount(r.memoryFreeBytes),
    loadAverage: load,
    diskFreeBytes: amount(r.diskFreeBytes),
    diskTotalBytes: amount(r.diskTotalBytes),
    githubAuth: sanitizeGithubAuthStatus(r.githubAuth),
    ...(capabilities !== undefined ? { capabilities } : {}),
    restricted: false,
  }
}

/** What a viewer who is not an owner or admin sees: no account, home or
 *  addresses, and the agents' folder from `~`. */
export function restrictHostInfo(info: HostInfo): HostInfo {
  const { home, agentsDir } = info
  return {
    ...info,
    user: null,
    home: null,
    addresses: [],
    agentsDir: home && agentsDir?.startsWith(home) ? `~${agentsDir.slice(home.length)}` : null,
    restricted: true,
  }
}
