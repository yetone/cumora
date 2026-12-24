/**
 * The phone tab bar's layout: what one screen shows of the account's one list,
 * and how each change treats the entries that screen does not show. The store
 * runs with the real preferences writer against a stubbed api.
 */
import assert from 'node:assert/strict'
import { after, before, describe, it, mock } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer, type ViteDevServer } from 'vite'
import type { RailSection } from '../src/app/railLayout'
import {
  BAR_REACH, barDrop, DEFAULT_TAB_BAR_LAYOUT, dropAt, moveTab, normalizeTabBarLayout, placeTab, removeTab, replaceTab,
  resetTabBar, serializeTabBarLayout, splitTabBar, tabBarLimit, type TabBarView, type TabSpan,
} from '../src/app/tabBarLayout'

const OWNER: RailSection[] = ['chats', 'mail', 'whispers', 'shipping', 'observability', 'boards', 'calendar', 'docs']
const MEMBER = OWNER.filter((s) => s !== 'whispers' && s !== 'observability')
const phone = (available: RailSection[] = OWNER): TabBarView => ({ available, limit: tabBarLimit(false) })
const tablet = (available: RailSection[] = OWNER): TabBarView => ({ available, limit: tabBarLimit(true) })

describe('tabBarLayout', () => {
  it('reads a missing or broken value as today\'s bar and keeps an empty list empty', () => {
    for (const raw of [undefined, null, 'bad', [], { v: 1 }, { tabs: 'boards' }]) {
      assert.deepEqual(normalizeTabBarLayout(raw), DEFAULT_TAB_BAR_LAYOUT)
    }
    assert.deepEqual(splitTabBar(phone(), DEFAULT_TAB_BAR_LAYOUT).tabs, ['chats', 'boards'])
    assert.deepEqual(normalizeTabBarLayout({ v: 1, tabs: [] }), { tabs: [] })
    assert.deepEqual(splitTabBar(phone(), { tabs: [] }).tabs, ['chats'])
  })

  it('drops Chats, duplicates and non-strings, and keeps a section it does not know', () => {
    assert.deepEqual(
      normalizeTabBarLayout({ tabs: ['mail', 'chats', 42, 'mail', 'holograms', null, 'docs'] }),
      { tabs: ['mail', 'holograms', 'docs'] },
    )
  })

  it('keeps unknown sections and unknown fields through a write', () => {
    const stored = { v: 1, tabs: ['holograms', 'mail'], labels: 'hidden' }
    const next = serializeTabBarLayout(placeTab(phone(), 'docs', null)(normalizeTabBarLayout(stored)), stored)
    assert.deepEqual(next, { v: 1, tabs: ['holograms', 'mail', 'docs'], labels: 'hidden' })
  })

  it('lists the other sections in the More sheet\'s order, one it does not name last', () => {
    const later = 'later' as string as RailSection
    const { more } = splitTabBar(phone([...OWNER, later]), DEFAULT_TAB_BAR_LAYOUT)
    assert.deepEqual(more, ['mail', 'whispers', 'shipping', 'calendar', 'docs', 'observability', later])
  })

  it('shows four tabs on a phone and six on a wide screen from the same list', () => {
    const layout = { tabs: ['mail', 'calendar', 'docs', 'shipping', 'boards'] }
    const folded = splitTabBar(phone(), layout)
    assert.deepEqual(folded.tabs, ['chats', 'mail', 'calendar', 'docs'])
    assert.deepEqual(folded.overflow, ['shipping', 'boards'])
    assert.deepEqual(folded.more, ['whispers', 'shipping', 'boards', 'observability'])
    const unfolded = splitTabBar(tablet(), layout)
    assert.deepEqual(unfolded.tabs, ['chats', 'mail', 'calendar', 'docs', 'shipping', 'boards'])
    assert.deepEqual(unfolded.overflow, [])
  })

  it('skips a tab the viewer may not open before it cuts to the limit', () => {
    const layout = { tabs: ['whispers', 'mail', 'observability', 'calendar', 'docs'] }
    assert.deepEqual(splitTabBar(phone(MEMBER), layout).tabs, ['chats', 'mail', 'calendar', 'docs'])
    assert.deepEqual(splitTabBar(phone(OWNER), layout).tabs, ['chats', 'whispers', 'mail', 'observability'])
  })

  it('places a tab before another, or after the last tab on screen', () => {
    assert.deepEqual(placeTab(phone(), 'mail', 'boards')(DEFAULT_TAB_BAR_LAYOUT).tabs, ['mail', 'boards'])
    assert.deepEqual(placeTab(phone(), 'mail', null)(DEFAULT_TAB_BAR_LAYOUT).tabs, ['boards', 'mail'])
    assert.deepEqual(placeTab(phone(), 'mail', null)({ tabs: [] }).tabs, ['mail'])
    assert.deepEqual(placeTab(phone(), 'mail', 'shipping')(DEFAULT_TAB_BAR_LAYOUT).tabs, ['boards', 'mail'], 'no such tab: after the last')
    assert.deepEqual(placeTab(phone(), 'docs', 'mail')({ tabs: ['mail', 'boards', 'docs'] }).tabs, ['docs', 'mail', 'boards'], 'a tab moves')
  })

  it('places after the last tab on screen, not after entries the viewer cannot see', () => {
    const layout = { tabs: ['mail', 'whispers', 'observability'] }
    assert.deepEqual(placeTab(phone(MEMBER), 'docs', null)(layout).tabs, ['mail', 'docs', 'whispers', 'observability'])
    assert.deepEqual(splitTabBar(phone(MEMBER), placeTab(phone(MEMBER), 'docs', null)(layout)).tabs, ['chats', 'mail', 'docs'])
  })

  it('replaces a tab on a full bar: the old tab leaves, and two tabs swap', () => {
    const layout = { tabs: ['mail', 'calendar', 'docs', 'shipping'] }
    assert.deepEqual(replaceTab(phone(), 'boards', 'calendar')(layout).tabs, ['mail', 'boards', 'docs', 'shipping'])
    assert.deepEqual(replaceTab(phone(), 'shipping', 'mail')(layout).tabs, ['shipping', 'calendar', 'docs', 'mail'], 'an overflow tab swaps in')
    assert.deepEqual(replaceTab(phone(), 'boards', 'whispers')(DEFAULT_TAB_BAR_LAYOUT).tabs, ['boards'], 'no such tab: placed instead')
  })

  it('removes a tab and lets the next one that did not fit take its place', () => {
    const layout = { tabs: ['mail', 'calendar', 'docs', 'shipping'] }
    const after = removeTab('calendar')(layout)
    assert.deepEqual(splitTabBar(phone(), after).tabs, ['chats', 'mail', 'docs', 'shipping'])
    assert.equal(removeTab('boards')(layout), layout, 'not a tab: nothing changes')
  })

  it('moves a tab past its neighbor on screen and leaves unseen entries in place', () => {
    const layout = { tabs: ['mail', 'whispers', 'calendar', 'docs'] }
    assert.deepEqual(moveTab(phone(MEMBER), 'calendar', -1)(layout).tabs, ['calendar', 'whispers', 'mail', 'docs'])
    assert.deepEqual(moveTab(phone(MEMBER), 'mail', 1)(layout).tabs, ['calendar', 'whispers', 'mail', 'docs'])
    assert.equal(moveTab(phone(MEMBER), 'mail', -1)(layout), layout, 'Chats stays first')
    assert.equal(moveTab(phone(MEMBER), 'docs', 1)(layout), layout, 'the last tab on screen')
    assert.equal(moveTab(phone(MEMBER), 'whispers', 1)(layout), layout, 'not on screen')
  })

  it('resets to today\'s bar', () => {
    assert.deepEqual(resetTabBar()({ tabs: ['mail'] }), DEFAULT_TAB_BAR_LAYOUT)
  })
})

