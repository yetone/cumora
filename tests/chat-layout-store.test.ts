/**
 * The chat list's layout store writes into the per-user preferences blob,
 * which the server replaces whole on every PUT. These run the real store,
 * preferences writer and storage module against a stubbed api.
 */
import assert from 'node:assert/strict'
import { after, before, mock, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer, type ViteDevServer } from 'vite'

let server: ViteDevServer
let api: typeof import('../src/api/client')['api']
let auth: typeof import('../src/stores/auth')['useAuth']
let conversations: typeof import('../src/stores/conversations')['useConversations']
let layout: typeof import('../src/next/chat/roomLayout')['useRoomLayout']
const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')

/** What the server holds, and whether its GET answers. */
let stored: Record<string, unknown> = {}
let online = true
const puts: Array<Record<string, unknown>> = []

const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0)) }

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
  const client = await server.ssrLoadModule('/src/api/client.ts')
  api = client.api
  mock.method(client.ws, 'reconnect', () => {})
  mock.method(api, 'getPreferences', async () => {
    if (!online) throw new Error('offline')
    return structuredClone(stored)
  })
  mock.method(api, 'putPreferences', async (p: Record<string, unknown>) => {
    puts.push(p)
    stored = structuredClone(p)
    return { ok: true }
  })
  auth = (await server.ssrLoadModule('/src/stores/auth.ts')).useAuth
  conversations = (await server.ssrLoadModule('/src/stores/conversations.ts')).useConversations
  layout = (await server.ssrLoadModule('/src/next/chat/roomLayout.ts')).useRoomLayout
  auth.setState({ activeCompanyId: 'w1' })
})

after(async () => {
  mock.restoreAll()
  await server?.close()
  if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor)
  else Reflect.deleteProperty(globalThis, 'localStorage')
})

const work = { id: 'k1', name: 'Work', position: 1, hidden: false }

test('stays read-only until a load succeeds', async () => {
  online = false
  stored = { chatLayout: { w1: { v: 1, categories: [work] } } }
  conversations.setState({ loaded: true, list: [{ id: 'r1' }] as never })
  await layout.getState().load()
  assert.equal(layout.getState().status, 'error')
  layout.getState().moveRoom('r1', 'k1')
  assert.equal(layout.getState().createCategory('Home'), null)
  await settle()
  assert.equal(puts.length, 0)
  online = true
  await layout.getState().load()
  assert.equal(layout.getState().status, 'ready')
  assert.deepEqual(layout.getState().categories, [work])
})

test('files a room the list has not loaded yet, prunes gone rooms and keeps every other key', async () => {
  stored = {
    'notify.push': true,
    futureKey: [1, 2],
    chatLayout: {
      w1: { v: 1, categories: [work], roomCategory: { gone: 'k1', r1: 'k1' } },
      w2: { v: 1, categories: [{ id: 'k9', name: 'Elsewhere', position: 1 }] },
    },
  }
  puts.length = 0
  conversations.setState({ loaded: true, list: [{ id: 'r1' }] as never })
  await layout.getState().load()
  // A group made from the Work header is filed before the room list reloads with it.
  layout.getState().moveRoom('fresh', 'k1')
  await settle()
  assert.equal(puts.length, 1)
  const chatLayout = puts[0].chatLayout as Record<string, { roomCategory: Record<string, string> }>
  assert.deepEqual(chatLayout.w1.roomCategory, { r1: 'k1', fresh: 'k1' })
  assert.ok(chatLayout.w2, 'another workspace keeps its layout')
  assert.equal(puts[0]['notify.push'], true)
  assert.deepEqual(puts[0].futureKey, [1, 2])
  assert.deepEqual(layout.getState().roomCategory, { r1: 'k1', fresh: 'k1' })
})

test('a workspace switch drops the layout before the next one loads', async () => {
  auth.getState().setActiveCompany('w2')
  assert.equal(layout.getState().status, 'idle')
  assert.deepEqual(layout.getState().categories, [])
  await layout.getState().load()
  assert.deepEqual(layout.getState().categories.map((k) => k.name), ['Elsewhere'])
})
