/**
 * The room panel's tabs follow the room's kind and (for DMs) whether any
 * member is an agent. Every room puts Details first for its room settings;
 * human-to-human 1:1 DMs hide Coding and Computer, show Routines only when a
 * visible routine posts into that DM (staying hidden before calendar loads),
 * and hide Start a live session in DetailsTab. In 1:1 DMs the gear beside the
 * peer's name opens person settings (inline Edit for admins on active agents,
 * Profile otherwise), while channels omit that gear.
 */
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer, type ViteDevServer } from 'vite'
import { hasRoomRoutines, RECENT_MS } from '../src/app/panel/routines'
import { isHumanDirect, peerSettingsPeek, shownTab, tabsOf, type PanelRoom, type ParticipantKinds } from '../src/app/panel/tabs'
import type { CalendarEvent, Conversation, Participant } from '../src/types'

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

const NOW_MS = Date.parse('2026-12-21T04:00:00.000Z')

function makeEvent(patch: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'ev-1',
    companyId: 'co-1',
    createdBy: 'me',
    kind: 'agent_task',
    title: 'Weekly design check-in',
    description: null,
    assigneeId: 'mina',
    targetConversationId: null,
    agentPrompt: 'Share design review links',
    startAt: '2026-12-21T06:00:00.000Z',
    endAt: null,
    allDay: false,
    recurrence: { freq: 'weekly', interval: 1, byweekday: [1] },
    status: 'active',
    lastFiredAt: null,
    reminderMinutesBefore: null,
    reminderChannel: null,
    isPrivate: false,
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-21T03:00:00.000Z',
    ...patch,
  }
}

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

  it('shows Details and Files in human 1:1 DMs when no routines exist', () => {
    assert.deepEqual(tabsOf(HUMAN_DM, BY_ID), ['details', 'files'])
    assert.deepEqual(tabsOf(HUMAN_DM, BY_ID, { hasRoutines: false }), ['details', 'files'])
    assert.deepEqual(tabsOf(HUMAN_DM_UNTAGGED, BY_ID), ['details', 'files'])
    assert.deepEqual(tabsOf(HUMAN_DM, {}), ['details', 'files'])
  })

  it('shows Details, Routines, and Files in human 1:1 DMs when routines exist for that DM', () => {
    assert.deepEqual(tabsOf(HUMAN_DM, BY_ID, { hasRoutines: true }), ['details', 'routines', 'files'])
    assert.deepEqual(tabsOf(HUMAN_DM_UNTAGGED, BY_ID, { hasRoutines: true }), ['details', 'routines', 'files'])
  })

  it('puts Details first and keeps Routines, Coding, Computer, and Files in agent 1:1 DMs', () => {
    assert.deepEqual(tabsOf(AGENT_DM, BY_ID), ['details', 'routines', 'coding', 'computer', 'files'])
    assert.deepEqual(tabsOf(AGENT_DM, BY_ID, { hasRoutines: false }), ['details', 'routines', 'coding', 'computer', 'files'])
    assert.deepEqual(tabsOf(AGENT_DM, BY_ID, { hasRoutines: true }), ['details', 'routines', 'coding', 'computer', 'files'])
    assert.ok(!tabsOf(AGENT_DM, BY_ID).includes('members'))
  })

  it('puts Details first and Members last in every channel, including human-only groups', () => {
    const channels: PanelRoom[] = [
      GROUP_WITH_AGENT,
      GROUP_HUMANS_ONLY,
      { kind: 'email', members: ['me', 'mina'] },
      { kind: 'whisper', members: ['nova'] },
    ]
    for (const room of channels) {
      assert.deepEqual(tabsOf(room, BY_ID, { hasRoutines: false }), [...tabsOf(AGENT_DM, BY_ID), 'members'])
      assert.deepEqual(tabsOf(room, BY_ID, { hasRoutines: true }), [...tabsOf(AGENT_DM, BY_ID), 'members'])
    }
  })

  it('falls back to Details when a stored tab is hidden, and restores it where available', () => {
    for (const hidden of ['routines', 'coding', 'computer', 'members'] as const) {
      assert.equal(shownTab(HUMAN_DM, BY_ID, hidden, { hasRoutines: false }), 'details')
    }
    assert.equal(shownTab(HUMAN_DM, BY_ID, 'details', { hasRoutines: false }), 'details')
    assert.equal(shownTab(HUMAN_DM, BY_ID, 'files', { hasRoutines: false }), 'files')

    for (const hidden of ['coding', 'computer', 'members'] as const) {
      assert.equal(shownTab(HUMAN_DM, BY_ID, hidden, { hasRoutines: true }), 'details')
    }
    assert.equal(shownTab(HUMAN_DM, BY_ID, 'routines', { hasRoutines: true }), 'routines')
    assert.equal(shownTab(HUMAN_DM, BY_ID, 'files', { hasRoutines: true }), 'files')

    assert.equal(shownTab(AGENT_DM, BY_ID, 'details', { hasRoutines: false }), 'details')
    assert.equal(shownTab(AGENT_DM, BY_ID, 'coding', { hasRoutines: false }), 'coding')
    assert.equal(shownTab(AGENT_DM, BY_ID, 'computer', { hasRoutines: false }), 'computer')
    assert.equal(shownTab(AGENT_DM, BY_ID, 'members', { hasRoutines: false }), 'details')
    assert.equal(shownTab(GROUP_WITH_AGENT, BY_ID, 'members', { hasRoutines: false }), 'members')
  })

  it('routes the 1:1 peer gear to inline Edit for admins on active agents and Profile otherwise', () => {
    assert.deepEqual(peerSettingsPeek({ id: 'nova', kind: 'agent', departedAt: null }, true), { kind: 'agent', id: 'nova', tab: 'edit' })
    assert.deepEqual(peerSettingsPeek({ id: 'nova', kind: 'agent', departedAt: null }, false), { kind: 'agent', id: 'nova' })
    assert.deepEqual(peerSettingsPeek({ id: 'nova', kind: 'agent', departedAt: '2026-12-20T00:00:00Z' }, true), { kind: 'agent', id: 'nova' })
    assert.deepEqual(peerSettingsPeek({ id: 'mina', kind: 'human', departedAt: null }, true), { kind: 'agent', id: 'mina' })
    assert.deepEqual(peerSettingsPeek({ id: 'mina', kind: 'human', departedAt: null }, false), { kind: 'agent', id: 'mina' })
  })

  it('detects only visible routines (active, paused, or recently finished) posting into a room', () => {
    const dm = { id: 'dm-human', kind: 'direct' as const, members: ['me', 'mina'] }
    assert.equal(hasRoomRoutines([], dm, NOW_MS), false)
    // Personal events, cancelled tasks, stale done tasks, and other rooms do not count.
    assert.equal(hasRoomRoutines([makeEvent({ kind: 'personal' })], dm, NOW_MS), false)
    assert.equal(hasRoomRoutines([makeEvent({ status: 'cancelled' })], dm, NOW_MS), false)
    assert.equal(
      hasRoomRoutines([makeEvent({ status: 'done', lastFiredAt: '2026-12-19T00:00:00.000Z', updatedAt: new Date(NOW_MS - RECENT_MS - 1000).toISOString() })], dm, NOW_MS),
      false,
    )
    assert.equal(
      hasRoomRoutines([makeEvent({ status: 'done', lastFiredAt: null, updatedAt: new Date(NOW_MS - 1000).toISOString() })], dm, NOW_MS),
      false,
    )
    assert.equal(hasRoomRoutines([makeEvent({ targetConversationId: 'grp-1' })], dm, NOW_MS), false)

    // Active, paused, explicit target, and recently finished routines count.
    assert.equal(hasRoomRoutines([makeEvent({ status: 'active' })], dm, NOW_MS), true)
    assert.equal(hasRoomRoutines([makeEvent({ status: 'paused' })], dm, NOW_MS), true)
    assert.equal(hasRoomRoutines([makeEvent({ targetConversationId: 'dm-human', assigneeId: 'nova' })], dm, NOW_MS), true)
    assert.equal(
      hasRoomRoutines([makeEvent({ status: 'done', lastFiredAt: new Date(NOW_MS - 60_000).toISOString(), updatedAt: new Date(NOW_MS - 60_000).toISOString() })], dm, NOW_MS),
      true,
    )
  })
})

