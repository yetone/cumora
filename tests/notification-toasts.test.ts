/**
 * Which live message raises a toast (and the desktop app's notification
 * window): someone else's, never a system row, and never a row people do not
 * see, such as the reply that sent a secret. A question's answer still does.
 */
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer, type ViteDevServer } from 'vite'
import type { ApiMessage } from '../src/api/client'

let server: ViteDevServer
let notifies: typeof import('../src/next/notify/Toasts')['notifies']

const ME = 'u-me'
const message = (over: Partial<ApiMessage>): ApiMessage => ({
  id: 'm-1', conversationId: 'g-1', authorId: 'u-ada', kind: 'text', body: 'hello',
  at: '2026-12-19T10:00:00.000Z', sequence: 1, ...over,
}) as ApiMessage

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
  notifies = (await server.ssrLoadModule('/src/next/notify/Toasts.tsx')).notifies
})

after(async () => {
  await server?.close()
  if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor)
  else Reflect.deleteProperty(globalThis, 'localStorage')
})

test('someone else\'s message notifies; the viewer\'s own and a system row do not', () => {
  assert.equal(notifies(message({}), ME), true)
  assert.equal(notifies(message({ authorId: ME }), ME), false)
  assert.equal(notifies(message({ authorId: 'calendar', kind: 'system', body: '{"kind":"calendar_event"}' }), ME), false)
})

test('the reply that sent a secret does not notify; a question\'s answer does', () => {
  const body = '🔑 Sent securely. @nova takes it with cumora secret take m-s.'
  assert.equal(notifies(message({ body, answersAsk: { questionId: 'm-s', kind: 'secret' } }), ME), false)
  assert.equal(notifies(message({ body }), ME), true)
  assert.equal(notifies(message({ body: 'Now', answersAsk: { questionId: 'm-q', kind: 'choice' } }), ME), true)
})
