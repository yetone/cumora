/**
 * Rail section ordering, hiding, active-section fallback, and per-user
 * preferences persistence through the real prefs store and writer.
 */
import assert from 'node:assert/strict'
import { after, before, describe, it, mock } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer, type ViteDevServer } from 'vite'
import {
  DEFAULT_RAIL_LAYOUT, DEFAULT_RAIL_ORDER, fullRailOrder, hideRailSection, isRailCustomized,
  moveRailSection, nextSectionAfterHide, normalizeRailLayout, partitionRailSections,
  placeRailSection, RAIL_PREF_KEY, railDropSide, resetRailLayout, serializeRailLayout,
  showAllRailSections, showRailSection, type RailSection,
} from '../src/app/railLayout'

describe('railLayout model', () => {
  it('normalizes missing, corrupt, duplicate, and unknown values safely', () => {
    assert.deepEqual(normalizeRailLayout(null), DEFAULT_RAIL_LAYOUT)
    assert.deepEqual(normalizeRailLayout('bad'), DEFAULT_RAIL_LAYOUT)
    assert.deepEqual(normalizeRailLayout([]), DEFAULT_RAIL_LAYOUT)
    assert.deepEqual(
      normalizeRailLayout({
        v: 1,
        order: ['mail', 'unknown', 'mail', 42, 'docs'],
        hidden: ['boards', 'ghost', 'boards'],
      }),
      { order: ['mail', 'docs'], hidden: ['boards'] },
    )
  })

  it('appends sections missing from a stored order in default order and drops removed sections', () => {
    const layout = normalizeRailLayout({ order: ['docs', 'agents', 'mail'], hidden: ['agents'] })
    assert.deepEqual(layout.hidden, [])
    assert.deepEqual(fullRailOrder(layout), [
      'docs',
      'mail',
      'chats',
      'whispers',
      'shipping',
      'observability',
      'boards',
      'calendar',
    ])
  })

  it('allows hiding, unhiding, and reordering every rail section', () => {
    for (const section of DEFAULT_RAIL_ORDER) {
      const hidden = hideRailSection(section)(DEFAULT_RAIL_LAYOUT)
      const split = partitionRailSections(DEFAULT_RAIL_ORDER, hidden)
      assert.ok(!split.visible.includes(section), `${section} should hide`)
      assert.deepEqual(split.hidden, [section])
      assert.equal(isRailCustomized(DEFAULT_RAIL_ORDER, hidden), true)

      const restored = showRailSection(section)(hidden)
      assert.ok(partitionRailSections(DEFAULT_RAIL_ORDER, restored).visible.includes(section))
      assert.equal(isRailCustomized(DEFAULT_RAIL_ORDER, restored), false)

      const dir = section === DEFAULT_RAIL_ORDER[0] ? 1 : -1
      const moved = moveRailSection(DEFAULT_RAIL_ORDER, section, dir)(DEFAULT_RAIL_LAYOUT)
      assert.equal(isRailCustomized(DEFAULT_RAIL_ORDER, moved), true)
    }
  })

  it('moves one visible slot past hidden and unavailable sections while keeping their positions', () => {
    // Non-owner without devtools: whispers and observability are unavailable.
    const available: RailSection[] = ['chats', 'mail', 'shipping', 'boards', 'calendar', 'docs']
    let layout = hideRailSection('shipping')(DEFAULT_RAIL_LAYOUT)
    assert.deepEqual(partitionRailSections(available, layout).visible, [
      'chats', 'mail', 'boards', 'calendar', 'docs',
    ])

    // Moving boards up steps directly above mail (past hidden shipping and unavailable whispers/observability).
    layout = moveRailSection(available, 'boards', -1)(layout)
    assert.deepEqual(partitionRailSections(available, layout).visible, [
      'chats', 'boards', 'mail', 'calendar', 'docs',
    ])
    // Hidden shipping and unavailable sections remain in full order.
    assert.ok(fullRailOrder(layout).includes('whispers'))
    assert.ok(fullRailOrder(layout).includes('observability'))
    assert.deepEqual(partitionRailSections(available, layout).hidden, ['shipping'])

    // Moving boards back down restores the original visible order relative to mail.
    layout = moveRailSection(available, 'boards', 1)(layout)
    assert.deepEqual(partitionRailSections(available, layout).visible, [
      'chats', 'mail', 'boards', 'calendar', 'docs',
    ])

    // Unhiding shipping brings it back at its remembered slot between mail and boards.
    layout = showRailSection('shipping')(layout)
    assert.deepEqual(partitionRailSections(available, layout).visible, [
      'chats', 'mail', 'shipping', 'boards', 'calendar', 'docs',
    ])
  })

  it('places sections before or after a target and suppresses no-op drop indicators', () => {
    const visible: RailSection[] = ['chats', 'mail', 'boards', 'docs']
    assert.equal(railDropSide(visible, 'mail', 'mail', 'before'), null)
    assert.equal(railDropSide(visible, 'chats', 'mail', 'before'), null)
    assert.equal(railDropSide(visible, 'mail', 'chats', 'after'), null)
    assert.equal(railDropSide(visible, 'docs', 'chats', 'before'), 'before')
    assert.equal(railDropSide(visible, 'chats', 'docs', 'after'), 'after')

    const placed = placeRailSection('docs', 'chats', 'before')(DEFAULT_RAIL_LAYOUT)
    assert.deepEqual(partitionRailSections(visible, placed).visible, ['docs', 'chats', 'mail', 'boards'])

    const movedEnd = placeRailSection('docs', 'boards', 'after')(placed)
    assert.deepEqual(partitionRailSections(visible, movedEnd).visible, ['chats', 'mail', 'boards', 'docs'])
  })

  it('navigates to the first remaining visible section only when hiding the active section', () => {
    const available: RailSection[] = ['chats', 'mail', 'boards']
    assert.equal(nextSectionAfterHide(available, DEFAULT_RAIL_LAYOUT, 'mail', 'mail'), 'chats')
    assert.equal(nextSectionAfterHide(available, DEFAULT_RAIL_LAYOUT, 'chats', 'chats'), 'mail')
    assert.equal(nextSectionAfterHide(available, DEFAULT_RAIL_LAYOUT, 'boards', 'mail'), null)
    assert.equal(nextSectionAfterHide(available, DEFAULT_RAIL_LAYOUT, 'chats', 'convene'), null)

    // Hiding the last remaining visible section leaves null so the screen stays put.
    const onlyMail = hideRailSection('boards')(hideRailSection('chats')(DEFAULT_RAIL_LAYOUT))
    assert.equal(nextSectionAfterHide(available, onlyMail, 'mail', 'mail'), null)
  })

  it('restores available hidden sections with showAll and resets order and hidden items with reset', () => {
    const available: RailSection[] = ['chats', 'mail', 'boards']
    let layout = hideRailSection('whispers')(hideRailSection('mail')(DEFAULT_RAIL_LAYOUT))
    layout = placeRailSection('boards', 'chats', 'before')(layout)

    const shownAll = showAllRailSections(available)(layout)
    assert.deepEqual(partitionRailSections(available, shownAll).hidden, [])
    // Unavailable section's hidden state stays intact for workspaces where it is shown.
    assert.deepEqual(shownAll.hidden, ['whispers'])
    assert.equal(isRailCustomized(available, shownAll), true)

    const reset = resetRailLayout()(shownAll)
    assert.deepEqual(reset, DEFAULT_RAIL_LAYOUT)
    assert.equal(isRailCustomized(DEFAULT_RAIL_ORDER, reset), false)
  })
})

