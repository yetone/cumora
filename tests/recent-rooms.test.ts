/**
 * The recent rooms panel and the ⌘K palette's Recent group order rooms by when
 * this device opened them; a wrong order or a stale id shows the wrong room.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { RECENT_MAX, recentFirst, recentOrder, settlesOpen, visit } from '../src/next/chat/recent'

const rooms = ['a', 'b', 'c', 'd'].map((id) => ({ id }))

describe('recent rooms', () => {
  it('puts the room just opened first, once, and forgets the oldest past the limit', () => {
    assert.deepEqual(visit(['a', 'b', 'c'], 'c'), ['c', 'a', 'b'])
    assert.deepEqual(visit(['a'], 'a'), ['a'])
    const full = Array.from({ length: RECENT_MAX }, (_, i) => `r${i}`)
    const next = visit(full, 'new')
    assert.equal(next.length, RECENT_MAX)
    assert.equal(next[0], 'new')
    assert.ok(!next.includes(`r${RECENT_MAX - 1}`))
  })

  it('lists opened rooms newest first, without the room on screen or rooms gone from the list', () => {
    const ids = ['c', 'gone', 'a', 'b']
    assert.deepEqual(recentOrder(ids, rooms, 'a').map((c) => c.id), ['c', 'b'])
    assert.deepEqual(recentOrder([], rooms, null), [])
  })

  it('fills the palette with the other rooms after the recent ones, in their own order', () => {
    assert.deepEqual(recentFirst(['c', 'a'], rooms, 'b').map((c) => c.id), ['c', 'a', 'd'])
  })

  it('opens the panel past a third of its width or on a flick, and closes it the same way', () => {
    assert.equal(settlesOpen(false, 0.2, 0), false)
    assert.equal(settlesOpen(false, 0.4, 0), true)
    assert.equal(settlesOpen(false, 0.1, -900), true)
    assert.equal(settlesOpen(true, 0.9, 0), true)
    assert.equal(settlesOpen(true, 0.5, 0), false)
    assert.equal(settlesOpen(true, 0.95, 900), false)
  })
})
