/**
 * The room panel's tabs follow the room's kind and (for DMs) whether any
 * member is an agent. Human-to-human 1:1 DMs hide Coding and Computer while
 * keeping Routines and Files, and hide Start a live session in RoomSettings.
 */
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer, type ViteDevServer } from 'vite'
import { isHumanDirect, shownTab, tabsOf, type PanelRoom, type ParticipantKinds } from '../src/app/panel/tabs'
import type { Conversation, Participant } from '../src/types'

const BY_ID: ParticipantKinds = {
  me: { kind: 'human' },
  mina: { kind: 'human' },
  nova: { kind: 'agent' },
}

const HUMAN_DM: PanelRoom = { kind: 'direct', members: ['me', 'mina'], tag: 'human' }
const HUMAN_DM_UNTAGGED: PanelRoom = { kind: 'direct', members: ['me', 'mina'] }
const AGENT_DM: PanelRoom = { kind: 'direct', members: ['me', 'nova'] }
const GROUP_WITH_AGENT: PanelRoom = { kind: 'group', members: ['me', 'mina', 'nova'] }
const GROUP_HUMANS_ONLY: PanelRoom = { kind: 'group', members: ['me', 'mina'] }

describe('room panel tabs', () => {
  it('identifies human-to-human 1:1 DMs without hiding tabs on agent DMs or groups', () => {
    assert.equal(isHumanDirect(HUMAN_DM, BY_ID), true)
    assert.equal(isHumanDirect(HUMAN_DM_UNTAGGED, BY_ID), true)
    // Uses server human tag even before participants finish loading.
    assert.equal(isHumanDirect(HUMAN_DM, {}), true)
    // Never falsely classifies an untagged DM before participants load.
    assert.equal(isHumanDirect(AGENT_DM, {}), false)
    assert.equal(isHumanDirect(AGENT_DM, BY_ID), false)
    // An actual loaded agent member overrides a stale human tag.
    assert.equal(isHumanDirect({ kind: 'direct', members: ['me', 'nova'], tag: 'human' }, BY_ID), false)
    // Empty member list without tag is not classified as human DM.
    assert.equal(isHumanDirect({ kind: 'direct', members: [] }, BY_ID), false)
    // Non-direct rooms are never human DMs even when all members are human.
    assert.equal(isHumanDirect(GROUP_HUMANS_ONLY, BY_ID), false)
    assert.equal(isHumanDirect(GROUP_WITH_AGENT, BY_ID), false)
    assert.equal(isHumanDirect({ kind: 'email', members: ['me', 'mina'] }, BY_ID), false)
    assert.equal(isHumanDirect({ kind: 'whisper', members: ['nova'] }, BY_ID), false)
  })

  it('hides Coding and Computer in human 1:1 DMs while keeping Routines and Files', () => {
    assert.deepEqual(tabsOf(HUMAN_DM, BY_ID), ['routines', 'files'])
    assert.deepEqual(tabsOf(HUMAN_DM_UNTAGGED, BY_ID), ['routines', 'files'])
    assert.deepEqual(tabsOf(HUMAN_DM, {}), ['routines', 'files'])
  })

  it('keeps Routines, Coding, Computer, and Files in agent 1:1 DMs without Members', () => {
    assert.deepEqual(tabsOf(AGENT_DM, BY_ID), ['routines', 'coding', 'computer', 'files'])
    assert.ok(!tabsOf(AGENT_DM, BY_ID).includes('members'))
  })

  it('puts Members last in every channel, including human-only groups', () => {
    const channels: PanelRoom[] = [
      GROUP_WITH_AGENT,
      GROUP_HUMANS_ONLY,
      { kind: 'email', members: ['me', 'mina'] },
      { kind: 'whisper', members: ['nova'] },
    ]
    for (const room of channels) {
      assert.deepEqual(tabsOf(room, BY_ID), [...tabsOf(AGENT_DM, BY_ID), 'members'])
    }
  })

  it('falls back to Routines when a stored tab is hidden in a human DM, and restores it elsewhere', () => {
    for (const hidden of ['coding', 'computer', 'members'] as const) {
      assert.equal(shownTab(HUMAN_DM, BY_ID, hidden), 'routines')
    }
    assert.equal(shownTab(HUMAN_DM, BY_ID, 'files'), 'files')
    assert.equal(shownTab(AGENT_DM, BY_ID, 'coding'), 'coding')
    assert.equal(shownTab(AGENT_DM, BY_ID, 'computer'), 'computer')
    assert.equal(shownTab(AGENT_DM, BY_ID, 'members'), 'routines')
    assert.equal(shownTab(GROUP_WITH_AGENT, BY_ID, 'members'), 'members')
  })
})