/** Tabs 60px wide from the left edge, as the bar measures them when a drag lifts. */
const spans = (tabs: RailSection[]): TabSpan[] => tabs.map((section, i) => ({ section, start: i * 60, end: i * 60 + 60 }))

describe('a drop on the tab bar', () => {
  const dropOn = (view: TabBarView, layout: { tabs: string[] }, dragged: RailSection, x: number) =>
    barDrop(view, layout, dragged, spans(splitTabBar(view, layout).tabs), x)

  it('places a section between the tabs while the bar has room, never before Chats', () => {
    const layout = { tabs: ['mail', 'boards'] }
    assert.deepEqual(dropOn(phone(), layout, 'docs', 10), { kind: 'place', before: 'mail', line: 60 })
    assert.deepEqual(dropOn(phone(), layout, 'docs', 100), { kind: 'place', before: 'boards', line: 120 })
    assert.deepEqual(dropOn(phone(), layout, 'docs', 170), { kind: 'place', before: null, line: 180 })
  })

  it('replaces the nearest tab when the bar is full, and never Chats', () => {
    const layout = { tabs: ['mail', 'boards', 'calendar'] }
    assert.deepEqual(dropOn(phone(), layout, 'docs', 10), { kind: 'replace', target: 'mail' })
    assert.deepEqual(dropOn(phone(), layout, 'docs', 130), { kind: 'replace', target: 'boards' })
    assert.deepEqual(dropOn(phone(), layout, 'docs', 400), { kind: 'replace', target: 'calendar' })
    assert.deepEqual(dropOn(tablet(), layout, 'docs', 130), { kind: 'place', before: 'boards', line: 120 }, 'a wide screen has room')
  })

  it('moves a tab, and does nothing where the tab already is', () => {
    const layout = { tabs: ['mail', 'boards', 'calendar'] }
    assert.equal(dropOn(phone(), layout, 'mail', 10), null)
    assert.equal(dropOn(phone(), layout, 'mail', 100), null)
    assert.deepEqual(dropOn(phone(), layout, 'mail', 160), { kind: 'place', before: 'calendar', line: 180 })
    assert.deepEqual(dropOn(phone(), layout, 'calendar', 70), { kind: 'place', before: 'mail', line: 60 })
  })

  it('keeps a tab moved to the end on screen, ahead of the tabs that did not fit', () => {
    const layout = { tabs: ['mail', 'boards', 'calendar', 'docs'] }
    const drop = dropOn(phone(), layout, 'mail', 230)
    assert.deepEqual(drop, { kind: 'place', before: 'docs', line: 240 })
    assert.deepEqual(splitTabBar(phone(), placeTab(phone(), 'mail', 'docs')(layout)).tabs, ['chats', 'boards', 'calendar', 'mail'])
  })

  it('swaps a tab that did not fit with the tab it is dropped on', () => {
    const layout = { tabs: ['mail', 'boards', 'calendar', 'docs'] }
    assert.deepEqual(dropOn(phone(), layout, 'docs', 130), { kind: 'replace', target: 'boards' })
    assert.deepEqual(replaceTab(phone(), 'docs', 'boards')(layout).tabs, ['mail', 'docs', 'calendar', 'boards'])
  })
})

