/**
 * The swipe-back of a pushed screen (src/mobile/useSwipeBack.ts). A touch that
 * lands while the screen still slides in, or slides back after a short swipe,
 * must not take the screen unless it turns into a sideways drag: a slide that
 * a tap stopped would leave the screen part-way across. There is no DOM in the
 * test runner, so a plain object stands in for the screen and the events carry
 * the few fields the listeners read.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { bindSwipeBack } from '../src/mobile/useSwipeBack.ts'

type Listener = (e: TouchEvent) => void

const WIDTH = 390
Object.assign(globalThis, { window: { innerWidth: WIDTH } })

function setup() {
  const listeners = new Map<string, Listener>()
  const el = {
    addEventListener: (type: string, fn: Listener) => { listeners.set(type, fn) },
    removeEventListener: (type: string) => { listeners.delete(type) },
  }
  /** What the screen was told: each offset it followed, then whether it left. */
  const told: Array<number | 'leaves' | 'stays'> = []
  const unbind = bindSwipeBack(el as unknown as HTMLElement, {
    follow: (dx) => { told.push(dx) },
    letGo: (leaves) => { told.push(leaves ? 'leaves' : 'stays') },
  })
  let time = 0
  /** Fires a touch event `after` ms; `at` is the finger, left out when it lifts. */
  const fire = (type: string, at?: { x: number; y: number }, after = 16) => {
    let claimed = false
    time += after
    const e = {
      touches: at ? [{ clientX: at.x, clientY: at.y }] : [],
      timeStamp: time,
      preventDefault: () => { claimed = true },
    }
    listeners.get(type)?.(e as unknown as TouchEvent)
    return claimed
  }
  return { fire, told, unbind, listeners }
}

describe('swipe-back', () => {
  it('a tap does not take the screen', () => {
    const t = setup()
    t.fire('touchstart', { x: 200, y: 300 })
    t.fire('touchend')
    assert.deepEqual(t.told, [])
  })

  it('a finger resting under the slop does not take it', () => {
    const t = setup()
    t.fire('touchstart', { x: 200, y: 300 })
    assert.equal(t.fire('touchmove', { x: 205, y: 304 }), false)
    t.fire('touchend')
    assert.deepEqual(t.told, [])
  })

  it('a vertical scroll stays the browser\'s, even when it turns sideways later', () => {
    const t = setup()
    t.fire('touchstart', { x: 200, y: 300 })
    assert.equal(t.fire('touchmove', { x: 203, y: 340 }), false)
    assert.equal(t.fire('touchmove', { x: 390, y: 380 }), false)
    t.fire('touchend')
    assert.deepEqual(t.told, [])
  })

  it('a sideways drag moves the screen with the finger, and never to the left', () => {
    const t = setup()
    t.fire('touchstart', { x: 50, y: 300 })
    assert.equal(t.fire('touchmove', { x: 80, y: 302 }), true)
    assert.equal(t.fire('touchmove', { x: 20, y: 302 }), true)
    assert.deepEqual(t.told, [30, 0])
  })

  it('a slow drag leaves the screen past a third of the width, and not before', () => {
    for (const [dx, end] of [[WIDTH / 3 - 1, 'stays'], [WIDTH / 3 + 1, 'leaves']] as const) {
      const t = setup()
      t.fire('touchstart', { x: 50, y: 300 })
      t.fire('touchmove', { x: 50 + dx, y: 300 }, 1000)
      t.fire('touchend')
      assert.deepEqual(t.told, [dx, end])
    }
  })

  it('a short flick leaves it', () => {
    const t = setup()
    t.fire('touchstart', { x: 50, y: 300 })
    t.fire('touchmove', { x: 70, y: 300 })
    t.fire('touchend')
    assert.deepEqual(t.told, [20, 'leaves'])
  })

  it('unbinding takes every listener off', () => {
    const t = setup()
    t.unbind()
    assert.equal(t.listeners.size, 0)
  })
})
