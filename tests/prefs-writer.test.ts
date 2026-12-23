/**
 * PUT /me/preferences replaces every key it carries, so a careless write wipes
 * keys that another device, another feature or a newer client saved.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createPrefsWriter, type Prefs } from '../src/lib/prefsWriter'

/** An in-memory server whose answers wait until the test lets them go. */
function fakeServer(initial: Prefs) {
  let stored: Prefs = structuredClone(initial)
  const log: string[] = []
  const held: Array<() => void> = []
  const hold = () => new Promise<void>((r) => held.push(r))
  return {
    log,
    get stored() { return stored },
    set stored(p: Prefs) { stored = p },
    release() { for (const r of held.splice(0)) r() },
    io: {
      get: async () => { log.push('get'); await hold(); return structuredClone(stored) },
      put: async (p: Prefs) => { log.push(`put ${JSON.stringify(p)}`); await hold(); stored = structuredClone(p) },
    },
  }
}

/** Let every held request answer until the queue drains. */
async function drain(server: ReturnType<typeof fakeServer>, done: Promise<unknown>) {
  let settled = false
  void done.finally(() => { settled = true }).catch(() => {})
  while (!settled) {
    server.release()
    await new Promise((r) => setTimeout(r, 0))
  }
  return done
}

describe('preferences read-modify-write', () => {
  it('changes only its own key on a fresh copy and keeps the rest', async () => {
    const server = fakeServer({ 'notify.push': true, chatLayout: { w1: { v: 1 } }, futureKey: [1, 2] })
    const w = createPrefsWriter(server.io)
    await drain(server, w.read())
    // Another device saves after our read; the write must not undo it.
    server.stored = { ...server.stored, 'notify.push': false }
    const next = await drain(server, w.write('chatLayout', (cur) => ({ ...(cur as object), w2: { v: 1 } })))
    assert.deepEqual(next, { 'notify.push': false, chatLayout: { w1: { v: 1 }, w2: { v: 1 } }, futureKey: [1, 2] })
    assert.deepEqual(server.stored, next)
  })

  it('never writes before a read succeeded in this session', async () => {
    const server = fakeServer({ a: 1 })
    const w = createPrefsWriter(server.io)
    await assert.rejects(drain(server, w.write('a', () => 2)))
    assert.ok(!server.log.some((l) => l.startsWith('put')))

    const broken = createPrefsWriter({ get: async () => { throw new Error('offline') }, put: async () => { throw new Error('must not put') } })
    await assert.rejects(broken.read())
    await assert.rejects(broken.write('a', () => 2), /no successful read/)

    await drain(server, w.read())
    await drain(server, w.write('a', () => 2))
    assert.deepEqual(server.stored, { a: 2 })
  })

  it('refuses to write over a server copy that is not an object', async () => {
    let put = false
    const w = createPrefsWriter({ get: async () => ['not', 'an', 'object'], put: async () => { put = true } })
    await assert.rejects(w.read())
    await assert.rejects(w.write('a', () => 1))
    assert.equal(put, false)
  })

  it('runs one request at a time, each write on the result of the one before', async () => {
    const server = fakeServer({ n: 0 })
    const w = createPrefsWriter(server.io)
    await drain(server, w.read())
    server.log.length = 0
    const first = w.write('n', (cur) => (cur as number) + 1)
    const second = w.write('n', (cur) => (cur as number) + 1)
    const reread = w.read()
    await drain(server, Promise.all([first, second, reread]))
    assert.deepEqual(server.log, ['get', 'put {"n":1}', 'get', 'put {"n":2}', 'get'])
    assert.deepEqual(await reread, { n: 2 })
  })

  it('keeps going after a failed write', async () => {
    let fail = true
    const server = fakeServer({ n: 0 })
    const w = createPrefsWriter({
      get: server.io.get,
      put: async (p) => { if (fail) { fail = false; throw new Error('500') } return server.io.put(p) },
    })
    await drain(server, w.read())
    await assert.rejects(drain(server, w.write('n', () => 1)))
    await drain(server, w.write('n', () => 2))
    assert.deepEqual(server.stored, { n: 2 })
  })
})
