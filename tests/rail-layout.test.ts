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
  let RailSectionListComponent: typeof import('../src/app/Rail')['RailSectionList']
  let HiddenRailToggleComponent: typeof import('../src/app/Rail')['HiddenRailToggle']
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
    const railModule = await server.ssrLoadModule('/src/app/Rail.tsx')
    RailSectionListComponent = railModule.RailSectionList
    HiddenRailToggleComponent = railModule.HiddenRailToggle
    SettingsButtonComponent = railModule.SettingsButton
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

  it('renders the rail profile avatar button and icon-only profile menu header without workspace settings', () => {
    const noop = () => {}
    const me = {
      id: 'u-1',
      kind: 'human' as const,
      name: 'Alex Rivera',
      initial: 'A',
      avatarBg: '#4f46e5',
      status: 'avail' as const,
    }

    const triggerHtml = renderToStaticMarkup(createElement(meAvatar.RailProfileButton))
    assert.match(triggerHtml, /class="nx-rail__item nx-rail__avatar"/)
    assert.match(triggerHtml, /aria-haspopup="menu"/)
    assert.match(triggerHtml, /aria-expanded="false"/)
    assert.match(triggerHtml, /nx-avatar/)

    const headerHtml = renderToStaticMarkup(createElement(meAvatar.ProfileMenuHeader, {
      me,
      email: 'alex@acme.example',
      appearance: 'dark',
      picker: 'appearance',
      settingsOpen: false,
      outdated: true,
      onTogglePicker: noop,
      onOpenSettings: noop,
    }))
    assert.match(headerHtml, /aria-label="Appearance"/)
    assert.match(headerHtml, /aria-label="Language"/)
    assert.match(headerHtml, /aria-label="Settings"/)
    assert.match(headerHtml, /aria-expanded="true"/)
    assert.match(headerHtml, /aria-haspopup="dialog"/)
    assert.match(headerHtml, /class="nx-profile-menu__alert"/)
    // Icon-only buttons: the button elements hold only SVG icons, never visible text labels.
    const buttons = [...headerHtml.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)].map((m) => m[1])
    assert.equal(buttons.length, 3)
    for (const inner of buttons) {
      assert.match(inner, /<svg\b/)
      assert.equal(inner.replace(/<[^>]+>/g, '').trim(), '')
    }

    for (const [locale, expected] of [
      ['en', { appearance: 'Appearance', language: 'Language', settings: 'Settings', signOut: 'Sign out' }],
      ['ko', { appearance: '테마', language: '언어', settings: '설정', signOut: '로그아웃' }],
      ['zh-CN', { appearance: '外观', language: '语言', settings: '设置', signOut: '退出登录' }],
    ] as const) {
      assert.equal(i18n.translate(locale, 'common.appearance'), expected.appearance)
      assert.equal(i18n.translate(locale, 'common.language'), expected.language)
      assert.equal(i18n.translate(locale, 'nav.me'), expected.settings)
      assert.equal(i18n.translate(locale, 'common.signOut'), expected.signOut)

      const t = (key: Parameters<typeof i18n.translate>[1], vars?: Record<string, string | number>) => i18n.translate(locale, key, vars)
      const defaultEntries = meAvatar.profileMenuEntries({
        picker: null,
        appearance: 'system',
        locale,
        autoLocale: true,
        detectedLocale: 'en',
        outdated: false,
        t,
        onAppearance: noop,
        onLocale: noop,
        onOpenComputers: noop,
        onSignOut: noop,
      })
      const defaultKeys = defaultEntries.flatMap((e) => (typeof e === 'object' && 'key' in e ? [e.key] : []))
      assert.deepEqual(defaultKeys, ['signout'])
      assert.equal(
        defaultEntries.find((e) => typeof e === 'object' && 'key' in e && e.key === 'signout')?.label,
        expected.signOut,
      )

      const outdatedEntries = meAvatar.profileMenuEntries({
        picker: null,
        appearance: 'system',
        locale,
        autoLocale: true,
        detectedLocale: 'en',
        outdated: true,
        t,
        onAppearance: noop,
        onLocale: noop,
        onOpenComputers: noop,
        onSignOut: noop,
      })
      const outdatedKeys = outdatedEntries.flatMap((e) => (typeof e === 'object' && 'key' in e ? [e.key] : []))
      assert.deepEqual(outdatedKeys, ['daemon-outdated', 'signout'])

      const appearanceEntries = meAvatar.profileMenuEntries({
        picker: 'appearance',
        appearance: 'dark',
        locale,
        autoLocale: true,
        detectedLocale: 'en',
        outdated: false,
        t,
        onAppearance: noop,
        onLocale: noop,
        onOpenComputers: noop,
        onSignOut: noop,
      })
      const appearanceKeys = appearanceEntries.flatMap((e) => (typeof e === 'object' && 'key' in e ? [e.key] : []))
      assert.deepEqual(appearanceKeys, ['appearance-system', 'appearance-light', 'appearance-dark', 'signout'])

      const languageEntries = meAvatar.profileMenuEntries({
        picker: 'language',
        appearance: 'system',
        locale,
        autoLocale: false,
        detectedLocale: 'en',
        outdated: false,
        t,
        onAppearance: noop,
        onLocale: noop,
        onOpenComputers: noop,
        onSignOut: noop,
      })
      const languageKeys = languageEntries.flatMap((e) => (typeof e === 'object' && 'key' in e ? [e.key] : []))
      assert.deepEqual(languageKeys, ['locale-auto', 'locale-en', 'locale-zh-CN', 'locale-ko', 'signout'])
    }
  })

  it('renders the hidden-section arrow toggle with localized labels and only shows it when sections are hidden', () => {
    setLoc('/c/room-1')
    assert.equal(i18n.translate('en', 'nav.rail.show'), 'Show')
    assert.equal(i18n.translate('ko', 'nav.rail.show'), '다시 보기')
    assert.equal(i18n.translate('zh-CN', 'nav.rail.show'), '显示')
    assert.equal(i18n.translate('en', 'nav.rail.expandHidden'), 'Expand hidden')
    assert.equal(i18n.translate('ko', 'nav.rail.expandHidden'), '숨긴 항목 펼치기')
    assert.equal(i18n.translate('zh-CN', 'nav.rail.expandHidden'), '展开隐藏项')
    assert.equal(i18n.translate('en', 'nav.rail.collapseHidden'), 'Collapse hidden')
    assert.equal(i18n.translate('ko', 'nav.rail.collapseHidden'), '숨긴 항목 접기')
    assert.equal(i18n.translate('zh-CN', 'nav.rail.collapseHidden'), '收起隐藏项')

    const collapsedToggle = renderToStaticMarkup(createElement(HiddenRailToggleComponent, {
      open: false,
      controlsId: 'rail-hidden-list',
      onToggle: () => {},
    }))
    assert.match(collapsedToggle, /class="nx-rail__item nx-rail__toggle"/)
    assert.match(collapsedToggle, /aria-label="Expand hidden"/)
    assert.match(collapsedToggle, /aria-expanded="false"/)
    assert.doesNotMatch(collapsedToggle, /aria-controls=/)

    const expandedToggle = renderToStaticMarkup(createElement(HiddenRailToggleComponent, {
      open: true,
      controlsId: 'rail-hidden-list',
      onToggle: () => {},
    }))
    assert.match(expandedToggle, /aria-label="Collapse hidden"/)
    assert.match(expandedToggle, /aria-expanded="true"/)
    assert.match(expandedToggle, /aria-controls="rail-hidden-list"/)

    const noop = () => {}

    // No hidden sections: arrow toggle must stay absent even if hiddenOpen were true.
    const noHiddenHtml = renderToStaticMarkup(createElement(RailSectionListComponent, {
      visible: ['chats', 'mail', 'boards', 'calendar', 'docs'],
      hidden: [],
      hiddenOpen: true,
      hiddenListId: 'rail-hidden-list',
      activeSection: 'chats',
      editable: true,
      onToggleHidden: noop,
      onOpenItemMenu: noop,
    }))
    assert.doesNotMatch(noHiddenHtml, /nx-rail__toggle/)
    assert.doesNotMatch(noHiddenHtml, /nx-rail__hidden/)
    assert.match(noHiddenHtml, /data-rail-section="docs"/)

    // Some sections hidden (collapsed): arrow toggle sits after the last visible icon and hidden links stay out.
    const someHiddenCollapsedHtml = renderToStaticMarkup(createElement(RailSectionListComponent, {
      visible: ['chats', 'mail', 'calendar'],
      hidden: ['boards', 'docs'],
      hiddenOpen: false,
      hiddenListId: 'rail-hidden-list',
      activeSection: 'chats',
      editable: true,
      onToggleHidden: noop,
      onOpenItemMenu: noop,
    }))
    assert.match(someHiddenCollapsedHtml, /nx-rail__toggle/)
    assert.match(someHiddenCollapsedHtml, /aria-expanded="false"/)
    assert.doesNotMatch(someHiddenCollapsedHtml, /nx-rail__hidden/)
    assert.doesNotMatch(someHiddenCollapsedHtml, /data-rail-section="boards"/)
    assert.doesNotMatch(someHiddenCollapsedHtml, /data-rail-section="docs"/)
    assert.ok(
      someHiddenCollapsedHtml.lastIndexOf('data-rail-section="calendar"') < someHiddenCollapsedHtml.indexOf('nx-rail__toggle'),
      'toggle arrow should sit after the last visible section icon',
    )

    // Some sections hidden (expanded): hidden items render below the arrow as non-draggable navigable links.
    const someHiddenExpandedHtml = renderToStaticMarkup(createElement(RailSectionListComponent, {
      visible: ['chats', 'mail', 'calendar'],
      hidden: ['boards', 'docs'],
      hiddenOpen: true,
      hiddenListId: 'rail-hidden-list',
      activeSection: 'docs',
      editable: true,
      onToggleHidden: noop,
      onOpenItemMenu: noop,
    }))
    assert.match(someHiddenExpandedHtml, /aria-expanded="true"/)
    assert.match(someHiddenExpandedHtml, /aria-controls="rail-hidden-list"/)
    assert.match(someHiddenExpandedHtml, /id="rail-hidden-list" class="nx-rail__hidden"/)
    assert.match(someHiddenExpandedHtml, /href="\/boards"[^>]*data-rail-section="boards" data-rail-hidden="true"/)
    assert.match(someHiddenExpandedHtml, /href="\/docs"[^>]*data-rail-section="docs" data-rail-hidden="true" aria-current="page"/)
    const hiddenChunk = someHiddenExpandedHtml.slice(someHiddenExpandedHtml.indexOf('id="rail-hidden-list"'))
    assert.doesNotMatch(hiddenChunk, /draggable="true"/)
    assert.ok(
      someHiddenExpandedHtml.indexOf('nx-rail__toggle') < someHiddenExpandedHtml.indexOf('id="rail-hidden-list"'),
      'expanded hidden items should open directly below the toggle arrow',
    )

    // All sections hidden: arrow toggle remains in place and expands all hidden items when toggled open.
    const allHiddenCollapsedHtml = renderToStaticMarkup(createElement(RailSectionListComponent, {
      visible: [],
      hidden: ['chats', 'mail'],
      hiddenOpen: false,
      hiddenListId: 'rail-hidden-list',
      activeSection: 'chats',
      editable: true,
      onToggleHidden: noop,
      onOpenItemMenu: noop,
    }))
    assert.match(allHiddenCollapsedHtml, /nx-rail__toggle/)
    assert.doesNotMatch(allHiddenCollapsedHtml, /data-rail-section=/)

    const allHiddenExpandedHtml = renderToStaticMarkup(createElement(RailSectionListComponent, {
      visible: [],
      hidden: ['chats', 'mail'],
      hiddenOpen: true,
      hiddenListId: 'rail-hidden-list',
      activeSection: 'mail',
      editable: true,
      onToggleHidden: noop,
      onOpenItemMenu: noop,
    }))
    assert.match(allHiddenExpandedHtml, /data-rail-section="chats" data-rail-hidden="true"/)
    assert.match(allHiddenExpandedHtml, /data-rail-section="mail" data-rail-hidden="true" aria-current="page"/)
  })
})
