import assert from 'node:assert/strict'
import { test } from 'node:test'
import { COMPUTER_CAPABILITIES, computerSupportsCapability, restrictHostInfo, sanitizeHostInfo } from '../../../shared/host-info.js'
import { cpuinfoSaysGuest, osReleaseName, vmFromVendor } from '../agents/computer/host-facts.js'

test('a daemon report keeps known keys only, in bounded sizes, without control characters', () => {
  const info = sanitizeHostInfo({
    hostname: 'box\u0007\n-01',
    osName: 'x'.repeat(500),
    cpuCores: -2,
    memoryBytes: Number.POSITIVE_INFINITY,
    vm: false,
    bootedAt: 'not a date',
    addresses: [...Array(20)].map((_, i) => ({ iface: 'en0', address: `10.0.0.${i}` })).concat([{ iface: 'x' } as never]),
    loadAverage: [1, 2],
    injected: 'dropped',
  })
  assert.ok(info)
  assert.equal(info.hostname, 'box-01')
  assert.equal(info.osName?.length, 200)
  assert.equal(info.cpuCores, null)
  assert.equal(info.memoryBytes, null)
  assert.equal(info.vm, false)
  assert.equal(info.bootedAt, null)
  assert.equal(info.addresses.length, 8)
  assert.equal(info.loadAverage, null)
  assert.equal(info.restricted, false)
  assert.equal('injected' in info, false)
})

test('a report that is not an object is no report', () => {
  for (const raw of [undefined, null, 'host', 3, ['a']]) assert.equal(sanitizeHostInfo(raw), null)
})

test('a restricted viewer gets no account, home or addresses, and the agents folder from ~', () => {
  const info = sanitizeHostInfo({
    user: 'ann', home: '/home/ann', agentsDir: '/home/ann/.cumora/agents',
    addresses: [{ iface: 'eth0', address: '10.0.0.4' }], hostname: 'vps-1',
  })
  assert.ok(info)
  const shown = restrictHostInfo(info)
  assert.equal(shown.user, null)
  assert.equal(shown.home, null)
  assert.deepEqual(shown.addresses, [])
  assert.equal(shown.agentsDir, '~/.cumora/agents')
  assert.equal(shown.hostname, 'vps-1')
  assert.equal(shown.restricted, true)
  // A folder outside the home would name the account, so it is left out.
  assert.equal(restrictHostInfo({ ...info, agentsDir: '/srv/ann/agents' }).agentsDir, null)
})

test('firmware strings name their hypervisor, and a real machine names none', () => {
  assert.equal(vmFromVendor('QEMU Standard PC (Q35 + ICH9, 2009)'), 'QEMU')
  assert.equal(vmFromVendor('Microsoft Corporation Virtual Machine'), 'Hyper-V')
  assert.equal(vmFromVendor('Hetzner vServer'), 'Hetzner')
  assert.equal(vmFromVendor('Microsoft Corporation Surface Laptop 5'), null)
  assert.equal(vmFromVendor('Dell Inc. XPS 13 9310'), null)
  assert.equal(vmFromVendor('ASUSTeK COMPUTER INC. Xenia'), null)
})

test('the cpuinfo hypervisor flag and the os-release name are read from their files', () => {
  assert.equal(cpuinfoSaysGuest('processor\t: 0\nflags\t\t: fpu vme hypervisor lahf_lm\n'), true)
  assert.equal(cpuinfoSaysGuest('flags\t\t: fpu vme lahf_lm\nbugs\t\t: hypervisor\n'), false)
  assert.equal(osReleaseName('NAME="Ubuntu"\nPRETTY_NAME="Ubuntu 24.04.1 LTS"\n'), 'Ubuntu 24.04.1 LTS')
  assert.equal(osReleaseName("PRETTY_NAME='Alpine Linux v3.20'"), 'Alpine Linux v3.20')
  assert.equal(osReleaseName('NAME=Arch\n'), null)
})

test('sanitizeHostInfo filters capabilities and preserves them through restrictHostInfo', () => {
  const withCaps = sanitizeHostInfo({
    hostname: 'box-new',
    capabilities: ['github.auth', 'network.mode', 'github.auth', 'unknown.cap', 42, 'coding.work'],
  })
  assert.ok(withCaps)
  assert.deepEqual(withCaps.capabilities, ['github.auth', 'network.mode', 'coding.work'])
  assert.deepEqual(restrictHostInfo(withCaps).capabilities, ['github.auth', 'network.mode', 'coding.work'])

  const withoutCaps = sanitizeHostInfo({ hostname: 'box-0.20.0' })
  assert.ok(withoutCaps)
  assert.equal('capabilities' in withoutCaps, false)
})

test('computerSupportsCapability distinguishes outdated, pre-capability, and explicit-capability daemons', () => {
  assert.equal(computerSupportsCapability(null, 'github.auth'), false)
  assert.equal(computerSupportsCapability(undefined, 'network.mode'), false)

  // Old npm 0.20.0 daemon: reports hostInfo without capabilities or githubAuth.
  const oldDaemon = sanitizeHostInfo({ hostname: 'sa5-1', platform: 'linux' })
  assert.equal(computerSupportsCapability(oldDaemon, 'github.auth'), false)
  assert.equal(computerSupportsCapability(oldDaemon, 'network.mode'), false)
  assert.equal(computerSupportsCapability(oldDaemon, 'coding.work'), false)

  // Pre-capabilities fix/subagent-support daemon: no capabilities array yet, but reports githubAuth.
  const preCapGithubDaemon = sanitizeHostInfo({
    hostname: 'subagent-prev',
    githubAuth: { state: 'not_connected', login: null, source: 'none', error: null, checkedAt: '2026-12-20T00:00:00.000Z' },
  })
  assert.equal(computerSupportsCapability(preCapGithubDaemon, 'github.auth'), true)
  assert.equal(computerSupportsCapability(preCapGithubDaemon, 'network.mode'), true)
  assert.equal(computerSupportsCapability(preCapGithubDaemon, 'coding.work'), true)

  // Explicit capabilities are authoritative even if githubAuth probe returned null.
  const newDaemonProbeFailed = sanitizeHostInfo({
    hostname: 'new-box',
    capabilities: [...COMPUTER_CAPABILITIES],
    githubAuth: null,
  })
  assert.equal(computerSupportsCapability(newDaemonProbeFailed, 'github.auth'), true)
  assert.equal(computerSupportsCapability(newDaemonProbeFailed, 'network.mode'), true)
  assert.equal(computerSupportsCapability(newDaemonProbeFailed, 'coding.work'), true)

  // Explicit capabilities omitting a signal override any githubAuth presence.
  const restrictedCapDaemon = sanitizeHostInfo({
    hostname: 'limited-box',
    capabilities: ['engine.detect', 'engine.update', 'security.mode'],
    githubAuth: { state: 'connected', login: 'octocat', source: 'pat', error: null, checkedAt: '2026-12-20T00:00:00.000Z' },
  })
  assert.equal(computerSupportsCapability(restrictedCapDaemon, 'github.auth'), false)
  assert.equal(computerSupportsCapability(restrictedCapDaemon, 'network.mode'), false)
  assert.equal(computerSupportsCapability(restrictedCapDaemon, 'coding.work'), false)
  assert.equal(computerSupportsCapability(restrictedCapDaemon, 'engine.detect'), true)
})
