/**
 * The app shell keeps `useApp` as a projection of the URL. Classic screens
 * still navigate by writing `useApp`, and App.tsx marks a room read from
 * `view` + `selectedConversationId` + `mobileStack`, so a write that never
 * reaches the URL, or a projection that says the chat is on top while the
 * phone shows the list, marks messages read that nobody saw.
 */
import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'

const calls: string[] = []
const loc = { pathname: '/', search: '' }
let state: unknown = null
const setUrl = (url: string) => {
  const [p, q] = url.split('?')
  loc.pathname = p
  loc.search = q ? `?${q}` : ''
}
const g = globalThis as Record<string, unknown>
g.window = { addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true } }
g.document = { addEventListener() {}, visibilityState: 'visible' }
g.location = loc
g.history = {
  get state() { return state },
  pushState(s: unknown, _t: string, url: string) { calls.push(`push ${url}`); state = s; setUrl(url) },
  replaceState(s: unknown, _t: string, url: string) { calls.push(`replace ${url}`); state = s; setUrl(url) },
  back() { calls.push('back') },
}
g.Event = class { constructor(public type: string) {} }

const { href, parseRoute, projectRoute, bindLegacyWrites, getRoute } = await import('../src/next/router')
const { useApp } = await import('../src/stores/app')

describe('routes', () => {
  it('round-trips a room, its thread and a section with params', () => {
    assert.equal(href({ section: 'chats' }), '/')
    assert.equal(href({ section: 'chats', id: 'a b', threadId: 'm1' }), '/c/a%20b/t/m1')
    assert.equal(href({ section: 'library', params: { tab: 'boards' } }), '/library?tab=boards')
    const r = parseRoute('/c/a%20b/t/m1', '')
    assert.deepEqual([r.section, r.id, r.threadId], ['chats', 'a b', 'm1'])
  })
})

describe('phone projection', () => {
  beforeEach(() => { calls.length = 0; state = null })

  it('puts the chat on top only while the URL names a room', () => {
    projectRoute(parseRoute('/', ''), true)
    assert.equal(useApp.getState().mobileStack, 'list')
    projectRoute(parseRoute('/c/r1', ''), true)
    assert.equal(useApp.getState().mobileStack, 'chat')
    assert.equal(useApp.getState().selectedConversationId, 'r1')
    projectRoute(parseRoute('/c/r1', '?room=1'), true)
    assert.equal(useApp.getState().mobileStack, 'sheet')
    projectRoute(parseRoute('/c/r1', '?settings=1'), true)
    assert.equal(useApp.getState().mobileStack, 'sheet')
  })

  it('turns the classic stack moves into navigations', () => {
    setUrl('/c/r1')
    projectRoute(getRoute(), true)
    const off = bindLegacyWrites()
    useApp.getState().pushMobileStack('list')
    assert.deepEqual(calls, ['replace /'])
    off()
  })

  it('keeps the room selected on the way back to the list, and a tap on it reopens it', () => {
    setUrl('/c/r1')
    projectRoute(getRoute(), true)
    setUrl('/')
    projectRoute(getRoute(), true)
    assert.equal(useApp.getState().selectedConversationId, 'r1')
    assert.equal(useApp.getState().mobileStack, 'list')
    const off = bindLegacyWrites()
    useApp.getState().selectConversation('r1')
    assert.deepEqual(calls, ['push /c/r1'])
    off()
  })

  it('opens a thread without bringing back the peek it closed', () => {
    setUrl('/c/r1?peek=doc:d1')
    projectRoute(getRoute(), false)
    const off = bindLegacyWrites()
    useApp.getState().openThreadView('r1', 'm1')
    assert.deepEqual(calls, ['push /c/r1/t/m1'])
    off()
  })

  it('steps back when a phone peek closes, so the next Back does not reopen it', () => {
    setUrl('/me/trust?peek=agent:a1')
    state = { nxDepth: 2 }
    projectRoute(getRoute(), true)
    const off = bindLegacyWrites()
    useApp.getState().closeAgentInfo()
    assert.deepEqual(calls, ['back'])
    off()
  })

  it('keeps the desktop chat on top, so a room opened by its URL is marked read', () => {
    useApp.setState({ mobileStack: 'list' })
    projectRoute(parseRoute('/c/r1', ''), false)
    assert.equal(useApp.getState().mobileStack, 'chat')
    assert.equal(useApp.getState().selectedConversationId, 'r1')
  })

  it('replaces the empty chat list when a room gets picked for it', () => {
    setUrl('/')
    projectRoute(getRoute(), false)
    const off = bindLegacyWrites()
    useApp.getState().setSelectedIfNone('r2')
    assert.deepEqual(calls, ['replace /c/r2'])
    off()
  })
})
