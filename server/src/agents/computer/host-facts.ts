/**
 * The daemon's report on the machine it runs on (shared/host-info.ts). The
 * facts that stay put are read once at start; the addresses and the usage are
 * read again for every heartbeat. A fact the machine does not expose is null:
 * a missing file or command is a normal answer here, not a failure.
 *
 * Standalone: Node builtins only, because the daemon bundle runs on Node 18.0
 * and up (agent-cli/build.mjs). `fs/promises` is imported whole because a
 * named import of `statfs`, which Node added in 18.15, fails the whole module
 * on older 18s.
 */
import { execFile } from 'node:child_process'
import * as fsp from 'node:fs/promises'
import { cpus, freemem, homedir, hostname, loadavg, networkInterfaces, release, totalmem, type, uptime, userInfo, version } from 'node:os'
import { promisify } from 'node:util'
import { COMPUTER_CAPABILITIES, type HostAddress, type HostInfo } from '../../../../shared/host-info.js'
import { probeGithubAuthStatus } from './github-auth.js'

const execFileP = promisify(execFile)

type HostUsage = 'addresses' | 'memoryFreeBytes' | 'loadAverage' | 'diskFreeBytes' | 'diskTotalBytes' | 'restricted'
export type HostFacts = Omit<HostInfo, HostUsage>

async function run(command: string, args: string[]): Promise<string | null> {
  try {
    return (await execFileP(command, args, { timeout: 3_000, windowsHide: true })).stdout.trim() || null
  } catch {
    return null
  }
}

async function read(path: string): Promise<string | null> {
  try {
    return (await fsp.readFile(path, 'utf8')).trim() || null
  } catch {
    return null
  }
}

const exists = (path: string): Promise<boolean> => fsp.access(path).then(() => true, () => false)

const VM_VENDORS: Array<[RegExp, string]> = [
  [/qemu/i, 'QEMU'],
  [/kvm/i, 'KVM'],
  [/vmware/i, 'VMware'],
  [/virtualbox|innotek/i, 'VirtualBox'],
  [/parallels/i, 'Parallels'],
  [/\bxen\b/i, 'Xen'],
  [/amazon ec2/i, 'Amazon EC2'],
  [/google compute engine/i, 'Google Compute Engine'],
  [/droplet|digitalocean/i, 'DigitalOcean'],
  [/hetzner/i, 'Hetzner'],
  [/bochs/i, 'Bochs'],
  [/apple virtual/i, 'Apple Virtualization'],
  [/virtual machine/i, 'Hyper-V'],
]

/** The hypervisor a firmware vendor or product string names, if any. */
export function vmFromVendor(vendor: string): string | null {
  return VM_VENDORS.find(([pattern]) => pattern.test(vendor))?.[1] ?? null
}

/** A flag line of /proc/cpuinfo names `hypervisor` inside any x86 guest. */
export function cpuinfoSaysGuest(cpuinfo: string): boolean {
  return /^flags\s*:.*\bhypervisor\b/m.test(cpuinfo)
}

