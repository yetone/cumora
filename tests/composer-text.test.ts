/**
 * The composer opens its mention picker and its command list from what is
 * typed before the caret, and inserts the pick into the draft. A wrong
 * boundary opens the picker inside an email address, or never after a chip.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mentionAt, mentionTrigger, slashAt, slashMatches, withMention } from '../src/next/chat/composerText'
import { mentionPicks, pickIndex, pickKey } from '../src/next/chat/mentionPicks'
import type { Participant } from '../src/types'

describe('mention detection', () => {
  it('opens at the start, after a space and right after another chip', () => {
    assert.deepEqual(mentionAt('@ir', 3), { start: 0, query: 'ir' })
    assert.deepEqual(mentionAt('hi @', 4), { start: 3, query: '' })
    assert.deepEqual(mentionAt('@iris@br', 8), { start: 5, query: 'br' })
  })

  it('stays closed inside a word, after a space in the query, or past 30 characters', () => {
    assert.equal(mentionAt('mail@acme', 9), null)
    assert.equal(mentionAt('@iris hi', 8), null)
    assert.equal(mentionAt(`@${'x'.repeat(31)}`, 32), null)
    assert.equal(mentionAt('no at', 5), null)
  })

  it('replaces the typed query with the id and a space, separating it from a chip', () => {
    assert.equal(withMention('hey @ir', { start: 4, query: 'ir' }, 'iris'), 'hey @iris ')
    assert.equal(withMention('@iris@br more', { start: 5, query: 'br' }, 'bram'), '@iris @bram  more')
    assert.equal(withMention('@a', { start: 0, query: 'a' }, 'all'), '@all ')
  })

  it('types a space before the + menu\'s @ when the caret ends a word', () => {
    assert.equal(mentionTrigger('hello', 5), ' @')
    assert.equal(mentionTrigger('hello ', 6), '@')
    assert.equal(mentionTrigger('', 0), '@')
  })
})

describe('slash commands', () => {
  it('reads a command only from the start of the draft, up to the caret', () => {
    assert.equal(slashAt('/po', 3), 'po')
    assert.equal(slashAt('/', 1), '')
    assert.equal(slashAt('/poll now', 9), null)
    assert.equal(slashAt('/po', 0), null)
    assert.equal(slashAt('a /poll', 7), null)
  })

  it('finds /poll by its name or a keyword in any of the app\'s languages', () => {
    for (const q of ['', 'p', 'poll', 'vo', '投', '투표']) assert.deepEqual(slashMatches(q).map((c) => c.id), ['poll'], q)
    assert.deepEqual(slashMatches('x'), [])
  })
})

describe('mention picks', () => {
  const p = (id: string, patch: Partial<Participant> = {}): Participant => ({ id, name: id.toUpperCase(), kind: 'agent', status: 'avail', initial: id[0], avatarBg: '#000', ...patch })
  const byId = Object.fromEntries([p('me'), p('iris'), p('bram'), p('nova'), p('gone', { departedAt: '2026-01-01' }), p('all')].map((x) => [x.id, x]))

  it('offers @all, then the room, then people outside it, never me or the departed', () => {
    const picks = mentionPicks(byId, { kind: 'group', members: ['me', 'iris', 'bram', 'all'] }, 'me', '')
    assert.deepEqual(picks.map(pickKey), ['@all', 'iris', 'bram', 'nova'])
    const nova = picks[3]
    assert.ok(nova.kind === 'p' && nova.outside, 'someone outside the room is marked so')
  })

  it('keeps an email room to its members', () => {
    assert.deepEqual(mentionPicks(byId, { kind: 'email', members: ['me', 'iris'] }, 'me', '').map(pickKey), ['iris'])
  })

  it('keeps the highlight on the pick, not the row number', () => {
    const picks = mentionPicks(byId, { kind: 'group', members: ['me', 'iris', 'bram'] }, 'me', '')
    assert.equal(pickIndex(picks, 'bram'), 2)
    assert.equal(pickIndex(picks, 'left'), -1)
    assert.equal(pickIndex(picks, null), 0)
  })
})