describe('railStore persistence via /me/preferences', () => {
  let server: ViteDevServer
  let api: typeof import('../src/api/client')['api']
  let prefsStore: typeof import('../src/stores/preferences')['usePrefs']
  let railStore: typeof import('../src/app/railStore')
  let i18n: typeof import('../src/lib/i18n')
  let router: typeof import('../src/app/router')
  let meAvatar: typeof import('../src/app/MeAvatar')
  let SettingsButtonComponent: typeof import('../src/app/Rail')['SettingsButton']
  const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const locationDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'location')
  const historyDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'history')
  const loc = { pathname: '/', search: '' }
  const setLoc = (url: string) => {
    const [p, q] = url.split('?')
    loc.pathname = p
    loc.search = q ? `?${q}` : ''
  }

  let stored: Record<string, unknown> = {}
  let failGet = false
  let failPut = false
  const puts: Array<Record<string, unknown>> = []

  const settle = async () => { for (let i = 0; i < 30; i++) await new Promise((r) => setTimeout(r, 0)) }

  before(async () => {
    const storage = new Map<string, string>([['cumora.locale', 'en']])
    const localStorageStub = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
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
    const client = await server.ssrLoadModule('/src/api/client.ts')
    api = client.api
    mock.method(client.ws, 'reconnect', () => {})
    mock.method(api, 'getPreferences', async () => {
      if (failGet) throw new Error('offline')
      return structuredClone(stored)
    })
    mock.method(api, 'putPreferences', async (p: Record<string, unknown>) => {
      if (failPut) throw new Error('save failed')
      puts.push(structuredClone(p))
      stored = structuredClone(p)
      return { ok: true }
    })
    mock.method(api, 'getAllAutonomy', async () => [])
    prefsStore = (await server.ssrLoadModule('/src/stores/preferences.ts')).usePrefs
    railStore = await server.ssrLoadModule('/src/app/railStore.ts')
    i18n = await server.ssrLoadModule('/src/lib/i18n.ts')
    router = await server.ssrLoadModule('/src/app/router.ts')
    meAvatar = await server.ssrLoadModule('/src/app/MeAvatar.tsx')
    SettingsButtonComponent = (await server.ssrLoadModule('/src/app/Rail.tsx')).SettingsButton
  })

  after(async () => {
    mock.restoreAll()
    await server?.close()
    const restore = (name: string, desc: PropertyDescriptor | undefined) => {
      if (desc) Object.defineProperty(globalThis, name, desc)
      else Reflect.deleteProperty(globalThis, name)
    }
    restore('localStorage', storageDescriptor)
    restore('window', windowDescriptor)
    restore('location', locationDescriptor)
    restore('history', historyDescriptor)
  })

  it('stays read-only until preferences load, then persists without clobbering other keys', async () => {
    failGet = true
    stored = {
      'notify.push': true,
      chatLayout: { w1: { v: 1, categories: [] } },
      futureKey: [1, 2],
    }
    await prefsStore.getState().load()
    assert.equal(prefsStore.getState().loaded, false)
    assert.equal(railStore.updateRailLayout(hideRailSection('docs')), false)
    await settle()
    assert.equal(puts.length, 0)

    failGet = false
    await prefsStore.getState().load()
    assert.equal(prefsStore.getState().loaded, true)

    // Two consecutive edits serialize cleanly and survive a fresh reload.
    assert.equal(railStore.updateRailLayout(moveRailSection(DEFAULT_RAIL_ORDER, 'mail', -1)), true)
    assert.equal(railStore.updateRailLayout(hideRailSection('docs')), true)
    await settle()

    assert.equal(puts.length, 2)
    assert.equal(stored['notify.push'], true)
    assert.deepEqual(stored.chatLayout, { w1: { v: 1, categories: [] } })
    assert.deepEqual(stored.futureKey, [1, 2])

    // Simulate restart by clearing in-memory prefs and reloading from the server.
    prefsStore.setState({ prefs: {} })
    await prefsStore.getState().reload()
    const reloaded = normalizeRailLayout(prefsStore.getState().prefs[RAIL_PREF_KEY])
    assert.equal(reloaded.order[0], 'mail')
    assert.equal(reloaded.order[1], 'chats')
    assert.deepEqual(reloaded.hidden, ['docs'])
  })

  it('rolls back local state from the server copy when a save fails', async () => {
    const baseline = serializeRailLayout({ order: ['mail', 'chats'], hidden: ['boards'] })
    stored = { [RAIL_PREF_KEY]: baseline }
    await prefsStore.getState().reload()

    failPut = true
    assert.equal(railStore.updateRailLayout(hideRailSection('calendar')), true)
    await settle()
    failPut = false

    const afterRollback = normalizeRailLayout(prefsStore.getState().prefs[RAIL_PREF_KEY])
    assert.deepEqual(afterRollback.hidden, ['boards'])
    assert.deepEqual(afterRollback.order, ['mail', 'chats'])
  })

  it('renders the rail Settings gear button with localized labels, active state, and default profile target', () => {
    setLoc('/c/room-1?peek=thread%3Am1')
    assert.equal(router.isSettingsOpen(router.getRoute()), false)
    assert.equal(i18n.translate('en', 'nav.me'), 'Settings')
    assert.equal(i18n.translate('ko', 'nav.me'), '설정')
    assert.equal(i18n.translate('zh-CN', 'nav.me'), '设置')

    const idleHtml = renderToStaticMarkup(createElement(SettingsButtonComponent, { active: false }))
    assert.match(idleHtml, /class="nx-rail__item"/)
    assert.match(idleHtml, /aria-label="Settings"/)
    assert.match(idleHtml, /aria-haspopup="dialog"/)
    assert.doesNotMatch(idleHtml, /aria-current="page"/)

    const activeHtml = renderToStaticMarkup(createElement(SettingsButtonComponent, { active: true }))
    assert.match(activeHtml, /aria-label="Settings"/)
    assert.match(activeHtml, /aria-current="page"/)

    // Default openSettings() opens the first Settings group ('profile') over the current route.
    meAvatar.openSettings()
    assert.equal(loc.pathname, '/c/room-1')
    assert.equal(new URLSearchParams(loc.search).get(router.ME_SHEET), 'profile')
    assert.equal(new URLSearchParams(loc.search).get('peek'), 'thread:m1')
    assert.equal(router.isSettingsOpen(router.getRoute()), true)
  })
})
