/**
 * Settings waits on a computer's daemon for two slow operations. A wait that
 * ends on the wrong signal reports success for an engine update that is still
 * running, and a compatibility mode saved before a reload has to keep showing
 * as pending and keep being followed after the page comes back.
 */
import assert from 'node:assert/strict'
import { after, before, mock, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer, type ViteDevServer } from 'vite'

let server: ViteDevServer
let ops: typeof import('../src/app/sections/me/computerOps')
let api: typeof import('../src/api/client')['api']
let computers: typeof import('../src/stores/computers')['useComputers']
const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')

before(async () => {
  const storage = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  } })
  server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL('..', import.meta.url)),
    resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
    server: { middlewareMode: true, watch: null },
    appType: 'custom',
  })
  ops = await server.ssrLoadModule('/src/app/sections/me/computerOps.ts') as typeof ops
  api = (await server.ssrLoadModule('/src/api/client.ts')).api
  computers = (await server.ssrLoadModule('/src/stores/computers.ts')).useComputers
})

after(async () => {
  mock.restoreAll()
  await server?.close()
  if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor)
  else Reflect.deleteProperty(globalThis, 'localStorage')
})

const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
const t = (key: string) => key
const computer = { id: 'computer' } as never

/** Replace the computers store's `refresh` for one test. */
function fakeRefresh(fake: () => Promise<void>): () => void {
  const real = computers.getState().refresh
  computers.setState({ refresh: fake })
  return () => computers.setState({ refresh: real })
}

for (const [who, result, expected] of [
  ['an offline computer', { active: false, online: false }, 'me.compat.offline'],
  ['a daemon run by hand', { active: false, online: true, supervised: false }, 'me.compat.manual'],
  ['a daemon that does not say how it runs', { active: false, online: true }, 'me.compat.unconfirmed'],
] as const) {
  test(`compatibility mode saved for ${who} says why it is not on yet`, async () => {
    const saved = mock.method(api, 'setComputerUnsandboxedMode', async () => result)
    const restore = fakeRefresh(async () => {})
    const waits: string[] = []
    try {
      assert.equal(await ops.applyCompatibility(computer, true, t, (m) => waits.push(m)), expected)
      assert.deepEqual(waits, [])
    } finally {
      saved.mock.restore()
      restore()
    }
  })
}

test('compatibility mode on a supervised daemon counts as on only after the scan that follows its restart', async () => {
  mock.timers.enable({ apis: ['setTimeout'] })
  let active = false
  let scan = 0
  const saved = mock.method(api, 'setComputerUnsandboxedMode', async () => ({ active: false, online: true, supervised: true }))
  const detect = mock.method(api, 'requestComputerEngineDetect', async () => {})
  const restore = fakeRefresh(async () => {
    computers.setState({ byId: { computer: { unsandboxedActive: active, enginesDetectedAt: `scan-${scan}` } as never } })
  })
  const waits: string[] = []
  try {
    const running = ops.applyCompatibility(computer, true, t, (m) => waits.push(m))
    let settled = false
    void running.then(() => { settled = true })
    await flush()
    assert.deepEqual(waits, ['me.compat.restarting'])
    mock.timers.tick(1000)
    await flush()
    assert.equal(settled, false)
    // The daemon reports the mode before it rescans its engines.
    active = true
    mock.timers.tick(1000)
    await flush()
    mock.timers.tick(750)
    await flush()
    assert.equal(settled, false)
    scan++
    mock.timers.tick(750)
    await flush()
    assert.equal(await running, 'me.compat.active')
  } finally {
    saved.mock.restore()
    detect.mock.restore()
    restore()
    mock.timers.reset()
  }
})

test('a pending compatibility mode is followed every second for 45 s, then left alone', () => {
  mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  let reads = 0
  const restore = fakeRefresh(async () => { reads++ })
  try {
    const stop = ops.pollPendingMode()
    mock.timers.tick(3000)
    assert.equal(reads, 3)
    mock.timers.tick(45_000)
    const atLimit = reads
    mock.timers.tick(5000)
    assert.equal(reads, atLimit)
    stop()
  } finally {
    restore()
    mock.timers.reset()
  }
})

