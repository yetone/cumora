/**
 * Mark as read in the chat list's menus (src/app/chat/Sidebar.tsx). A room's
 * menu and a group's always hold the entry, off when nothing waits there.
 * Over unread messages alone it marks them read at once. Over open cards it
 * says so, counts them and asks first; confirmed, it also closes the cards it
 * counted, so the room's dot, red count and hourglass all go. A card the
 * server could not close keeps its mark and fails the dialog.
 */
import assert from 'node:assert/strict'
import { after, before, beforeEach, mock, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer, type ViteDevServer } from 'vite'
import { alertsIn, asksOf, readPlan, unreadOf } from '../src/app/chat/listModel'
import type { Conversation } from '../src/types'

type Sidebar = typeof import('../src/app/chat/Sidebar')

let server: ViteDevServer
let sidebar: Sidebar
let UnreadMark: typeof import('../src/app/chat/UnreadMark')['UnreadMark']
let conversations: typeof import('../src/stores/conversations')['useConversations']
let read: string[] = []
/** Each close request: the room, and the time of the newest card it may close. */
let closed: [string, string][] = []
/** How many cards of each room the server fails to close. */
let stuck: Record<string, number> = {}

const DAY = 86_400_000
const OLD = new Date(Date.now() - 3 * DAY).toISOString()
const NEW = new Date(Date.now() - 1000).toISOString()
const NEWEST = new Date().toISOString()
const ALL = ['plain', 'named', 'asked', 'quiet', 'seen', 'calm']
const t = ((key: string) => key) as Parameters<Sidebar['readEntry']>[0]

const room = (id: string, patch: Partial<Conversation> = {}): Conversation => ({
  id, kind: 'group', title: id, members: ['me'], lastAtIso: '', preview: '', ...patch,
})
const list = () => conversations.getState().list
const get = (id: string) => list().find((c) => c.id === id) as Conversation
const plan = (ids: string[]) => readPlan(ids.map(get))
/** The mark a row draws for the room, with the props the list passes it. */
const mark = (id: string) => {
  const c = get(id)
  return renderToStaticMarkup(createElement(UnreadMark, { unread: c.unread ?? 0, alerts: alertsIn(c), asks: asksOf([c]) }))
}
const menu = (id: string, kind: 'group' | null = 'group') => sidebar.roomEntries(get(id), {
  t, locale: 'en', phone: false, pick: false, kind, editable: true, categories: [], current: null, firable: null, whisperTarget: null,
})
const menuRead = (id: string) => {
  const entry = menu(id).find((e) => typeof e === 'object' && 'key' in e && e.key === 'read')
  assert.ok(entry && typeof entry === 'object' && 'key' in entry, `the menu of ${id} has no Mark as read`)
  return entry
}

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
  mock.method(client.ws, 'reconnect', () => {})
  mock.method(client.ws, 'connect', async () => {})
  mock.method(client.api, 'markRead', async (id: string) => { read.push(id); return { ok: true } })
  mock.method(client.api, 'closeAsks', async (id: string, through: string) => {
    closed.push([id, through])
    const left = stuck[id] ?? 0
    return {
      open: { members: left, deciders: left, firstMember: left ? 'm-left' : null, firstDecider: left ? 'm-left' : null, memberTimes: left ? [NEW] : [], deciderTimes: left ? [NEW] : [] },
      failed: left,
    }
  })
  // zustand serves a server render its store's initial state object, so the test writes into that object.
  const prefs = (await server.ssrLoadModule('/src/stores/preferences.ts')).usePrefs
  Object.assign(prefs.getInitialState(), { prefs: { 'ui.old_asks': { on: true, n: 1, unit: 'day' } } })
  conversations = (await server.ssrLoadModule('/src/stores/conversations.ts')).useConversations
  UnreadMark = (await server.ssrLoadModule('/src/app/chat/UnreadMark.tsx')).UnreadMark
  sidebar = await server.ssrLoadModule('/src/app/chat/Sidebar.tsx') as Sidebar
})

after(async () => {
  mock.restoreAll()
  await server?.close()
  if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor)
  else Reflect.deleteProperty(globalThis, 'localStorage')
})

