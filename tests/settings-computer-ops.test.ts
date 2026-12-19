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
let ops: typeof import('../src/next/sections/me/computerOps')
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
  ops = await server.ssrLoadModule('/src/next/sections/me/computerOps.ts') as typeof ops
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