for (const outcome of ['succeeded', 'failed'] as const) {
  test(`an engine update ignores unrelated scans and waits for its own ${outcome} result`, async () => {
    mock.timers.enable({ apis: ['setTimeout'] })
    let status: 'running' | typeof outcome = 'running'
    let reads = 0
    const started = mock.method(api, 'updateComputerEngine', async () => ({ updateId: 'operation-1' }))
    const polled = mock.method(api, 'getComputerEngineUpdate', async (id: string, updateId: string) => {
      assert.equal(id, 'computer')
      assert.equal(updateId, 'operation-1')
      reads++
      return { status, error: outcome === 'failed' ? 'fixture upgrade failed' : undefined }
    })
    // Another scan lands while the update runs; it must not end the wait.
    const restore = fakeRefresh(async () => {
      computers.setState({ byId: { computer: { enginesDetectedAt: `scan-${reads}` } as never } })
    })
    try {
      const running = ops.runEngineUpdate('computer', 'codex', 'update failed')
      let settled = false
      void running.then(() => { settled = true }, () => { settled = true })
      await flush()
      mock.timers.tick(2000)
      await flush()
      assert.equal(settled, false)
      status = outcome
      mock.timers.tick(2000)
      await flush()
      if (outcome === 'failed') await assert.rejects(running, /fixture upgrade failed/)
      else assert.equal(await running, 'done')
      assert.ok(reads >= 2)
    } finally {
      started.mock.restore()
      polled.mock.restore()
      restore()
      mock.timers.reset()
    }
  })
}

test('capability helpers distinguish outdated daemons from updated daemons', () => {
  const outdated = { id: 'old', hostInfo: { hostname: 'sa5-1', githubAuth: null } } as never
  assert.equal(ops.supportsGithubAuth(outdated), false)
  assert.equal(ops.supportsNetworkMode(outdated), false)

  const updated = {
    id: 'new',
    hostInfo: { hostname: 'sa5-1', capabilities: ['coding.work', 'network.mode', 'github.auth'], githubAuth: null },
  } as never
  assert.equal(ops.supportsGithubAuth(updated), true)
  assert.equal(ops.supportsNetworkMode(updated), true)
})

test('pollGithubAuthJob cancels the server job on timeout so a sealed PAT is not left behind', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const cancelled: Array<[string, string]> = []
  const polled = mock.method(api, 'getComputerGithubAuthJob', async () => ({
    id: 'job-pat-1',
    mode: 'pat' as const,
    status: 'queued' as const,
  }))
  const cancel = mock.method(api, 'cancelComputerGithubAuthJob', async (computerId: string, jobId: string) => {
    cancelled.push([computerId, jobId])
    return { ok: true }
  })
  try {
    const running = ops.pollGithubAuthJob('computer-1', 'job-pat-1', {
      mode: 'pat',
      pollMs: 500,
      timeoutMs: 1500,
      timeoutMessage: 'localized timeout',
    })
    for (let i = 0; i < 4; i++) {
      await flush()
      mock.timers.tick(500)
    }
    const result = await running
    assert.deepEqual(result, {
      id: 'job-pat-1',
      mode: 'pat',
      status: 'failed',
      error: 'localized timeout',
    })
    assert.deepEqual(cancelled, [['computer-1', 'job-pat-1']])
  } finally {
    polled.mock.restore()
    cancel.mock.restore()
    mock.timers.reset()
  }
})

test('pollGithubAuthJob stops immediately on server-side queued fast-fail without cancelling again', async () => {
  const cancelled: string[] = []
  const polled = mock.method(api, 'getComputerGithubAuthJob', async () => ({
    id: 'job-fast-fail',
    mode: 'pat' as const,
    status: 'failed' as const,
    error: 'The daemon did not pick up this request in time.',
  }))
  const cancel = mock.method(api, 'cancelComputerGithubAuthJob', async (_c: string, jobId: string) => {
    cancelled.push(jobId)
    return { ok: true }
  })
  try {
    const result = await ops.pollGithubAuthJob('computer-1', 'job-fast-fail', {
      mode: 'pat',
      pollMs: 500,
      timeoutMs: 30_000,
    })
    assert.equal(result.status, 'failed')
    assert.match(result.error ?? '', /did not pick up/)
    assert.deepEqual(cancelled, [])
  } finally {
    polled.mock.restore()
    cancel.mock.restore()
  }
})

