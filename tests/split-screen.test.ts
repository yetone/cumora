/**
 * Which screens keep the chat list beside the room, and what a room opened
 * there does to the history. Sizes are CSS pixels: a display's pixels divided
 * by its density (420 dpi is 2.625, 360 dpi 2.25).
 */
import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'

const loc = { pathname: '/', search: '' }
let entries: Array<{ url: string; state: unknown }> = []
let index = 0
const listeners: Record<string, Array<() => void>> = {}
const fire = (type: string) => { for (const cb of listeners[type] ?? []) cb() }
const setUrl = (url: string) => {
  const [p, q] = url.split('?')
  loc.pathname = p
  loc.search = q ? `?${q}` : ''
}
const move = (n: number) => {
  index = Math.max(0, Math.min(entries.length - 1, index + n))
  setUrl(entries[index].url)
  fire('popstate')
}
const win = {
  innerWidth: 0,
  screen: { width: 0, height: 0 },
  addEventListener(type: string, cb: () => void) { (listeners[type] ??= []).push(cb) },
  removeEventListener(type: string, cb: () => void) { listeners[type] = (listeners[type] ?? []).filter((x) => x !== cb) },
  dispatchEvent() { return true },
}
const g = globalThis as Record<string, unknown>
g.window = win
g.document = { addEventListener() {}, visibilityState: 'visible' }
g.location = loc
g.history = {
  get state() { return entries[index].state },
  pushState(s: unknown, _t: string, url: string) {
    entries = [...entries.slice(0, index + 1), { url, state: s }]
    index += 1
    setUrl(url)
  },
  replaceState(s: unknown, _t: string, url: string) {
    entries[index] = { url, state: s }
    setUrl(url)
  },
  back() { move(-1) },
  go(n: number) { move(n) },
}
g.Event = class { constructor(public type: string) {} }

const { getRoute, navigate, openPeek, parseRoute, swapsRoom } = await import('../src/app/router')
const { fitsSplit } = await import('../src/app/splitScreen')
const { tabBarLimit } = await import('../src/app/tabBarLayout')

/** A full-screen window on a display of this size, upright and on its side. */
const bothWays = (short: number, long: number) => [fitsSplit(short, short), fitsSplit(long, short)]

describe('fitsSplit', () => {
  it('splits an unfolded foldable upright and on its side', () => {
    assert.deepEqual(bothWays(704, 933), [true, true]) // 1848 x 2448 at 420 dpi
    assert.deepEqual(bothWays(821, 1088), [true, true]) // the same display at 360 dpi
    assert.deepEqual(bothWays(750, 832), [true, true]) // 1968 x 2184 at 420 dpi
  })

  it('keeps a phone and a folded cover screen in one column, on their side too', () => {
    assert.deepEqual(bothWays(390, 844), [false, false])
    assert.deepEqual(bothWays(411, 960), [false, false]) // 1080 x 2520 at 420 dpi
    assert.deepEqual(bothWays(475, 751), [false, false]) // 1248 x 1972 at 420 dpi
    assert.deepEqual(bothWays(555, 876), [false, false]) // the same display at 360 dpi
  })

  it('keeps a window that shares a large screen in one column while it is narrow', () => {
    assert.equal(fitsSplit(540, 821), false)
    assert.equal(fitsSplit(600, 821), true)
  })
})

describe('a split screen', () => {
  it('shows three tabs under the chat list, whatever the width', () => {
    assert.equal(tabBarLimit(false, true), 3)
    assert.equal(tabBarLimit(true, true), 3)
  })

  it('swaps the room beside the list, and stacks every other move', () => {
    const at = (path: string) => parseRoute(path, '')
    assert.equal(swapsRoom(at('/c/a'), at('/c/b'), true), true)
    // A phone and a desktop push, so Back returns to the room before.
    assert.equal(swapsRoom(at('/c/a'), at('/c/b'), false), false)
    // From the list, so Back returns to it.
    assert.equal(swapsRoom(at('/'), at('/c/b'), true), false)
    // The room's own entries: its sheet and its panel.
    assert.equal(swapsRoom(at('/c/a'), parseRoute('/c/a', 'room=1'), true), false)
    assert.equal(swapsRoom(at('/c/a'), at('/mail/b'), true), false)
  })
})

describe('Back after a room opens another', () => {
  const url = () => loc.pathname + loc.search
  /** A window this wide on a display of this size. */
  const screen = (width: number, w: number, h: number) => {
    win.innerWidth = width
    win.screen = { width: w, height: h }
    fire('resize')
  }
  const unfolded = () => screen(700, 821, 1088)
  const folded = () => screen(555, 555, 876)
  const thread = () => openPeek({ kind: 'thread', id: 'm1' })

  beforeEach(() => {
    entries = [{ url: '/', state: { nxDepth: 0 } }]
    index = 0
    setUrl('/')
  })

  it('leaves for the list on a split screen', () => {
    unfolded()
    navigate('/c/a')
    navigate('/c/b')
    history.back()
    assert.equal(url(), '/')
  })

  it('leaves for the list when the room’s sheet and panel were open over it', () => {
    unfolded()
    navigate('/c/a')
    navigate('/c/a?room=1')
    thread()
    assert.equal(getRoute().stack.length, 1)
    navigate('/c/b')
    assert.equal(url(), '/c/b')
    history.back()
    assert.equal(url(), '/')
  })

  it('leaves for the list when the screen unfolded over the room’s panel', () => {
    folded()
    navigate('/c/a')
    thread()
    unfolded()
    navigate('/c/b')
    assert.equal(url(), '/c/b')
    history.back()
    assert.equal(url(), '/')
  })

  it('returns to the room before, and its panel, in one column', () => {
    folded()
    navigate('/c/a')
    thread()
    navigate('/c/b')
    history.back()
    assert.equal(getRoute().id, 'a')
    assert.equal(getRoute().stack.length, 1)
  })
})