/** The PRETTY_NAME of an /etc/os-release file. */
export function osReleaseName(osRelease: string): string | null {
  const line = osRelease.match(/^PRETTY_NAME=(.*)$/m)?.[1]
  return line ? line.replace(/^["']|["']$/g, '') || null : null
}

async function osName(): Promise<string | null> {
  if (process.platform === 'darwin') {
    const v = await run('sw_vers', ['-productVersion'])
    return v ? `macOS ${v}` : null
  }
  if (process.platform === 'linux') {
    const file = await read('/etc/os-release')
    return file ? osReleaseName(file) : null
  }
  if (process.platform === 'win32') return version() || null
  return `${type()} ${release()}`
}

async function vm(): Promise<string | false | null> {
  if (process.platform === 'darwin') {
    const present = await run('sysctl', ['-n', 'kern.hv_vmm_present'])
    return present === '1' ? 'VM' : present === '0' ? false : null
  }
  if (process.platform === 'win32') {
    const bios = await run('reg', ['query', 'HKLM\\HARDWARE\\DESCRIPTION\\System\\BIOS'])
    return bios ? (vmFromVendor(bios) ?? false) : null
  }
  if (process.platform !== 'linux') return null
  if (/microsoft/i.test(release())) return 'WSL'
  const dmi = [await read('/sys/class/dmi/id/sys_vendor'), await read('/sys/class/dmi/id/product_name')].filter(Boolean).join(' ')
  const named = vmFromVendor(dmi)
  if (named) return named
  const cpuinfo = await read('/proc/cpuinfo')
  if (cpuinfo && cpuinfoSaysGuest(cpuinfo)) return 'VM'
  // Only x86 guests carry the flag; an ARM guest without DMI looks like bare metal.
  return process.arch === 'x64' || process.arch === 'ia32' ? false : null
}

async function container(): Promise<string | null> {
  if (process.platform !== 'linux') return null
  if (process.env.KUBERNETES_SERVICE_HOST) return 'Kubernetes'
  if (await exists('/.dockerenv')) return 'Docker'
  if (await exists('/run/.containerenv')) return 'Podman'
  return read('/run/systemd/container')
}

/** Inside a container, `totalmem()` is the host's memory; the cgroup's limit is the container's. */
async function memoryBytes(): Promise<number> {
  const total = totalmem()
  if (process.platform !== 'linux') return total
  const limit = Number(await read('/sys/fs/cgroup/memory.max'))
  return Number.isFinite(limit) && limit > 0 && limit < total ? limit : total
}

function account(): string | null {
  try {
    return userInfo().username
  } catch {
    // A uid with no passwd entry, common in containers.
    return null
  }
}

/** The facts that stay put, or null when reading them failed: pairing and the
 *  daemon's start must go on without them. */
export async function detectHostFacts(agentsDir: string): Promise<HostFacts | null> {
  try {
    return await readFacts(agentsDir)
  } catch (err) {
    console.warn('[computer] could not read this machine for its host report:', err instanceof Error ? err.message : err)
    return null
  }
}

async function readFacts(agentsDir: string): Promise<HostFacts> {
  const [name, virtual, runtime, memory, rosetta] = await Promise.all([
    osName(),
    vm(),
    container(),
    memoryBytes(),
    process.platform === 'darwin' ? run('sysctl', ['-n', 'sysctl.proc_translated']) : null,
  ])
  const cpu = cpus()
  return {
    hostname: hostname() || null,
    platform: process.platform,
    osName: name,
    kernel: release() || null,
    arch: process.arch,
    rosetta: rosetta === '1',
    cpuModel: cpu[0]?.model.trim() || null,
    cpuCores: cpu.length || null,
    memoryBytes: memory,
    vm: virtual,
    container: runtime,
    nodeVersion: process.version,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || null,
    bootedAt: new Date(Date.now() - uptime() * 1000).toISOString(),
    user: account(),
    home: homedir(),
    agentsDir,
    capabilities: [...COMPUTER_CAPABILITIES],
  }
}

// Bridges and veth pairs of local container runtimes say nothing about where the machine is.
const RUNTIME_IFACE = /^(docker|br-|veth|virbr|cni|flannel|cali|lxcbr|lxdbr|vmnet|vboxnet)/

function hostAddresses(): HostAddress[] {
  let ifaces: ReturnType<typeof networkInterfaces>
  try {
    ifaces = networkInterfaces()
  } catch {
    return []
  }
  const out: HostAddress[] = []
  for (const [iface, list] of Object.entries(ifaces)) {
    if (RUNTIME_IFACE.test(iface)) continue
    for (const a of list ?? []) {
      if (a.internal || /^fe80:/i.test(a.address) || a.address.startsWith('169.254.')) continue
      out.push({ iface, address: a.address })
    }
  }
  return out
}

/** The facts plus what changes between heartbeats, or undefined when there is
 *  nothing to report: the pair or heartbeat it rides on must go out either
 *  way. libuv cannot list network interfaces on some platforms (Termux). */
export async function hostInfoNow(facts: HostFacts | null): Promise<HostInfo | undefined> {
  if (!facts) return undefined
  try {
    return await readNow(facts)
  } catch (err) {
    console.warn('[computer] host report skipped:', err instanceof Error ? err.message : err)
    return undefined
  }
}

async function readNow(facts: HostFacts): Promise<HostInfo> {
  const disk = typeof fsp.statfs === 'function' && facts.home
    ? await fsp.statfs(facts.home).catch(() => null)
    : null
  const githubAuth = await probeGithubAuthStatus().catch(() => null)
  return {
    ...facts,
    addresses: hostAddresses(),
    memoryFreeBytes: freemem(),
    // Windows has no load average; Node reports zeros there.
    loadAverage: process.platform === 'win32' ? null : (loadavg() as [number, number, number]),
    diskFreeBytes: disk ? disk.bavail * disk.bsize : null,
    diskTotalBytes: disk ? disk.blocks * disk.bsize : null,
    githubAuth,
    restricted: false,
  }
}
