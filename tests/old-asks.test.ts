/**
 * When an open question leaves the red count (chat/oldAsks.ts), and the marks
 * that show it (chat/UnreadMark.tsx). The mistakes worth catching: the marks
 * change for a person who never turned the option on, a broken stored value
 * hides red, "2 days" comes back as 48 hours, a question leaves too early, a
 * mention or a newer question goes gray with the old ones, and an old question
 * loses its mark or its buttons. The running clock needs a browser.
 */
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer, type ViteDevServer } from 'vite'
import { alertsOf, asksOf } from '../src/app/chat/listModel'
import { ageText, countOf, countOld, OLD_ASKS, oldAsksOf, redFor } from '../src/app/chat/oldAsks'
import type { Conversation, PublicAsk } from '../src/types'

const HOUR = 3_600_000
const hoursAgo = (h: number) => new Date(Date.now() - h * HOUR).toISOString()

let server: ViteDevServer
let UnreadMark: typeof import('../src/app/chat/UnreadMark')['UnreadMark']
let AskCard: typeof import('../src/app/chat/AskCard')['AskCard']
let prefs: { getInitialState: () => object }
let conversations: { getInitialState: () => object }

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
  UnreadMark = (await server.ssrLoadModule('/src/app/chat/UnreadMark.tsx')).UnreadMark
  AskCard = (await server.ssrLoadModule('/src/app/chat/AskCard.tsx')).AskCard
  // zustand serves a server render its store's initial state object, so the tests write into that object.
  prefs = (await server.ssrLoadModule('/src/stores/preferences.ts')).usePrefs
  conversations = (await server.ssrLoadModule('/src/stores/conversations.ts')).useConversations
})

after(async () => {
  await server?.close()
  if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor)
  else Reflect.deleteProperty(globalThis, 'localStorage')
})

test('a stored setting comes back as the person set it, and a broken one reads as off', () => {
  const twoDays = { on: true, n: 2, unit: 'day' }
  assert.deepEqual(oldAsksOf(twoDays), twoDays)
  assert.deepEqual(['en', 'ko', 'zh-CN'].map((l) => ageText(oldAsksOf(twoDays), l)), ['2 days', '2일', '2天'])
  for (const broken of [
    undefined, null, 'on', { on: true }, { ...twoDays, on: 1 }, { ...twoDays, n: 0 }, { ...twoDays, n: 1.5 }, { ...twoDays, n: '2' }, { ...twoDays, unit: 'week' },
  ]) assert.equal(oldAsksOf(broken).on, false, JSON.stringify(broken))
})

test('the field takes a whole number from 1 and nothing else', () => {
  assert.deepEqual(['1', ' 48 ', '007'].map(countOf), [1, 48, 7])
  for (const text of ['', '0', '-1', '1.5', '1e3', '2d', '99999999999999999']) assert.equal(countOf(text), null, text)
})

test('a question is old once the whole limit has passed, and never while the option is off', () => {
  const asked = '2026-12-01T09:00:00.000Z'
  const later = (ms: number) => Date.parse(asked) + ms
  const twoDays = redFor({ on: true, n: 2, unit: 'day' })
  assert.equal(countOld([asked], twoDays, later(48 * HOUR - 1)), 0)
  assert.equal(countOld([asked], twoDays, later(48 * HOUR)), 1)
  assert.equal(countOld([asked], redFor({ on: true, n: 2, unit: 'hour' }), later(2 * HOUR)), 1)
  assert.equal(countOld([asked], redFor({ on: false, n: 1, unit: 'hour' }), later(9999 * HOUR)), 0)
})

const setting = (stored: unknown) => Object.assign(prefs.getInitialState(), { prefs: { [OLD_ASKS]: stored } })
const room = (patch: Partial<Conversation> = {}): Conversation => ({ id: 'r', kind: 'group', title: 'r', members: ['me'], lastAtIso: '', preview: '', ...patch })
const draw = (rooms: Conversation[], unread = 0) =>
  renderToStaticMarkup(createElement(UnreadMark, { unread, alerts: alertsOf(rooms), asks: asksOf(rooms) }))
/** What stands on a row, left to right: "old", "red 2", "dot". */
const marks = (html: string) =>
  [...html.matchAll(/class="nx-badge nx-badge--(old|alert|dot)[^>]*>([^<]*)/g)].map(([, kind, n]) => (kind === 'alert' ? `red ${n}` : kind))

const allOld = room({ openAsks: 2, openAskTimes: [hoursAgo(72), hoursAgo(49)] })
const mixed = room({ openAsks: 2, openAskTimes: [hoursAgo(49), hoursAgo(47)], unreadMentions: 1 })

test('off, every question counts in red, however old', () => {
  for (const stored of [undefined, { on: false, n: 1, unit: 'hour' }]) {
    setting(stored)
    assert.deepEqual(marks(draw([mixed], 4)), ['red 3'])
    assert.deepEqual(marks(draw([allOld, mixed])), ['red 5'])
    assert.deepEqual(marks(draw([room()], 4)), ['dot'])
    assert.deepEqual(marks(draw([room()])), [])
  }
})

test('on, red counts mentions and the questions not old yet, and the old ones keep an hourglass that says why', () => {
  setting({ on: true, n: 2, unit: 'day' })
  assert.deepEqual(marks(draw([allOld])), ['old'])
  assert.deepEqual(marks(draw([allOld], 4)), ['old', 'dot'])
  assert.deepEqual(marks(draw([mixed], 4)), ['old', 'red 2'], 'the mention and the newer question')
  assert.deepEqual(marks(draw([allOld, mixed])), ['old', 'red 2'], 'the total of a group')
  assert.match(draw([allOld, mixed]), /aria-label="[^"]*2 days[^"]*: 3"/)
  setting({ on: true, n: 2, unit: 'hour' })
  assert.deepEqual(marks(draw([mixed])), ['old', 'red 1'], 'only the mention')
})

/** An open question of `room`: its mark, whether it gives the limit as a reason, and how many answers it offers. */
const card = (hours: number, openAskTimes?: string[]) => {
  Object.assign(conversations.getInitialState(), { list: [room({ openAsks: 1, openAskTimes })] })
  const ask: PublicAsk = {
    messageId: 'm-q', conversationId: 'r', agentId: 'iris', kind: 'choice', question: 'Ship it?', options: ['Ship', 'Wait'],
    createdAt: hoursAgo(hours), answer: null, dismissed: null, takenAt: null, rev: 0,
  }
  const html = renderToStaticMarkup(createElement(AskCard, { card: ask, showQuestion: false, rise: false }))
  return [/nx-ask__dot/.test(html) ? 'needs' : marks(html)[0], /2 days/.test(html), html.match(/class="nx-ask__option"/g)?.length]
}

test('the card of an old question shows the hourglass, says why and still takes an answer', () => {
  setting({ on: true, n: 2, unit: 'day' })
  assert.deepEqual(card(47, [hoursAgo(47)]), ['needs', false, 2])
  assert.deepEqual(card(49, [hoursAgo(49)]), ['old', true, 2])
})

test('with a server that sends no times, the list keeps a question red and its card says nothing else', () => {
  setting({ on: true, n: 2, unit: 'day' })
  assert.deepEqual(marks(draw([room({ openAsks: 2 })])), ['red 2'])
  assert.deepEqual(card(49), ['needs', false, 2])
})
