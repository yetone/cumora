/**
 * The chat list's red mention count: the server sends it with the list, and a
 * `message.new` event raises it in place. The patch must land where the next
 * refetch would, so it applies the server's rule (`shared/mentions.ts`): not
 * the viewer's own message, not a system row, an exact `@<id>` token. The
 * same red count adds the room's open question cards, which `ask.updated`
 * sets by the viewer's role and reading the room leaves, with the times they
 * were asked at, which decide when a card is old. An ask-again wake and
 * the reply that sent a secret, which the list query leaves out, change
 * nothing in the row.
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
  unreadCount: 0, unreadMentions: 0, openAsks: 0, firstOpenAsk: null, lastMessage: null, ...over,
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

test('an ask-again wake leaves the row as it was; a routine\'s row still patches it', () => {
  arrive({ body: 'earlier' })
  const held = room()
  arrive({ authorId: 'calendar', kind: 'system', body: JSON.stringify({ kind: 'calendar_event', eventKind: 'questions', title: '1 open question' }) })
  assert.equal(room(), held)
  arrive({ authorId: 'calendar', kind: 'system', body: JSON.stringify({ kind: 'calendar_event', eventKind: 'agent_task', eventId: 'ce-1', title: 'Standup' }) })
  assert.deepEqual([room()?.unread, room()?.preview], [2, 'Calendar fired: Standup'])
})

test('the reply that sent a secret leaves the row as it was; a question\'s answer still patches it', () => {
  arrive({ body: 'earlier' })
  const held = room()
  arrive({ body: '🔑 Sent securely. @nova takes it with cumora secret take m-s.', answersAsk: { questionId: 'm-s', kind: 'secret' } })
  assert.equal(room(), held)
  arrive({ body: 'Now', answersAsk: { questionId: 'm-q', kind: 'choice' } })
  assert.deepEqual([room()?.unread, room()?.preview], [2, 'Now'])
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

const open = () => [room()?.openAsks, room()?.firstOpenAsk]
const askTimes = () => room()?.openAskTimes
const setOpen = (members: number, deciders: number, firstMember: string | null = null, firstDecider: string | null = null, id = 'g-1') =>
  conversations.getState().setOpenAsks(id, { members, deciders, firstMember, firstDecider })

const asMember = (role: string) =>
  auth.setState({ companies: [{ id: 'w1', name: 'W', slug: 'w', role }, { id: 'w2', name: 'P', slug: 'p', role: 'owner' }] })

test('the list maps the open cards and the oldest of them, and zero reads as none', async () => {
  listed = [apiRow({ openAsks: 2, firstOpenAsk: 'm-q1' })]
  await conversations.getState().load()
  assert.deepEqual(open(), [2, 'm-q1'])
  listed = [apiRow({})]
  await conversations.getState().load()
  assert.deepEqual(open(), [undefined, undefined])
})

test('ask.updated sets the open cards and the oldest of them by the viewer\'s role in the current workspace, never adds to them', () => {
  asMember('owner')
  setOpen(1, 3, 'm-q', 'm-r')
  assert.deepEqual(open(), [3, 'm-r'])
  setOpen(1, 2, 'm-q', 'm-q')
  assert.deepEqual(open(), [2, 'm-q'])
  asMember('admin')
  setOpen(2, 4, 'm-q', 'm-r')
  assert.deepEqual(open(), [4, 'm-r'])
  asMember('member')
  setOpen(2, 4, 'm-q', 'm-r')
  assert.deepEqual(open(), [2, 'm-q'])
  setOpen(2, 4, 'm-q2', 'm-r')
  assert.deepEqual(open(), [2, 'm-q2'], 'a new oldest card under the same count')
  setOpen(0, 1, null, 'm-r')
  assert.deepEqual(open(), [undefined, undefined])
})

test('the times of the open cards come with the list and follow ask.updated, by the viewer\'s role', async () => {
  const [t1, t2, t3] = ['2026-03-01T08:00:00.000Z', '2026-03-01T08:30:00.000Z', '2026-03-01T09:00:00.000Z']
  listed = [apiRow({ openAsks: 1, firstOpenAsk: 'm-q', openAskTimes: [t1] })]
  await conversations.getState().load()
  assert.deepEqual(askTimes(), [t1])
  const event = (memberTimes: string[], deciderTimes: string[]) =>
    conversations.getState().setOpenAsks('g-1', { members: 1, deciders: 2, firstMember: 'm-q', firstDecider: 'm-q', memberTimes, deciderTimes })
  asMember('member')
  event([t2], [t2, t3])
  assert.deepEqual(askTimes(), [t2], 'new times under the same count and oldest card')
  asMember('owner')
  event([t2], [t2, t3])
  assert.deepEqual(askTimes(), [t2, t3])
  const held = conversations.getState().list
  event([t2], [t2, t3])
  assert.equal(conversations.getState().list, held, 'the same event again keeps the list as it is')
})

test('reading the room clears mentions and keeps the open cards', () => {
  setOpen(1, 1, 'm-q', 'm-q')
  arrive({ body: `@${ME} hi` })
  conversations.getState().markLocallyRead('g-1')
  assert.deepEqual([room()?.unread, room()?.unreadMentions, ...open()], [undefined, undefined, 1, 'm-q'])
  arrive({ body: `@${ME} in view` }, true)
  assert.deepEqual([room()?.unread, room()?.unreadMentions, ...open()], [undefined, undefined, 1, 'm-q'])
})

test('an ask.updated for a room not in the list changes nothing', () => {
  const before = conversations.getState().list
  setOpen(2, 2, 'm-q', 'm-q', 'g-elsewhere')
  assert.equal(conversations.getState().list, before)
  setOpen(0, 0)
  assert.equal(conversations.getState().list, before, 'an unchanged count keeps the list as it is')
})

test('the store\'s own socket listener applies ask.updated to a room whose messages are not loaded', () => {
  const updated = {
    type: 'ask.updated', conversationId: 'g-1', messageId: 'm-q', ask: { messageId: 'm-q' },
    open: { members: 1, deciders: 2, firstMember: 'm-q', firstDecider: 'm-r' },
  }
  asMember('member')
  socket?.(updated)
  assert.deepEqual(open(), [1, 'm-q'])
  asMember('owner')
  socket?.(updated)
  assert.deepEqual(open(), [2, 'm-r'])
})
