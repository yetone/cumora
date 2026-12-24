/**
 * The preferences store when another account signs in without a page load. The
 * mistakes worth catching: the next person seeing the last one's settings as
 * their own, a late answer bringing them back, and a change the last person
 * made being written into the next one's preferences, since a write sends the
 * whole object with the current token.
 */
import assert from 'node:assert/strict'
import { after, before, beforeEach, mock, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer, type ViteDevServer } from 'vite'

type Prefs = Record<string, unknown>

let server: ViteDevServer
let auth: typeof import('../src/stores/auth')['useAuth']
let prefs: typeof import('../src/stores/preferences')['usePrefs']
const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')

/** What the server holds per token, and the answers held back while `held`. */
let stored: Record<string, Prefs>
let held = false
let gates: Array<() => void> = []
const release = () => { held = false; for (const open of gates.splice(0)) open() }
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))
const signIn = (token: string) => auth.setState({ token, user: { id: '', email: '', name: '' } })

before(async () => {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null, setItem() {}, removeItem() {} } })
  server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL('..', import.meta.url)),
    resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
    server: { middlewareMode: true, watch: null },
    appType: 'custom',
  })
  const { api } = await server.ssrLoadModule('/src/api/client.ts') as typeof import('../src/api/client')
  mock.method(api, 'getPreferences', async () => {
    const answer = structuredClone(stored[auth.getState().token ?? ''])
    if (held) await new Promise<void>((open) => gates.push(open))
    return answer
  })
  mock.method(api, 'putPreferences', async (next: Prefs) => { stored[auth.getState().token ?? ''] = structuredClone(next) })
  mock.method(api, 'getAllAutonomy', async () => {
    const agentId = `agent of ${auth.getState().activeCompanyId}`
    if (held) await new Promise<void>((open) => gates.push(open))
    return [{ agentId }]
  })
  mock.method(console, 'warn', () => {})
  auth = (await server.ssrLoadModule('/src/stores/auth.ts')).useAuth
  prefs = (await server.ssrLoadModule('/src/stores/preferences.ts')).usePrefs
})

after(async () => {
  mock.restoreAll()
  await server?.close()
  if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor)
  else Reflect.deleteProperty(globalThis, 'localStorage')
})

beforeEach(async () => {
  stored = { ann: { rail: 'ann', 'notify.messages': false }, ben: { rail: 'ben' } }
  signIn('ann')
  await prefs.getState().load()
  assert.equal(prefs.getState().prefs.rail, 'ann')
})

test('the next account starts without settings and takes only its own', async () => {
  signIn('ben')
  assert.deepEqual([prefs.getState().prefs, prefs.getState().loaded], [{}, false])
  await prefs.getState().load()
  assert.deepEqual(prefs.getState().prefs, { rail: 'ben' })
})

test('an answer to the last account that comes late is dropped', async () => {
  held = true
  const late = prefs.getState().reload()
  await settle()
  signIn('ben')
  release()
  await assert.rejects(late, /session has changed/)
  assert.deepEqual([prefs.getState().prefs, prefs.getState().loaded], [{}, false])
})

test('changes the last account still had on their way are not written for the next one', async () => {
  held = true
  const writes = [prefs.getState().updatePref('rail', () => 'changed by ann'), prefs.getState().updatePref('theme', () => 'dark')]
  await settle()
  signIn('ben')
  release()
  for (const write of writes) await assert.rejects(write, /session has changed/)
  assert.deepEqual(stored.ben, { rail: 'ben' })
})

test('agent settings of the last workspace that come late do not replace those of the next', async () => {
  const enter = (id: string) => auth.setState((s) => ({ activeCompanyId: id, contextEpoch: s.contextEpoch + 1 }))
  enter('w1')
  held = true
  const late = prefs.getState().load()
  await settle()
  enter('w2')
  held = false
  const next = prefs.getState().load()
  await settle()
  release()
  await Promise.all([late, next])
  assert.deepEqual(Object.keys(prefs.getState().autonomy), ['agent of w2'])
})

test('the session stays when the server names its person or the workspace changes', () => {
  auth.setState((s) => ({ user: { id: 'u-ann', email: '', name: 'Ann' }, contextEpoch: s.contextEpoch + 1 }))
  assert.equal(prefs.getState().prefs.rail, 'ann')
})
