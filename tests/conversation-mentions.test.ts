/**
 * The chat list's red mention count: the server sends it with the list, and a
 * `message.new` event raises it in place. The patch must land where the next
 * refetch would, so it applies the server's rule (`shared/mentions.ts`): not
 * the viewer's own message, not a system row, an exact `@<id>` token. The
 * same red count adds the room's open question cards, which `ask.updated`
 * sets by the viewer's role and reading the room leaves.
 */
import assert from 'node:assert/strict'
import { after, before, beforeEach, mock, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer, type ViteDevServer } from 'vite'
import type { ApiConversation, ApiMessage } from '../src/api/client'

let server: ViteDevServer
let api: typeof import('../src/api/client')['api']
let conversations: typeof import('../src/stores/conversations')['useConversations']
let auth: typeof import('../src/stores/auth')['useAuth']

const ME = 'u-me'
let seq = 0

function message(over: Partial<ApiMessage>): ApiMessage {
  seq += 1
  return {
    id: `m-${seq}`, conversationId: 'g-1', authorId: 'u-ada', kind: 'text', body: 'hello',
    at: `2026-03-01T10:00:${String(seq).padStart(2, '0')}.000Z`, sequence: seq, ...over,
  } as ApiMessage
}

const apiRow = (over: Partial<ApiConversation>): ApiConversation => ({
  id: 'g-1', kind: 'group', title: 'Room', subtitle: null, topic: null, members: [ME, 'u-ada'],
  pinned: false, muted: false, mutedUntil: null, tag: null, pulledBy: null,
  projectId: null, projectName: null, projectColor: null,
  createdAt: '2026-03-01T09:00:00.000Z', updatedAt: '2026-03-01T09:00:00.000Z',
  unreadCount: 0, unreadMentions: 0, openAsks: 0, lastMessage: null, ...over,
})

let listed: ApiConversation[] = []
let socket: ((e: unknown) => void) | null = null
const room = () => conversations.getState().list.find((c) => c.id === 'g-1')
const arrive = (over: Partial<ApiMessage>, read = false) =>
  conversations.getState().applyIncomingMessage('g-1', message(over), { read })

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
  const client = await server.ssrLoadModule('/src/api/client.ts')
  api = client.api
  mock.method(client.ws, 'reconnect', () => {})
  mock.method(client.ws, 'connect', async () => {})
  mock.method(client.ws, 'on', (listener: (e: unknown) => void) => { socket ??= listener; return () => {} })
  mock.method(api, 'getConversations', async () => structuredClone(listed))
  auth = (await server.ssrLoadModule('/src/stores/auth.ts')).useAuth
  auth.setState({ user: { id: ME } as never, activeCompanyId: 'w1' })
  const store = await server.ssrLoadModule('/src/stores/conversations.ts')
  conversations = store.useConversations
  store.bootConversations()
})

after(async () => {
  mock.restoreAll()
  await server?.close()
  if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor)
  else Reflect.deleteProperty(globalThis, 'localStorage')
})

beforeEach(async () => {
  listed = [apiRow({})]
  await conversations.getState().load()
})

test('the list maps the server count, and zero reads as none', async () => {
  listed = [apiRow({ unreadCount: 5, unreadMentions: 2 })]
  await conversations.getState().load()
  assert.equal(room()?.unreadMentions, 2)
  listed = [apiRow({ unreadCount: 5 })]
  await conversations.getState().load()
  assert.equal(room()?.unreadMentions, undefined)
})

test('an arriving message that names the viewer raises the count', () => {
  arrive({ body: `@${ME} can you look?` })
  arrive({ authorId: 'nova-12', body: `done, @${ME.toUpperCase()}.` })
  arrive({ body: 'no name here' })
  assert.equal(room()?.unreadMentions, 2)
  assert.equal(room()?.unread, 3)
})

test('the viewer\'s own message, a system row and near misses leave it alone', () => {
  arrive({ authorId: ME, body: `note to @${ME}` })
  arrive({ kind: 'system', body: JSON.stringify({ kind: 'calendar_event', title: `@${ME}` }) })
  arrive({ body: `@${ME}2 x@${ME} @all` })
  assert.equal(room()?.unreadMentions, undefined)
})

test('reading the room clears it, whether the message lands in view or the room is opened', () => {
  arrive({ body: `@${ME} hi` })
  arrive({ body: `@${ME} again` }, true)
  assert.equal(room()?.unreadMentions, undefined)
  arrive({ body: `@${ME} later` })
  assert.equal(room()?.unreadMentions, 1)
  conversations.getState().markLocallyRead('g-1')
  assert.equal(room()?.unreadMentions, undefined)
})

const asMember = (role: string) =>
  auth.setState({ companies: [{ id: 'w1', name: 'W', slug: 'w', role }, { id: 'w2', name: 'P', slug: 'p', role: 'owner' }] })

test('the list maps the open cards, and zero reads as none', async () => {
  listed = [apiRow({ openAsks: 2 })]
  await conversations.getState().load()
  assert.equal(room()?.openAsks, 2)
  listed = [apiRow({})]
  await conversations.getState().load()
  assert.equal(room()?.openAsks, undefined)
})

test('ask.updated sets the open cards by the viewer\'s role in the current workspace, never adds to them', () => {
  const set = (members: number, deciders: number) => conversations.getState().setOpenAsks('g-1', { members, deciders })
  asMember('owner')
  set(1, 3)
  assert.equal(room()?.openAsks, 3)
  set(1, 2)
  assert.equal(room()?.openAsks, 2)
  asMember('admin')
  set(2, 4)
  assert.equal(room()?.openAsks, 4)
  asMember('member')
  set(2, 4)
  assert.equal(room()?.openAsks, 2)
  set(0, 1)
  assert.equal(room()?.openAsks, undefined)
})

test('reading the room clears mentions and keeps the open cards', () => {
  conversations.getState().setOpenAsks('g-1', { members: 1, deciders: 1 })
  arrive({ body: `@${ME} hi` })
  conversations.getState().markLocallyRead('g-1')
  assert.deepEqual([room()?.unread, room()?.unreadMentions, room()?.openAsks], [undefined, undefined, 1])
  arrive({ body: `@${ME} in view` }, true)
  assert.deepEqual([room()?.unread, room()?.unreadMentions, room()?.openAsks], [undefined, undefined, 1])
})

test('an ask.updated for a room not in the list changes nothing', () => {
  const before = conversations.getState().list
  conversations.getState().setOpenAsks('g-elsewhere', { members: 2, deciders: 2 })
  assert.equal(conversations.getState().list, before)
  conversations.getState().setOpenAsks('g-1', { members: 0, deciders: 0 })
  assert.equal(conversations.getState().list, before, 'an unchanged count keeps the list as it is')
})

test('the store\'s own socket listener applies ask.updated to a room whose messages are not loaded', () => {
  const updated = { type: 'ask.updated', conversationId: 'g-1', messageId: 'm-q', ask: { messageId: 'm-q' }, open: { members: 1, deciders: 2 } }
  asMember('member')
  socket?.(updated)
  assert.equal(room()?.openAsks, 1)
  asMember('owner')
  socket?.(updated)
  assert.equal(room()?.openAsks, 2)
})
