/**
 * The chat list's red mention count: the server sends it with the list, and a
 * `message.new` event raises it in place. The patch must land where the next
 * refetch would, so it applies the server's rule (`shared/mentions.ts`): not
 * the viewer's own message, not a system row, an exact `@<id>` token.
 */
import assert from 'node:assert/strict'
import { after, before, beforeEach, mock, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer, type ViteDevServer } from 'vite'
import type { ApiConversation, ApiMessage } from '../src/api/client'

let server: ViteDevServer
let api: typeof import('../src/api/client')['api']
let conversations: typeof import('../src/stores/conversations')['useConversations']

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
  unreadCount: 0, unreadMentions: 0, lastMessage: null, ...over,
})

let listed: ApiConversation[] = []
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
  mock.method(api, 'getConversations', async () => structuredClone(listed))
  const auth = (await server.ssrLoadModule('/src/stores/auth.ts')).useAuth
  auth.setState({ user: { id: ME } as never, activeCompanyId: 'w1' })
  conversations = (await server.ssrLoadModule('/src/stores/conversations.ts')).useConversations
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
