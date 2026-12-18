/**
 * An agent request's approve, reject and style read against the server's
 * answers (approvals-contract: every refusal has a `code`, every 409 the card
 * as it stands), and the card they draw. The mistakes worth catching: a 409
 * whose card is still open (drift, no computer) read as a lost race, a
 * refusal's code or fields lost on the way to the card, the server's English
 * `error` on screen, a reason sent in another shape than the server reads,
 * Approve pressable before the style lines are in, and a member offered the
 * controls. Clicks run in the browser harness (agentRequests.ts).
 */
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer, type ViteDevServer } from 'vite'
import type { PublicAsk } from '../src/types'
import { agentChangeState, APPROVED, REJECTED } from '../shared/agentChange'
import { refusalText } from '../src/next/chat/cardAnswers'

type Client = typeof import('../src/api/client')
type Store = { getInitialState: () => object }

let server: ViteDevServer
let client: Client
let translate: typeof import('../src/lib/i18n')['translate']
let AskCard: typeof import('../src/next/chat/AskCard')['AskCard']
let auth: Store
const calls: Array<{ url: string; method: string; body: unknown }> = []
let answer: () => Response = () => new Response('{}')

const request = (over: Partial<PublicAsk> = {}): PublicAsk => ({
  messageId: 'm-r1', conversationId: 'room', agentId: 'iris', kind: 'agent', question: 'Create the agent Herald?', options: [],
  createdAt: '2026-12-18T10:00:00.000Z', answer: null, dismissed: null, takenAt: null, rev: 1, ...over,
})
const decided = (option: number, by: string, text: string | null) =>
  request({ rev: 2, answer: { by, at: '2026-12-18T10:05:00.000Z', option, text, messageId: 'm-a9' } })
const json = (status: number, body: unknown) => () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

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
  AskCard = (await server.ssrLoadModule('/src/next/chat/AskCard.tsx')).AskCard
  // zustand serves a server render its store's initial state object, so the test writes into that object.
  auth = (await server.ssrLoadModule('/src/stores/auth.ts')).useAuth
  const people: Store = (await server.ssrLoadModule('/src/stores/participants.ts')).useParticipants
  Object.assign(people.getInitialState(), { byId: { ann: { id: 'ann', kind: 'human', name: 'Ann Park', initial: 'A', avatarBg: '#888', status: 'online' } } })
})

after(async () => {
  globalThis.fetch = realFetch
  await server?.close()
  if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor)
  else Reflect.deleteProperty(globalThis, 'localStorage')
})

test('approve and reject post to the card and bring back the decided card', async () => {
  calls.length = 0
  answer = json(200, { ask: decided(APPROVED, 'u1', 'Approved: created @herald'), replyId: 'm-a9' })
  assert.deepEqual(await client.api.approveAsk('m-r1'), { ask: decided(APPROVED, 'u1', 'Approved: created @herald'), lost: false })
  answer = json(200, { ask: decided(REJECTED, 'u1', 'Not now'), replyId: 'm-a9' })
  await client.api.rejectAsk('m-r1', 'Not now')
  assert.deepEqual(calls.map((c) => [c.method, c.url, c.body]), [
    ['POST', '/api/asks/m-r1/approve', {}],
    ['POST', '/api/asks/m-r1/reject', { reason: 'Not now' }],
  ])
})

test('a 409 with a decided card is lost and says how', async () => {
  answer = json(409, { error: 'it was approved or rejected first', code: 'decided', ask: decided(APPROVED, 'ann', 'Approved: created @herald') })
  assert.deepEqual(await client.api.rejectAsk('m-r1', ''), {
    ask: decided(APPROVED, 'ann', 'Approved: created @herald'), lost: true, refusal: { code: 'decided', fields: [] },
  })
  answer = json(409, { error: 'it was rejected while your approval applied', code: 'rejected_while_applying', ask: decided(REJECTED, 'ann', null) })
  const applied = await client.api.approveAsk('m-r1')
  assert.equal(applied.lost, true)
  assert.equal(applied.refusal?.code, 'rejected_while_applying')
})

test('a 409 whose card is still open is not lost, and keeps the changed fields', async () => {
  answer = json(409, { error: 'name, style changed since the request', code: 'changed', fields: ['name', 'style'], ask: request() })
  assert.deepEqual(await client.api.approveAsk('m-r1'), { ask: request(), lost: false, refusal: { code: 'changed', fields: ['name', 'style'] } })
  answer = json(409, { error: 'no computer', code: 'no_computer', ask: request() })
  assert.deepEqual(await client.api.approveAsk('m-r1'), { ask: request(), lost: false, refusal: { code: 'no_computer', fields: [] } })
})

test('a refusal without a card throws, and its code is read from the body', async () => {
  answer = json(410, { error: '@herald no longer exists', code: 'gone' })
  const gone = await client.api.approveAsk('m-r1').catch((e: unknown) => e)
  assert.deepEqual(client.refusalOf(gone), { code: 'gone', fields: [] })
  answer = () => new Response('<html>Bad gateway</html>', { status: 502 })
  const proxy = await client.api.approveAsk('m-r1').catch((e: unknown) => e)
  assert.ok(proxy instanceof client.ApiError)
  assert.equal(client.refusalOf(proxy), null)
  assert.equal(client.refusalOf(new TypeError('Failed to fetch')), null)
})

