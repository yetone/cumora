import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { slotPosition } from '../src/lib/board-position'
import { dropLine, dropSlot, nearest, nudgeTarget } from '../src/next/sections/boards/model'

const cards = [{ start: 4, end: 64 }, { start: 72, end: 132 }, { start: 140, end: 200 }]

describe('drop slot', () => {
  it('counts the cards whose middle is above the pointer', () => {
    assert.equal(dropSlot(cards, 0), 0)
    assert.equal(dropSlot(cards, 33), 0)
    assert.equal(dropSlot(cards, 35), 1)
    assert.equal(dropSlot(cards, 150), 2)
    assert.equal(dropSlot(cards, 999), 3)
    assert.equal(dropSlot([], 50), 0)
  })

  it('draws the line in the gap before the slot, or after the last card', () => {
    assert.equal(dropLine(cards, 0, 8), 0)
    assert.equal(dropLine(cards, 1, 8), 68)
    assert.equal(dropLine(cards, 3, 8), 204)
    assert.equal(dropLine([], 0, 8), 4)
  })

  it('picks the column under the pointer, else the nearest one', () => {
    const cols = [{ start: 0, end: 256 }, { start: 268, end: 524 }]
    assert.equal(nearest(cols, 100), 0)
    assert.equal(nearest(cols, 262), 0)
    assert.equal(nearest(cols, 300), 1)
    assert.equal(nearest(cols, 900), 1)
    assert.equal(nearest([], 10), -1)
  })
})

describe('keyboard moves', () => {
  const ids = ['todo', 'doing', 'done']
  const counts = { todo: 3, doing: 1, done: 0 }
  it('steps within the column and stops at its ends', () => {
    assert.deepEqual(nudgeTarget(ids, counts, 'todo', 1, 0, -1), { to: 'todo', index: 0 })
    assert.equal(nudgeTarget(ids, counts, 'todo', 0, 0, -1), null)
    assert.equal(nudgeTarget(ids, counts, 'todo', 2, 0, 1), null)
  })
  it('goes to the end of the next column, and nowhere past the last', () => {
    assert.deepEqual(nudgeTarget(ids, counts, 'todo', 0, 1, 0), { to: 'doing', index: 1 })
    assert.deepEqual(nudgeTarget(ids, counts, 'doing', 0, 1, 0), { to: 'done', index: 0 })
    assert.equal(nudgeTarget(ids, counts, 'done', 0, 1, 0), null)
    assert.equal(nudgeTarget(ids, counts, 'todo', 0, -1, 0), null)
  })
})

describe('column position', () => {
  const cols = [{ position: 1000 }, { position: 2000 }, { position: 3000 }]
  it('takes the midpoint of its new neighbours, or steps past an end', () => {
    assert.equal(slotPosition(cols, 1), 1500)
    assert.equal(slotPosition(cols, 0), 0)
    assert.equal(slotPosition(cols, 3), 4000)
    assert.equal(slotPosition(cols, 9), 4000)
    assert.equal(slotPosition([], 0), 1000)
  })
})