describe('a drop over the More sheet', () => {
  /** A sheet from 100px down between 20px and 260px, with its bar at 400px. */
  const dropAtPoint = (layout: { tabs: string[] }, dragged: RailSection, x: number, y: number) => dropAt(phone(), layout, dragged, {
    sheet: { left: 20, right: 260, top: 100 },
    bar: { left: 20, top: 400 },
    spans: spans(splitTabBar(phone(), layout).tabs),
  }, x, y)
  const layout = { tabs: ['mail', 'boards'] }

  it('lands on the bar from BAR_REACH above it, and not a pixel higher', () => {
    const onBar = { kind: 'place', before: 'boards', line: 120 }
    assert.deepEqual(dropAtPoint(layout, 'docs', 100, 430), onBar)
    assert.deepEqual(dropAtPoint(layout, 'docs', 100, 400 - BAR_REACH), onBar)
    assert.equal(dropAtPoint(layout, 'docs', 100, 400 - BAR_REACH - 1), null)
  })

  it('takes a tab off the bar over the sheet, and leaves a section that is no tab here alone', () => {
    assert.deepEqual(dropAtPoint(layout, 'mail', 100, 200), { kind: 'remove' })
    assert.equal(dropAtPoint(layout, 'docs', 100, 200), null)
    assert.equal(dropAtPoint({ tabs: ['mail', 'boards', 'calendar', 'docs'] }, 'docs', 100, 200), null, 'a tab that did not fit is a tile here')
  })

  it('does nothing beside or above the sheet', () => {
    assert.deepEqual(dropAtPoint(layout, 'mail', 20, 100), { kind: 'remove' }, 'the sheet\'s corner')
    assert.equal(dropAtPoint(layout, 'mail', 19, 200), null)
    assert.equal(dropAtPoint(layout, 'mail', 261, 200), null)
    assert.equal(dropAtPoint(layout, 'mail', 100, 99), null)
  })
})

