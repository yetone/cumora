/**
 * Which screens keep the chat list beside the room, and what a room opened
 * there does to the history. Sizes are CSS pixels: a display's pixels divided
 * by its density (420 dpi is 2.625, 360 dpi 2.25).
 */
import assert from 'node:assert/strict'
import { beforeEach, describe, it } from 'node:test'
import { fire, loc, reset, win } from './fake-history'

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

  const depth = () => (history.state as { nxDepth: number }).nxDepth

  beforeEach(() => reset(['/', { nxDepth: 0 }]))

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

  it('closes the sheet and panel of the open room when it is picked again', () => {
    unfolded()
    navigate('/c/a')
    navigate('/c/a?room=1')
    thread()
    navigate('/c/a')
    assert.equal(url(), '/c/a')
    assert.equal(depth(), 1)
    history.back()
    assert.equal(url(), '/')
  })

  it('leaves a room for a tab without keeping the room’s entry or a second one of the list', () => {
    unfolded()
    navigate('/c/a')
    thread()
    navigate('/boards', { replace: true })
    assert.deepEqual([url(), depth()], ['/boards', 0])

    reset(['/', { nxDepth: 0 }])
    navigate('/c/a')
    navigate('/', { replace: true })
    assert.deepEqual([url(), depth()], ['/', 0])
  })

  it('returns to the room from a meeting started in the room’s sheet', () => {
    unfolded()
    navigate('/c/a')
    navigate('/c/a?room=1')
    navigate('/convene?conversation=a', { replace: true })
    assert.deepEqual([url(), depth()], ['/convene?conversation=a', 2])
    history.back()
    assert.equal(url(), '/c/a')
  })

  it('stacks the open room picked again in one column', () => {
    folded()
    navigate('/c/a')
    thread()
    navigate('/c/a')
    assert.equal(depth(), 3)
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
