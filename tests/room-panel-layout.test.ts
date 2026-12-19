/**
 * The desktop room panel remembers its docked open state per person and
 * workspace in localStorage, while below 1280px it stays hidden until opened
 * on demand as a session-only popup.
 */
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer, type ViteDevServer } from 'vite'

let server: ViteDevServer
let auth: typeof import('../src/stores/auth')['useAuth']
let layout: typeof import('../src/app/panel/layout')
const storage = new Map<string, string>()
const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
const windowDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'window')
let dockedMatch = true

before(async () => {
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  } })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: {
    matchMedia: (query: string) => ({
      matches: query === '(min-width: 1280px)' ? dockedMatch : false,
      addEventListener() {},
      removeEventListener() {},
    }),
  } })
  server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL('..', import.meta.url)),
    resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
    server: { middlewareMode: true, watch: null },
    appType: 'custom',
  })
  auth = (await server.ssrLoadModule('/src/stores/auth.ts')).useAuth
  auth.setState({ user: { id: 'u1' } as never, activeCompanyId: 'w1' })
  storage.set('nx.roomPanel:u1:w1', JSON.stringify({ open: true, tab: 'members' }))
  layout = await server.ssrLoadModule('/src/app/panel/layout.ts')
})

after(async () => {
  await server?.close()
  if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor)
  else Reflect.deleteProperty(globalThis, 'localStorage')
  if (windowDescriptor) Object.defineProperty(globalThis, 'window', windowDescriptor)
  else Reflect.deleteProperty(globalThis, 'window')
})

test('hides a persisted open panel below 1280px and restores it when docked again', () => {
  const s = layout.useRoomPanel.getState()
  assert.equal(s.open, true)
  assert.equal(s.popup, false)
  assert.equal(s.tab, 'members')
  assert.equal(layout.roomPanelOpen(s, true), true)
  assert.equal(layout.roomPanelOpen(s, false), false)

  dockedMatch = false
  assert.equal(layout.isPanelDocked(), false)
  dockedMatch = true
  assert.equal(layout.isPanelDocked(), true)
})

test('opening and closing the narrow popup does not overwrite the persisted docked state', () => {
  layout.setRoomPanel({ open: false, tab: 'routines' })
  const beforeWrite = storage.get('nx.roomPanel:u1:w1')

  layout.setRoomPopup(true)
  assert.equal(layout.roomPanelOpen(layout.useRoomPanel.getState(), false), true)
  assert.equal(layout.roomPanelOpen(layout.useRoomPanel.getState(), true), false)
  assert.equal(storage.get('nx.roomPanel:u1:w1'), beforeWrite)

  layout.setRoomPopup(false)
  assert.equal(layout.roomPanelOpen(layout.useRoomPanel.getState(), false), false)
  assert.equal(storage.get('nx.roomPanel:u1:w1'), beforeWrite)
})

test('docking an open narrow popup promotes it once and leaves it hidden on the next shrink', () => {
  layout.setRoomPanel({ open: false })
  layout.dockRoomPopup()
  assert.equal(layout.useRoomPanel.getState().open, false)

  layout.setRoomPopup(true)
  layout.dockRoomPopup()
  const afterDock = layout.useRoomPanel.getState()
  assert.equal(afterDock.open, true)
  assert.equal(afterDock.popup, false)
  assert.equal(layout.roomPanelOpen(afterDock, true), true)
  assert.equal(layout.roomPanelOpen(afterDock, false), false)
  assert.deepEqual(JSON.parse(storage.get('nx.roomPanel:u1:w1') ?? 'null'), { open: true, tab: 'routines' })
})

test('switching workspace clears any open narrow popup and reads the new owner layout', () => {
  storage.set('nx.roomPanel:u1:w2', JSON.stringify({ open: false, tab: 'members' }))
  layout.setRoomPopup(true)
  auth.setState({ activeCompanyId: 'w2' })
  const s = layout.useRoomPanel.getState()
  assert.equal(s.owner, 'u1:w2')
  assert.equal(s.popup, false)
  assert.equal(s.open, false)
  assert.equal(s.tab, 'members')
})
