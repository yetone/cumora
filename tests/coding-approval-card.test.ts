/**
 * A coding approval is a choice card that the server lets no person dismiss
 * and that takes only its options, never words of one's own, and only from an
 * owner or admin (`PublicAsk.coding`). The card must not offer what the server
 * refuses: its close button failed every time, and so did every option a
 * member pressed, with nothing on the card to say why.
 */
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer, type ViteDevServer } from 'vite'
import type { PublicAsk } from '../src/types'

let server: ViteDevServer
let AskCard: typeof import('../src/app/chat/AskCard')['AskCard']
let auth: typeof import('../src/stores/auth')['useAuth']

const card = (over: Partial<PublicAsk> = {}): PublicAsk => ({
  messageId: 'm-q1', conversationId: 'room', agentId: 'iris', kind: 'choice', question: 'Ship it today?', options: ['Deploy', 'Wait'],
  createdAt: '2026-12-18T10:00:00.000Z', answer: null, dismissed: null, takenAt: null, rev: 1, ...over,
})
const coding = card({ coding: true, question: 'Push feat/x at abc123 in project web?', options: ['Approve', 'Reject'] })
const render = (c: PublicAsk, role = 'owner') => {
  // zustand serves a server render its store's initial state object, so the test writes into that object.
  Object.assign(auth.getInitialState(), { activeCompanyId: 'w1', companies: [{ id: 'w1', role }] })
  return renderToStaticMarkup(createElement(AskCard, { card: c, showQuestion: false, rise: false }))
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
  auth = (await server.ssrLoadModule('/src/stores/auth.ts')).useAuth
  AskCard = (await server.ssrLoadModule('/src/app/chat/AskCard.tsx')).AskCard
})

after(async () => {
  await server?.close()
  if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor)
  else Reflect.deleteProperty(globalThis, 'localStorage')
})

test('a question offers its close button and a field for one\'s own words', () => {
  const html = render(card())
  assert.match(html, /nx-ask__dismiss/)
  assert.match(html, /nx-ask__own/)
})

test('a coding approval offers an owner its options and nothing the server refuses', () => {
  const html = render(coding)
  assert.equal(html.match(/<button[^>]*nx-ask__option[^>]*>/g)?.length, 2)
  assert.doesNotMatch(html, /nx-ask__option[^>]*disabled/)
  assert.match(html, />Approve</)
  assert.match(html, />Reject</)
  assert.doesNotMatch(html, /nx-ask__dismiss/)
  assert.doesNotMatch(html, /nx-ask__own/)
  assert.doesNotMatch(html, /nx-ask__hint/)
  assert.match(html, /Needs approval/)
})

test('a member sees a coding approval\'s options off, with who decides, and a question\'s options on', () => {
  const html = render(coding, 'member')
  assert.equal(html.match(/<button[^>]*nx-ask__option[^>]*disabled[^>]*>/g)?.length, 2)
  assert.match(html, /nx-ask__hint[^>]*>.*Only workspace owners and admins can approve or reject this\./)
  assert.doesNotMatch(render(card(), 'member'), /nx-ask__option[^>]*disabled|nx-ask__hint/)
})