describe('room panel and settings SSR', () => {
  const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const locationDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'location')
  const historyDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'history')
  const svgDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'SVGElement')

  const storage = new Map<string, string>()
  const loc = { pathname: '/c/dm-human', search: '', href: 'http://localhost/c/dm-human', origin: 'http://localhost' }
  const setLoc = (url: string) => {
    const [pathname, search = ''] = url.split('?')
    loc.pathname = pathname || '/'
    loc.search = search ? `?${search}` : ''
    loc.href = `http://localhost${loc.pathname}${loc.search}`
  }

  let server: ViteDevServer | undefined
  let RightPanel: typeof import('../src/app/panel/RightPanel')['RightPanel']
  let RoomSettings: typeof import('../src/app/panel/EditDialog')['RoomSettings']
  let useAuth: typeof import('../src/stores/auth')['useAuth']
  let useParticipants: typeof import('../src/stores/participants')['useParticipants']
  let useConversations: typeof import('../src/stores/conversations')['useConversations']
  let useCalendar: typeof import('../src/stores/calendar')['useCalendar']
  let useLocaleStore: typeof import('../src/lib/i18n')['useLocaleStore']
  let useRoomPanel: typeof import('../src/app/panel/layout')['useRoomPanel']
  let setRoomPanel: typeof import('../src/app/panel/layout')['setRoomPanel']
  let syncStores: () => void

  const participants: Record<string, Participant> = {
    me: { id: 'me', kind: 'human', name: 'Alex', initial: 'A', avatarBg: '#4F46E5', status: 'avail' },
    mina: { id: 'mina', kind: 'human', name: 'Mina', role: 'Designer', initial: 'M', avatarBg: '#0D9488', status: 'avail' },
    nova: { id: 'nova', kind: 'agent', name: 'Nova', role: 'Engineer', initial: 'N', avatarBg: '#2563EB', status: 'avail' },
  }

  const rooms: Conversation[] = [
    { id: 'dm-human', kind: 'direct', title: 'Mina', members: ['me', 'mina'], tag: 'human', lastAtIso: '2026-12-21T00:00:00Z', preview: '' },
    { id: 'dm-agent', kind: 'direct', title: 'Nova', members: ['me', 'nova'], lastAtIso: '2026-12-21T00:00:00Z', preview: '' },
    { id: 'grp-1', kind: 'group', title: 'Product Sync', members: ['me', 'mina', 'nova'], lastAtIso: '2026-12-21T00:00:00Z', preview: '' },
  ]

  before(async () => {
    const localStorageStub = {
      getItem: (k: string) => storage.get(k) ?? null,
      setItem: (k: string, v: string) => { storage.set(k, v) },
      removeItem: (k: string) => { storage.delete(k) },
    }
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorageStub })
    Object.defineProperty(globalThis, 'location', { configurable: true, value: loc })
    Object.defineProperty(globalThis, 'history', {
      configurable: true,
      value: {
        state: { nxDepth: 0 },
        pushState: (_s: unknown, _t: string, url: string) => setLoc(url),
        replaceState: (_s: unknown, _t: string, url: string) => setLoc(url),
      },
    })
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      value: {
        documentElement: { lang: 'en', style: {}, dataset: {}, classList: { toggle() {}, add() {}, remove() {} } },
        visibilityState: 'visible',
        hidden: false,
        addEventListener: () => {},
        removeEventListener: () => {},
        querySelector: () => null,
        createElement: () => ({ style: {} }),
      },
    })
    Object.defineProperty(globalThis, 'SVGElement', { configurable: true, value: class FakeSVGElement {} })
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => true,
        matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
        location: loc,
        localStorage: localStorageStub,
      },
    })

    server = await createServer({
      configFile: false,
      root: fileURLToPath(new URL('..', import.meta.url)),
      resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
      server: { middlewareMode: true, watch: null },
      appType: 'custom',
    })

    useAuth = (await server.ssrLoadModule('/src/stores/auth.ts')).useAuth
    useParticipants = (await server.ssrLoadModule('/src/stores/participants.ts')).useParticipants
    useConversations = (await server.ssrLoadModule('/src/stores/conversations.ts')).useConversations
    useCalendar = (await server.ssrLoadModule('/src/stores/calendar.ts')).useCalendar
    useLocaleStore = (await server.ssrLoadModule('/src/lib/i18n.ts')).useLocaleStore
    const layoutMod = await server.ssrLoadModule('/src/app/panel/layout.ts')
    useRoomPanel = layoutMod.useRoomPanel
    setRoomPanel = layoutMod.setRoomPanel
    RightPanel = (await server.ssrLoadModule('/src/app/panel/RightPanel.tsx')).RightPanel
    RoomSettings = (await server.ssrLoadModule('/src/app/panel/EditDialog.tsx')).RoomSettings

    // Drop the import-time DOM stub so Portal sees SSR (`typeof document === 'undefined'`).
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor)
    else Reflect.deleteProperty(globalThis, 'document')

    // Zustand v5 reads getInitialState() during renderToStaticMarkup; keep the
    // initial-state objects in sync with live test state before each render.
    const syncSsrStores = () => {
      for (const store of [useAuth, useParticipants, useConversations, useCalendar, useLocaleStore, useRoomPanel]) {
        Object.assign(store.getInitialState() as object, store.getState())
      }
    }
    syncStores = syncSsrStores

    useAuth.setState({ user: { id: 'me', email: 'alex@example.com', name: 'Alex' }, activeCompanyId: 'co-1' })
    useParticipants.setState({ byId: participants, loaded: true })
    useConversations.setState({ list: rooms, loaded: true })
    useCalendar.setState({ events: [], loaded: true, loading: false, error: null })
    syncStores()
  })

  after(async () => {
    await server?.close()
    const restore = (name: string, desc: PropertyDescriptor | undefined) => {
      if (desc) Object.defineProperty(globalThis, name, desc)
      else Reflect.deleteProperty(globalThis, name)
    }
    restore('localStorage', storageDescriptor)
    restore('window', windowDescriptor)
    restore('document', documentDescriptor)
    restore('location', locationDescriptor)
    restore('history', historyDescriptor)
    restore('SVGElement', svgDescriptor)
  })

  it('renders only Routines and Files tabs in a human 1:1 DM across en, ko, and zh-CN', () => {
    setLoc('/c/dm-human')
    setRoomPanel({ open: true, tab: 'routines' })
    const expected = [
      ['en', ['Routines', 'Files'], ['Coding', 'Computer', 'Members']],
      ['ko', ['루틴', '파일'], ['코딩', '컴퓨터', '멤버']],
      ['zh-CN', ['例行任务', '文件'], ['编程', '计算机', '成员']],
    ] as const
    for (const [locale, shown, hidden] of expected) {
      useLocaleStore.getState().setLocale(locale)
      syncStores()
      const html = renderToStaticMarkup(createElement(RightPanel, { convoId: 'dm-human', onResizeStart: () => {} }))
      for (const label of shown) assert.ok(html.includes(label), `${locale} should show ${label}`)
      for (const label of hidden) assert.ok(!html.includes(`>${label}<`), `${locale} should hide ${label}`)
    }
  })

  it('falls back to Routines without a blank panel when a hidden tab and stale ?coding param are active on a human 1:1 DM', () => {
    useLocaleStore.getState().setLocale('en')
    setLoc('/c/dm-human?coding=cs-stale')
    setRoomPanel({ open: true, tab: 'coding' })
    syncStores()
    const html = renderToStaticMarkup(createElement(RightPanel, { convoId: 'dm-human', onResizeStart: () => {} }))
    assert.match(html, /class="nx-routines"/)
    assert.doesNotMatch(html, /nx-coding-tab/)
    assert.match(html, /aria-selected="true"[^>]*>.*Routines/)
  })

  it('preserves all tabs for agent 1:1 DMs and group rooms', () => {
    useLocaleStore.getState().setLocale('en')
    setLoc('/c/dm-agent')
    setRoomPanel({ open: true, tab: 'routines' })
    syncStores()
    const agentHtml = renderToStaticMarkup(createElement(RightPanel, { convoId: 'dm-agent', onResizeStart: () => {} }))
    for (const label of ['Routines', 'Coding', 'Computer', 'Files']) {
      assert.ok(agentHtml.includes(label), `agent DM should show ${label}`)
    }
    assert.ok(!agentHtml.includes('>Members<'))

    setLoc('/c/grp-1')
    syncStores()
    const groupHtml = renderToStaticMarkup(createElement(RightPanel, { convoId: 'grp-1', onResizeStart: () => {} }))
    for (const label of ['Routines', 'Coding', 'Computer', 'Files', 'Members']) {
      assert.ok(groupHtml.includes(label), `group should show ${label}`)
    }
  })

  it('hides Start a live session in RoomSettings for human 1:1 DMs only', () => {
    useLocaleStore.getState().setLocale('en')
    syncStores()
    const humanSettings = renderToStaticMarkup(createElement(RoomSettings, { c: rooms[0] }))
    assert.doesNotMatch(humanSettings, /Start a live session/)
    assert.doesNotMatch(humanSettings, /nx-edit__actions/)

    const agentSettings = renderToStaticMarkup(createElement(RoomSettings, { c: rooms[1] }))
    assert.match(agentSettings, /Start a live session/)

    const groupSettings = renderToStaticMarkup(createElement(RoomSettings, { c: rooms[2] }))
    assert.match(groupSettings, /Start a live session/)
    assert.match(groupSettings, /Leave room/)
  })
})