test('a question\'s 409 is still lost, with no refusal to show', async () => {
  const answered = { ...request({ kind: 'choice', options: ['A', 'B'] }), rev: 2, answer: { by: 'ann', at: '2026-12-18T10:05:00.000Z', option: 0, text: null, messageId: 'm-a9' } }
  answer = json(409, { error: 'already answered', ask: answered })
  assert.deepEqual(await client.api.answerAsk('m-r1', { option: 1 }), { ask: answered, lost: true, refusal: null })
})

test('the style read asks for the request\'s lines', async () => {
  calls.length = 0
  answer = json(200, { style: ['- Kind to people.', '+ Blunt with people.'] })
  assert.deepEqual(await client.api.requestStyle('m-r1'), { style: ['- Kind to people.', '+ Blunt with people.'] })
  assert.deepEqual(calls.map((c) => [c.method, c.url]), [['GET', '/api/asks/m-r1/request']])
})

const render = (card: PublicAsk, role: 'owner' | 'admin' | 'member' = 'owner') => {
  Object.assign(auth.getInitialState(), { user: { id: 'u1' }, activeCompanyId: 'w1', companies: [{ id: 'w1', role }] })
  return renderToStaticMarkup(createElement(AskCard, { card, showQuestion: false, rise: false }))
}
const text = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim()

test('an owner or admin gets Reject at once and Approve only once the style lines are in', () => {
  for (const role of ['owner', 'admin'] as const) {
    const html = render(request(), role)
    assert.match(html, /class="nx-ask__actions"/)
    assert.match(html, /<button type="button" class="nx-btn nx-btn--outline">Reject<\/button>/)
    assert.match(html, /<button type="button" class="nx-btn nx-btn--primary" disabled="" aria-busy="true">/, 'Approve waits for the lines')
  }
})

test('a member sees the request and who may decide, without controls', () => {
  const html = render(request(), 'member')
  assert.doesNotMatch(html, /nx-ask__actions|textarea/)
  assert.match(text(html), /Needs approval Only workspace owners and admins can approve or reject this\./)
})

test('a decided card says who decided, and what applied or why it was rejected', () => {
  const approved = text(render(decided(APPROVED, 'ann', 'Approved: created @herald')))
  assert.match(approved, /^A Approved by Ann Park · \d\d:\d\d [AP]M Approved: created @herald$/)
  const rejected = render(decided(REJECTED, 'ann', 'Not now'))
  assert.match(text(rejected), /^A Rejected by Ann Park · \d\d:\d\d [AP]M Not now$/)
  assert.match(rejected, /<p class="nx-ask__reason">Not now<\/p>/)
  assert.match(text(render(decided(REJECTED, 'ann', null), 'member')), /^A Rejected by Ann Park · \d\d:\d\d [AP]M$/)
  assert.equal(agentChangeState(request()), 'open')
  assert.equal(agentChangeState(decided(REJECTED, 'ann', null)), 'rejected')
  assert.equal(agentChangeState(decided(APPROVED, 'ann', null)), 'approved')
})

test('every refusal reads in the reader\'s language, drift with the fields that changed', () => {
  const en = (key: Parameters<typeof translate>[1], vars?: Record<string, string>) => translate('en', key, vars)
  const ko = (key: Parameters<typeof translate>[1], vars?: Record<string, string>) => translate('ko', key, vars)
  assert.equal(refusalText(en, 'en', { code: 'changed', fields: ['name', 'style'] }), 'Nothing was applied: the agent’s name and style changed after the request.')
  assert.equal(refusalText(ko, 'ko', { code: 'changed', fields: ['engine', 'model'] }), '요청 뒤에 에이전트의 엔진 및 모델 값이 바뀌어서 아무것도 적용하지 않았어요.')
  assert.equal(refusalText(en, 'en', { code: 'gone', fields: [] }), 'The agent this request changes no longer exists.')
  assert.equal(refusalText(en, 'en', null), 'Couldn’t finish. Try again.', 'no code: a dropped connection or a proxy page')
  assert.equal(refusalText(en, 'en', { code: 'brand_new' as never, fields: [] }), 'Couldn’t finish. Try again.', 'a code this build does not know')
  const codes = ['wrong_kind', 'too_long', 'not_decider', 'not_found', 'decided', 'rejected_while_applying', 'changed', 'no_computer', 'gone', 'editor_refused'] as const
  for (const locale of ['en', 'zh-CN', 'ko'] as const) {
    const said = codes.map((code) => refusalText((k, v) => translate(locale, k, v), locale, { code, fields: ['name'] }))
    assert.equal(new Set(said).size, codes.length, `${locale}: one text per code`)
    assert.ok(said.every((s) => !s.includes('{') && !s.startsWith('agentChange.')), `${locale}: every text is filled in`)
  }
})
