/**
 * A secret request's send against the server's answers (secrets-contract:
 * every refusal has a `code`, every 409 the card as it stands), and the lines
 * the card shows for them. The mistakes worth catching: the value posted in
 * another shape than the server reads, a 409 with a sent card not read as a
 * lost race, a refusal's code lost on the way to the card, the server's
 * English `error` on screen, and a line missing or unfilled in a locale.
 * Clicks and the value's absence from storage run in the browser harness
 * (secretRequests.ts).
 */
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer, type ViteDevServer } from 'vite'
import type { PublicAsk } from '../src/types'
import { MAX_SECRET_BYTES } from '../shared/askSecret'
import { secretRefusal } from '../src/next/chat/cardAnswers'

type Client = typeof import('../src/api/client')

let server: ViteDevServer
let client: Client
let translate: typeof import('../src/lib/i18n')['translate']
const calls: Array<{ url: string; method: string; body: unknown }> = []
let answer: () => Response = () => new Response('{}')

const request = (over: Partial<PublicAsk> = {}): PublicAsk => ({
  messageId: 'm-s1', conversationId: 'room', agentId: 'iris', kind: 'secret', question: 'Your Stripe test key?', options: [],
  createdAt: '2026-12-18T10:00:00.000Z', answer: null, dismissed: null, takenAt: null, rev: 1, ...over,
})
const sent = (by: string) => request({ rev: 2, answer: { by, at: '2026-12-18T10:05:00.000Z', option: null, text: null, messageId: 'm-a9' } })
const json = (status: number, body: unknown) => () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const codeOf = (e: unknown) => (e instanceof client.ApiError ? (e.body as { code?: unknown } | undefined)?.code : undefined)

const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
const realFetch = globalThis.fetch

before(async () => {
  const storage = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  } })
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    calls.push({ url, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined })
    return answer()
  }) as typeof fetch
  server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL('..', import.meta.url)),
    resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
    server: { middlewareMode: true, watch: null },
    appType: 'custom',
  })
  client = await server.ssrLoadModule('/src/api/client.ts') as Client
  translate = (await server.ssrLoadModule('/src/lib/i18n.ts')).translate
})

after(async () => {
  globalThis.fetch = realFetch
  await server?.close()
  if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor)
  else Reflect.deleteProperty(globalThis, 'localStorage')
})

test('the send posts the value as the server reads it and brings back the sent card', async () => {
  calls.length = 0
  answer = json(200, { ask: sent('u1'), replyId: 'm-a9' })
  assert.deepEqual(await client.api.sendSecret('m-s1', 'sk_test_1\n'), { ask: sent('u1'), lost: false })
  assert.deepEqual(calls.map((c) => [c.method, c.url, c.body]), [['POST', '/api/asks/m-s1/secret', { value: 'sk_test_1\n' }]])
})

test('a 409 with a sent card is lost, whoever sent it', async () => {
  answer = json(409, { error: 'a secret was sent first', code: 'decided', ask: sent('ann') })
  assert.deepEqual(await client.api.sendSecret('m-s1', 'sk_test_2'), { ask: sent('ann'), lost: true, refusal: { code: 'decided', fields: [] } })
  answer = json(409, { error: 'a secret was sent first', code: 'decided', ask: sent('u1') })
  assert.equal((await client.api.sendSecret('m-s1', 'sk_test_2')).ask.answer?.by, 'u1', 'my own earlier send whose response was lost')
})

test('every other refusal throws with its code, and a proxy page or a dropped connection with none', async () => {
  const refusals: Array<[number, string]> = [
    [400, 'wrong_kind'], [400, 'empty'], [400, 'too_long'], [404, 'not_found'], [410, 'agent_left'], [503, 'secrets_disabled'],
  ]
  for (const [status, code] of refusals) {
    answer = json(status, { error: `server English for ${code}`, code })
    const e = await client.api.sendSecret('m-s1', 'sk_test_3').catch((x: unknown) => x)
    assert.equal(codeOf(e), code)
    assert.notEqual(secretRefusal(codeOf(e)), 'ask.failed', code)
  }
  answer = () => new Response('<html>Bad gateway</html>', { status: 502 })
  const proxy = await client.api.sendSecret('m-s1', 'sk_test_3').catch((x: unknown) => x)
  assert.ok(proxy instanceof client.ApiError)
  assert.equal(secretRefusal(codeOf(proxy)), 'ask.failed')
  answer = json(500, { error: 'Internal error' })
  assert.equal(secretRefusal(codeOf(await client.api.sendSecret('m-s1', 'x').catch((x: unknown) => x))), 'ask.failed')
})

test('every line of the card reads in each language, filled in and never the server\'s English', () => {
  const vars = { agent: 'Iris', name: 'Ann Park', kb: MAX_SECRET_BYTES / 1024 }
  const lines = ['wrong_kind', 'empty', 'too_long', 'not_found', 'agent_left', 'secrets_disabled', undefined].map(secretRefusal)
  const card = ['secret.needed', 'secret.hint', 'secret.sent', 'secret.saved', 'secret.expired', 'secret.firstBy'] as const
  for (const locale of ['en', 'zh-CN', 'ko'] as const) {
    const said = lines.map((key) => translate(locale, key, vars))
    assert.equal(new Set(said).size, lines.length, `${locale}: one line per code`)
    for (const s of [...said, ...card.map((key) => translate(locale, key, vars))]) {
      assert.ok(!s.includes('{') && !s.startsWith('secret.') && !/server English/.test(s), `${locale}: ${s}`)
    }
    assert.ok(translate(locale, 'secret.hint', vars).includes('Iris'), `${locale}: the hint names the agent`)
    assert.ok(translate(locale, 'secret.tooLong', vars).includes('16'), `${locale}: the limit is the server's`)
  }
  assert.match(translate('en', 'secret.hint', vars), /whoever runs that computer can read it/)
  assert.doesNotMatch(translate('en', 'secret.hint', vars), /\bonce\b/, 'a take has a short window, not one try')
})
