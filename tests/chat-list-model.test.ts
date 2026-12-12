/**
 * The chat list's layout comes back from a JSON blob that other clients and
 * older versions write, and its View filters decide which rooms a person sees
 * at all; both are easy to break without any screen looking wrong.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  deleteCategory, moveRoom, normalizeLayout, pruneRooms, setCollapsed, type RoomLayout,
} from '../src/next/chat/layoutModel'
import { buildSections, matchesFilter, unreadOf, type ListFilter } from '../src/next/chat/listModel'
import type { Conversation } from '../src/types'

const room = (id: string, patch: Partial<Conversation> = {}): Conversation => ({
  id, kind: 'group', title: id, members: ['me'], lastAt: '', lastAtIso: '', preview: '', ...patch,
})

describe('layout normalization', () => {
  it('sends a room filed under a missing category to Other', () => {
    const l = normalizeLayout({
      v: 1,
      categories: [{ id: 'k1', name: 'Work', position: 1, hidden: false }],
      roomCategory: { r1: 'k1', r2: 'gone' },
      collapsed: ['k1', 'gone', 'other'],
      pinOrder: ['r3'],
    })
    assert.deepEqual(l.roomCategory, { r1: 'k1' })
    assert.deepEqual(l.collapsed, ['k1', 'other'])
    const s = buildSections([room('r1'), room('r2')], l)
    assert.deepEqual(s.groups.map((g) => [g.key, g.rooms.map((c) => c.id)]), [['k1', ['r1']], ['other', ['r2']]])
  })

  it('survives junk and keeps categories in position order', () => {
    for (const junk of [null, 'x', 42, [], { categories: 'no' }]) assert.deepEqual(normalizeLayout(junk).categories, [])
    const l = normalizeLayout({
      categories: [
        { id: 'b', name: ' Later ', position: 2 },
        { id: 'a', name: 'First', position: 1, hidden: true },
        { id: 'a', name: 'Duplicate', position: 0 },
        { id: 'c', name: '   ', position: 3 },
        { id: 7, name: 'Bad id' },
      ],
      pinOrder: ['r1', 'r1', 3, 'r2'],
    })
    assert.deepEqual(l.categories, [
      { id: 'a', name: 'First', position: 1, hidden: true },
      { id: 'b', name: 'Later', position: 2, hidden: false },
    ])
    assert.deepEqual(l.pinOrder, ['r1', 'r2'])
  })

  it('prunes rooms that no longer exist, and a deleted category frees its rooms', () => {
    const base: RoomLayout = normalizeLayout({
      categories: [{ id: 'k1', name: 'Work', position: 1 }, { id: 'k2', name: 'Home', position: 2 }],
      roomCategory: { r1: 'k1', gone: 'k1', r2: 'k2' },
      pinOrder: ['gone', 'r3'],
    })
    const pruned = pruneRooms(base, new Set(['r1', 'r2', 'r3']))
    assert.deepEqual(pruned.roomCategory, { r1: 'k1', r2: 'k2' })
    assert.deepEqual(pruned.pinOrder, ['r3'])
    const freed = setCollapsed('k1', true)(deleteCategory('k1')(setCollapsed('k1', true)(pruned)))
    assert.deepEqual(freed.roomCategory, { r2: 'k2' })
    // Filing into a category deleted on another device leaves the room under Other.
    assert.deepEqual(moveRoom('r1', 'k1')(freed).roomCategory, { r2: 'k2' })
  })

  it('keeps pinned rooms out of the groups, in the person\'s tile order', () => {
    const l = normalizeLayout({ categories: [], pinOrder: ['p2'] })
    const s = buildSections([room('p1', { pinned: true }), room('r1'), room('p2', { pinned: true })], l)
    assert.deepEqual(s.pinned.map((c) => c.id), ['p2', 'p1'])
    assert.deepEqual(s.groups, [{ key: 'other', category: null, headed: false, rooms: [s.groups[0].rooms[0]] }])
  })
})

describe('view filters', () => {
  const byId = { me: { kind: 'human' as const }, ann: { kind: 'human' as const }, bot: { kind: 'agent' as const } }
  const rooms = [
    room('group', { members: ['me', 'bot'] }),
    room('dm-agent', { kind: 'direct', members: ['me', 'bot'] }),
    room('dm-human', { kind: 'direct', members: ['me', 'ann'] }),
    room('tagged', { kind: 'direct', members: ['me', 'bot'], tag: 'human' }),
    room('mail', { kind: 'email', members: ['me'], unread: 2 }),
    room('whisper', { kind: 'whisper', members: ['bot'], unread: 4 }),
    room('muted', { unread: 5, muted: true, mutedUntil: null }),
    room('mute-over', { unread: 1, muted: true, mutedUntil: '2000-01-01T00:00:00Z' }),
    room('project', { projectId: 'p1', members: ['me'] }),
  ]
  const shown = (f: ListFilter) => rooms.filter((c) => matchesFilter(c, f, byId)).map((c) => c.id)

  it('keeps whispers under Whispers only', () => {
    assert.deepEqual(shown('whispers'), ['whisper'])
    for (const f of ['all', 'unread', 'agents', 'humans', 'groups', 'email', 'project:p1'] as const) assert.ok(!shown(f).includes('whisper'), f)
  })

  it('matches the classic predicates', () => {
    assert.deepEqual(shown('all'), ['group', 'dm-agent', 'dm-human', 'tagged', 'mail', 'muted', 'mute-over', 'project'])
    assert.deepEqual(shown('unread'), ['mail', 'mute-over'])
    assert.deepEqual(shown('groups'), ['group', 'muted', 'mute-over', 'project'])
    assert.deepEqual(shown('email'), ['mail'])
    assert.deepEqual(shown('agents'), ['dm-agent'])
    assert.deepEqual(shown('humans'), ['dm-human', 'tagged', 'mail', 'muted', 'mute-over', 'project'])
    assert.deepEqual(shown('project:p1'), ['project'])
  })

  it('counts unread without muted rooms', () => {
    assert.equal(unreadOf(rooms), 2 + 4 + 1)
  })
})
