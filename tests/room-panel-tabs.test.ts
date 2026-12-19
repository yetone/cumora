/**
 * The room panel's tabs follow the room's kind. A DM that grew a Members tab,
 * or a channel that lost it, still renders a plausible panel.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { shownTab, tabsOf } from '../src/app/panel/tabs'

describe('room panel tabs', () => {
  it('gives a DM no Members tab', () => {
    assert.ok(!tabsOf('direct').includes('members'))
  })

  it('puts Members last in every channel, after the tabs a DM shows in the same order', () => {
    for (const kind of ['group', 'email', 'whisper'] as const) {
      assert.deepEqual(tabsOf(kind), [...tabsOf('direct'), 'members'])
    }
  })

  it('shows Routines in a DM for a stored Members tab, and Members again in a channel', () => {
    assert.equal(shownTab('direct', 'members'), 'routines')
    assert.equal(shownTab('group', 'members'), 'members')
  })
})