test('pollGithubAuthJob returns cancelled without timeout-cancel when aborted by signal', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  const controller = new AbortController()
  const cancelled: string[] = []
  const polled = mock.method(api, 'getComputerGithubAuthJob', async () => ({
    id: 'job-abort',
    mode: 'pat' as const,
    status: 'queued' as const,
  }))
  const cancel = mock.method(api, 'cancelComputerGithubAuthJob', async (_c: string, jobId: string) => {
    cancelled.push(jobId)
    return { ok: true }
  })
  try {
    const running = ops.pollGithubAuthJob('computer-1', 'job-abort', {
      mode: 'pat',
      signal: controller.signal,
      pollMs: 500,
      timeoutMs: 30_000,
    })
    await flush()
    controller.abort()
    const result = await running
    assert.deepEqual(result, { id: 'job-abort', mode: 'pat', status: 'cancelled' })
    assert.deepEqual(cancelled, [])
  } finally {
    polled.mock.restore()
    cancel.mock.restore()
    mock.timers.reset()
  }
})

test('coding timeouts save immediately and refresh the computers store', async () => {
  let sent: unknown = null
  let refreshed = 0
  const saved = mock.method(api, 'setComputerCodingTimeouts', async (id: string, body: unknown) => {
    assert.equal(id, 'computer')
    sent = body
    return { ok: true, idleTimeoutSec: 600, maxRuntimeSec: 3600 }
  })
  const restore = fakeRefresh(async () => { refreshed++ })
  try {
    const notice = await ops.applyCodingTimeouts(computer, { idleTimeoutSec: 600, maxRuntimeSec: 3600 }, t)
    assert.equal(notice, 'me.codingTimeouts.saved')
    assert.deepEqual(sent, { idleTimeoutSec: 600, maxRuntimeSec: 3600 })
    assert.equal(refreshed, 1)
  } finally {
    saved.mock.restore()
    restore()
  }
})

test('coding max runtime defaults to off and exposes 30m, 1h, 3h, 6h, 12h, 24h presets', async () => {
  const computersUi = await server.ssrLoadModule('/src/app/sections/me/computers.tsx') as {
    CODING_MAX_RUNTIME_PRESETS: ReadonlyArray<{ key: string; sec: number | null; label: string }>
  }
  const i18n = await server.ssrLoadModule('/src/lib/i18n.ts') as typeof import('../src/lib/i18n')
  assert.deepEqual(
    computersUi.CODING_MAX_RUNTIME_PRESETS.map((p) => [p.key, p.sec]),
    [
      ['off', null],
      ['1800', 1800],
      ['3600', 3600],
      ['10800', 10800],
      ['21600', 21600],
      ['43200', 43200],
      ['86400', 86400],
    ],
  )
  assert.deepEqual(
    computersUi.CODING_MAX_RUNTIME_PRESETS.map((p) => i18n.translate('ko', p.label as Parameters<typeof i18n.translate>[1])),
    ['끔 (기본값)', '30분', '1시간', '3시간', '6시간', '12시간', '24시간'],
  )
  assert.deepEqual(
    computersUi.CODING_MAX_RUNTIME_PRESETS.map((p) => i18n.translate('en', p.label as Parameters<typeof i18n.translate>[1])),
    ['Off (Default)', '30 min', '1 hour', '3 hours', '6 hours', '12 hours', '24 hours'],
  )
  assert.deepEqual(
    computersUi.CODING_MAX_RUNTIME_PRESETS.map((p) => i18n.translate('zh-CN', p.label as Parameters<typeof i18n.translate>[1])),
    ['关闭（默认）', '30 分钟', '1 小时', '3 小时', '6 小时', '12 小时', '24 小时'],
  )
})
