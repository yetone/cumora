/**
 * Which screens keep the chat list beside the room. Sizes are CSS pixels:
 * a display's pixels divided by its density (420 dpi is 2.625, 360 dpi 2.25).
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { parseRoute, swapsRoom } from '../src/app/router'
import { fitsSplit } from '../src/app/splitScreen'
import { tabBarLimit } from '../src/app/tabBarLayout'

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