beforeEach(() => {
  read = []
  closed = []
  stuck = {}
  sidebar.useListMenu.setState({ target: null, anchor: null, dialog: null, reading: null })
  conversations.setState({ list: [
    room('plain', { unread: 3 }),
    room('named', { unread: 2, unreadMentions: 2 }),
    room('asked', { unread: 1, openAsks: 3, openRequests: 1, firstOpenAsk: 'm-q', openAskTimes: [OLD, NEW, NEWEST] }),
    room('quiet', { unread: 4, muted: true }),
    room('seen', { openAsks: 1, firstOpenAsk: 'm-r', openAskTimes: [NEW] }),
    room('calm'),
  ] })
})

test('the plan counts what waits: unread rooms, and cards to dismiss apart from requests to reject, up to each room\'s newest card', () => {
  assert.deepEqual(plan(ALL), {
    unread: ['plain', 'named', 'asked', 'quiet'],
    asked: [{ id: 'asked', through: NEWEST }, { id: 'seen', through: NEW }],
    dismiss: 3,
    reject: 1,
  })
  assert.deepEqual(plan(['calm']), { unread: [], asked: [], dismiss: 0, reject: 0 })
})

test('a room\'s menu starts with what the room is, and with Pin for a room the list does not mark', () => {
  assert.deepEqual(menu('calm')[0], { label: 'chats.kindGroup' })
  const first = menu('calm', null)[0]
  assert.ok(typeof first === 'object' && 'key' in first && first.key === 'pin')
})

test('a room\'s menu always holds the entry: off with nothing waiting, and saying so when it closes cards', () => {
  assert.deepEqual([menuRead('calm').disabled, menuRead('calm').label], [true, 'chats.markRead'])
  assert.deepEqual([menuRead('plain').disabled, menuRead('plain').label, menuRead('plain').detail], [false, 'chats.markRead', undefined])
  const closing = menuRead('seen')
  assert.deepEqual([closing.disabled, closing.label], [false, 'chats.markReadClose'], 'open cards alone turn it on')
  assert.match(renderToStaticMarkup(createElement('i', null, closing.detail)), />1</, 'the row counts the cards it closes')
  const group = sidebar.readEntry(t, plan(ALL), true)
  assert.equal(group.label, 'chats.markAllReadClose')
  assert.match(renderToStaticMarkup(createElement('i', null, group.detail)), />4</)
  assert.deepEqual([sidebar.readEntry(t, plan(['calm']), true).disabled, sidebar.readEntry(t, plan(['calm']), true).label], [true, 'chats.markAllRead'])
})

test('over unread messages alone it marks them read at once, in muted rooms too, and asks nothing', () => {
  assert.match(mark('plain'), /nx-badge--dot/)
  assert.match(mark('named'), /nx-badge--alert[^>]*>2</)
  sidebar.readEntry(t, plan(['plain', 'named', 'quiet', 'calm']), true).onSelect()
  assert.deepEqual(['plain', 'named', 'quiet'].map(mark), ['', '', ''])
  assert.deepEqual(read, ['plain', 'named', 'quiet'], 'the server hears of each unread room once, and of no other')
  assert.equal(sidebar.useListMenu.getState().dialog, null)
  assert.deepEqual(closed, [])
})

test('over open cards it asks first and changes nothing until confirmed', () => {
  const held = list()
  menuRead('asked').onSelect()
  assert.deepEqual(
    [sidebar.useListMenu.getState().dialog, sidebar.useListMenu.getState().reading],
    ['closeAsks', { unread: ['asked'], asked: [{ id: 'asked', through: NEWEST }], dismiss: 2, reject: 1 }],
  )
  assert.equal(list(), held)
  assert.deepEqual([read, closed], [[], []])
})

test('confirmed, it reads the rooms and closes the cards it counted: dot, red count and hourglass all go', async () => {
  assert.match(mark('asked'), /nx-badge--old/)
  assert.match(mark('asked'), /nx-badge--alert[^>]*>2</)
  await sidebar.closeCards(plan(ALL), 'failed')
  assert.deepEqual(ALL.map(mark), ['', '', '', '', '', ''])
  assert.equal(unreadOf(list()), 0)
  assert.deepEqual([read, closed], [['plain', 'named', 'asked', 'quiet'], [['asked', NEWEST], ['seen', NEW]]])
  assert.deepEqual([get('asked').openAsks, get('asked').openRequests, get('asked').openAskTimes], [undefined, undefined, []])
})

test('a card the server could not close keeps its mark and fails the dialog', async () => {
  stuck = { seen: 1 }
  await assert.rejects(sidebar.closeCards(plan(ALL), 'failed'), /^Error: failed$/)
  assert.equal(mark('asked'), '', 'the other room still closed')
  assert.match(mark('seen'), /nx-badge--alert[^>]*>1</)
})