describe('tabBarStore via /me/preferences', () => {
  let server: ViteDevServer
  let prefs: typeof import('../src/stores/preferences')['usePrefs']
  let store: typeof import('../src/app/tabBarStore')
  const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')

  /** What the server holds, and whether its GET answers. */
  let stored: Record<string, unknown> = {}
  let online = true
  const puts: Array<Record<string, unknown>> = []
  const onScreen = () => normalizeTabBarLayout(prefs.getState().prefs.tabBarLayout).tabs

  const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0)) }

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
    mock.method(client.api, 'getPreferences', async () => {
      if (!online) throw new Error('offline')
      return structuredClone(stored)
    })
    mock.method(client.api, 'putPreferences', async (p: Record<string, unknown>) => {
      puts.push(structuredClone(p))
      stored = structuredClone(p)
      return { ok: true }
    })
    prefs = (await server.ssrLoadModule('/src/stores/preferences.ts')).usePrefs
    store = await server.ssrLoadModule('/src/app/tabBarStore.ts')
  })

  after(async () => {
    mock.restoreAll()
    await server?.close()
    if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })

  it('writes nothing before the account\'s preferences are read, then only its own list', async () => {
    online = false
    await assert.rejects(prefs.getState().reload())
    assert.equal(store.updateTabBarLayout(placeTab(phone(), 'mail', null)), false)
    await settle()
    assert.equal(puts.length, 0)

    online = true
    stored = { 'notify.push': true, tabBarLayout: { v: 1, tabs: ['boards', 'holograms'], labels: 'hidden' } }
    await prefs.getState().reload()
    assert.equal(store.updateTabBarLayout(placeTab(phone(), 'mail', null)), true)
    assert.deepEqual(onScreen(), ['boards', 'mail', 'holograms'], 'on screen at once')
    await settle()
    assert.equal(puts.length, 1)
    assert.deepEqual(stored, { 'notify.push': true, tabBarLayout: { v: 1, tabs: ['boards', 'mail', 'holograms'], labels: 'hidden' } })
  })

  it('applies a change to the list the server holds by then, not to the one on screen', async () => {
    stored = { tabBarLayout: { v: 1, tabs: ['boards'] } }
    await prefs.getState().reload()
    // Another device made Docs a tab meanwhile.
    stored = { tabBarLayout: { v: 1, tabs: ['boards', 'docs'] } }
    assert.equal(store.updateTabBarLayout(placeTab(phone(), 'mail', null)), true)
    assert.deepEqual(onScreen(), ['boards', 'mail'])
    await settle()
    assert.deepEqual(stored.tabBarLayout, { v: 1, tabs: ['boards', 'docs', 'mail'] })
    assert.deepEqual(onScreen(), ['boards', 'docs', 'mail'])
  })

  it('shows what this device showed last until the account\'s preferences arrive', () => {
    store.keepShownTabBar('ann', { v: 1, tabs: ['boards', 'mail'] })
    assert.deepEqual(store.shownTabBarLayout('ann', false, undefined).tabs, ['boards', 'mail'])
    assert.deepEqual(store.shownTabBarLayout('ben', false, undefined), DEFAULT_TAB_BAR_LAYOUT, 'another account on this device')
    assert.deepEqual(store.shownTabBarLayout('ann', true, { v: 1, tabs: ['docs'] }).tabs, ['docs'], 'the account\'s list once it is read')
    assert.deepEqual(store.shownTabBarLayout('ann', true, undefined), DEFAULT_TAB_BAR_LAYOUT, 'an account without a list')
  })
})
