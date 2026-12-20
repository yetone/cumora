/**
 * What a paired computer's daemon says about the machine it runs on. It comes
 * with every heartbeat, and the daemon is its only source, so the server keeps
 * only the known keys, in bounded sizes, before it stores and shows them to the
 * workspace.
 */
import { sanitizeGithubAuthStatus, type ComputerGithubAuthStatus } from './github-auth.js'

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

/** The host info in a daemon's request, or null when it sent none or sent something else. */
export function sanitizeHostInfo(raw: unknown): HostInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const load = Array.isArray(r.loadAverage) && r.loadAverage.length === 3 && r.loadAverage.every((n) => amount(n) !== null)
    ? (r.loadAverage as [number, number, number])
    : null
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