describe('room panel and details tab SSR', () => {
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
  let DetailsTab: typeof import('../src/app/panel/DetailsTab')['DetailsTab']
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
    { id: 'mail-1', kind: 'email', title: 'Vendor thread', members: ['me', 'nova'], lastAtIso: '2026-12-21T00:00:00Z', preview: '' },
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
    DetailsTab = (await server.ssrLoadModule('/src/app/panel/DetailsTab.tsx')).DetailsTab

    // Drop the import-time DOM stub so Portal sees SSR (`typeof document === 'undefined'`).
    if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor)
    else Reflect.deleteProperty(globalThis, 'document')

    // Zustand v5 reads getInitialState() during renderToStaticMarkup; keep the
    // initial-state objects in sync with live test state before each render.
    syncStores = () => {
      for (const store of [useAuth, useParticipants, useConversations, useCalendar, useLocaleStore, useRoomPanel]) {
        Object.assign(store.getInitialState() as object, store.getState())
      }
    }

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

  it('keeps the Routines tab hidden before calendar finishes loading and falls back to Details', () => {
    useLocaleStore.getState().setLocale('en')
    setLoc('/c/dm-human')
    setRoomPanel({ open: true, tab: 'routines' })
    useCalendar.setState({ events: [makeEvent()], loaded: false, loading: true, error: null })
    syncStores()
    const html = renderToStaticMarkup(createElement(RightPanel, { convoId: 'dm-human', onResizeStart: () => {} }))
    assert.match(html, /role="tablist"/)
    assert.match(html, /class="nx-details"/)
    assert.doesNotMatch(html, /class="nx-routines"/)
    assert.ok(!html.includes('>Routines<'))
  })

  it('shows Details and Files tabs in a human 1:1 DM with no routines across en, ko, and zh-CN', () => {
    setLoc('/c/dm-human')
    setRoomPanel({ open: true, tab: 'routines' })
    useCalendar.setState({ events: [makeEvent({ status: 'cancelled' })], loaded: true, loading: false, error: null })
    const expected = [
      ['en', ['Details', 'Files'], ['Routines', 'Coding', 'Computer', 'Members'], 'Mina settings'],
      ['ko', ['디테일', '파일'], ['루틴', '코딩', '컴퓨터', '멤버'], 'Mina 설정'],
      ['zh-CN', ['详情', '文件'], ['例行任务', '编程', '计算机', '成员'], 'Mina 设置'],
    ] as const
    for (const [locale, shown, hidden, gearLabel] of expected) {
      useLocaleStore.getState().setLocale(locale)
      syncStores()
      const html = renderToStaticMarkup(createElement(RightPanel, { convoId: 'dm-human', onResizeStart: () => {} }))
      assert.match(html, /role="tablist"/, `${locale} should show tab bar with Details and Files`)
      assert.match(html, /class="nx-details"/, `${locale} should fall back to Details content`)
      assert.ok(html.includes(`aria-label="${gearLabel}"`), `${locale} should show peer settings gear`)
      for (const label of shown) assert.ok(html.includes(`>${label}<`), `${locale} should show ${label}`)
      for (const label of hidden) assert.ok(!html.includes(`>${label}<`), `${locale} should hide ${label}`)
    }
  })

  it('shows Details, Routines, and Files tabs in a human 1:1 DM when a visible routine posts into it', () => {
    setLoc('/c/dm-human')
    setRoomPanel({ open: true, tab: 'routines' })
    useCalendar.setState({ events: [makeEvent({ title: 'Weekly design check-in' })], loaded: true, loading: false, error: null })
    const expected = [
      ['en', ['Details', 'Routines', 'Files'], ['Coding', 'Computer', 'Members']],
      ['ko', ['디테일', '루틴', '파일'], ['코딩', '컴퓨터', '멤버']],
      ['zh-CN', ['详情', '例行任务', '文件'], ['编程', '计算机', '成员']],
    ] as const
    for (const [locale, shown, hidden] of expected) {
      useLocaleStore.getState().setLocale(locale)
      syncStores()
      const html = renderToStaticMarkup(createElement(RightPanel, { convoId: 'dm-human', onResizeStart: () => {} }))
      assert.match(html, /role="tablist"/, `${locale} should show tab bar with 3 tabs`)
      assert.match(html, /class="nx-routines"/, `${locale} should show Routines list`)
      assert.ok(html.includes('Weekly design check-in'), `${locale} should show routine row`)
      for (const label of shown) assert.ok(html.includes(`>${label}<`), `${locale} should show ${label}`)
      for (const label of hidden) assert.ok(!html.includes(`>${label}<`), `${locale} should hide ${label}`)
    }
  })

  it('falls back to Details without a blank panel when a hidden tab and stale ?coding param are active on a human 1:1 DM', () => {
    useLocaleStore.getState().setLocale('en')
    setLoc('/c/dm-human?coding=cs-stale')
    setRoomPanel({ open: true, tab: 'coding' })
    useCalendar.setState({ events: [], loaded: true, loading: false, error: null })
    syncStores()
    const html = renderToStaticMarkup(createElement(RightPanel, { convoId: 'dm-human', onResizeStart: () => {} }))
    assert.match(html, /class="nx-details"/)
    assert.match(html, /role="tablist"/)
    assert.doesNotMatch(html, /nx-coding-tab/)
    assert.doesNotMatch(html, /class="nx-routines"/)
  })

  it('puts Details first in agent DMs (with peer gear) and in groups (without gear beside the room name)', () => {
    useLocaleStore.getState().setLocale('en')
    useCalendar.setState({ events: [], loaded: true, loading: false, error: null })
    setLoc('/c/dm-agent')
    setRoomPanel({ open: true, tab: 'details' })
    syncStores()
    const agentHtml = renderToStaticMarkup(createElement(RightPanel, { convoId: 'dm-agent', onResizeStart: () => {} }))
    for (const label of ['Details', 'Routines', 'Coding', 'Computer', 'Files']) {
      assert.ok(agentHtml.includes(`>${label}<`), `agent DM should show ${label}`)
    }
    assert.ok(!agentHtml.includes('>Members<'))
    assert.match(agentHtml, /data-gear=""/)
    assert.ok(agentHtml.includes('aria-label="Nova settings"'))
    assert.match(agentHtml, /class="nx-details"/)

    setLoc('/c/grp-1')
    syncStores()
    const groupHtml = renderToStaticMarkup(createElement(RightPanel, { convoId: 'grp-1', onResizeStart: () => {} }))
    for (const label of ['Details', 'Routines', 'Coding', 'Computer', 'Files', 'Members']) {
      assert.ok(groupHtml.includes(`>${label}<`), `group should show ${label}`)
    }
    assert.doesNotMatch(groupHtml, /data-gear=""/)
    assert.ok(!groupHtml.includes('Product Sync settings'))
    assert.match(groupHtml, /class="nx-details"/)
  })

  it('scopes DetailsTab fields and actions by room kind and keeps person settings out', () => {
    useLocaleStore.getState().setLocale('en')
    syncStores()
    const humanDetails = renderToStaticMarkup(createElement(DetailsTab, { c: rooms[0] }))
    assert.match(humanDetails, /Topic/)
    assert.match(humanDetails, /Pin to top/)
    assert.match(humanDetails, /Mute notifications/)
    assert.doesNotMatch(humanDetails, /Start a live session/)
    assert.doesNotMatch(humanDetails, /Leave room/)
    assert.doesNotMatch(humanDetails, /nx-details__actions/)

    const agentDetails = renderToStaticMarkup(createElement(DetailsTab, { c: rooms[1] }))
    assert.match(agentDetails, /Start a live session/)
    assert.doesNotMatch(agentDetails, /Leave room/)
    assert.doesNotMatch(agentDetails, /Fire /)

    const groupDetails = renderToStaticMarkup(createElement(DetailsTab, { c: rooms[2] }))
    assert.match(groupDetails, /aria-label="Name"/)
    assert.match(groupDetails, /Start a live session/)
    assert.match(groupDetails, /Leave room/)

    const mailDetails = renderToStaticMarkup(createElement(DetailsTab, { c: rooms[3] }))
    assert.doesNotMatch(mailDetails, /Start a live session/)
    assert.match(mailDetails, /Leave room/)
  })
})
