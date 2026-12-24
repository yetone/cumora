/**
 * The chat list's layout comes back from a JSON blob that other clients and
 * older versions write, and its View filters decide which rooms a person sees
 * at all; both are easy to break without any screen looking wrong.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  deleteCategory, moveCategory, moveRoom, normalizeLayout, positionAt, pruneRooms, setCollapsed, type RoomLayout,
} from '../src/app/chat/layoutModel'
import { buildSections, inChatList, listedKind, matchesFilter, peerLeft, pickRoom, prunePicks, unreadOf, type ListFilter, type Picks } from '../src/app/chat/listModel'
import type { Conversation } from '../src/types'

const room = (id: string, patch: Partial<Conversation> = {}): Conversation => ({
  id, kind: 'group', title: id, members: ['me'], lastAtIso: '', preview: '', ...patch,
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
    room('whisper', { kind: 'whisper', members: ['bot'], unread: 4 }),
    room('muted', { unread: 5, muted: true, mutedUntil: null }),
    room('mute-over', { unread: 1, muted: true, mutedUntil: '2000-01-01T00:00:00Z' }),
    room('project', { projectId: 'p1', members: ['me'] }),
  ]
  const shown = (f: ListFilter) => rooms.filter((c) => matchesFilter(c, f, byId)).map((c) => c.id)

  it('keeps whispers under Whispers only', () => {
    assert.deepEqual(shown('whispers'), ['whisper'])
    for (const f of ['all', 'unread', 'agents', 'humans', 'groups', 'project:p1'] as const) assert.ok(!shown(f).includes('whisper'), f)
  })

  it('shows the right rooms under each filter', () => {
    assert.deepEqual(shown('all'), ['group', 'dm-agent', 'dm-human', 'tagged', 'muted', 'mute-over', 'project'])
    assert.deepEqual(shown('unread'), ['mute-over'])
    assert.deepEqual(shown('groups'), ['group', 'muted', 'mute-over', 'project'])
    assert.deepEqual(shown('agents'), ['dm-agent'])
    assert.deepEqual(shown('humans'), ['dm-human', 'tagged', 'muted', 'mute-over', 'project'])
    assert.deepEqual(shown('project:p1'), ['project'])
  })

  it('counts unread without muted rooms', () => {
    assert.equal(unreadOf(rooms), 4 + 1)
  })

  it('tells a group from a 1:1 with an agent or a teammate, and marks no whisper or email', () => {
    assert.deepEqual(Object.fromEntries(rooms.map((c) => [c.id, listedKind(c, byId)])), {
      group: 'group', 'dm-agent': 'agent', 'dm-human': 'human', tagged: 'human', whisper: null, muted: 'group', 'mute-over': 'group', project: 'group',
    })
    assert.equal(listedKind(room('mail', { kind: 'email' }), byId), null)
  })

  it('says with whom a 1:1 is only once the roster holds its members, or by the server\'s tag before that', () => {
    const dm = (patch: Partial<Conversation> = {}) => room('dm', { kind: 'direct', members: ['me', 'ann'], ...patch })
    assert.equal(listedKind(dm(), {}), null, 'a teammate\'s 1:1 is not called an agent\'s while the roster loads')
    assert.equal(listedKind(dm(), { me: byId.me }), null)
    assert.equal(listedKind(dm({ tag: 'human' }), {}), 'human')
    assert.equal(listedKind(room('group'), {}), 'group')
  })

  it('leaves email threads to Mail, with the 1:1 rooms of members who left', () => {
    const gone = new Set(['left'])
    const listed = [
      room('mail', { kind: 'email', members: ['me'], unread: 2 }),
      room('dm', { kind: 'direct', members: ['me', 'ann'] }),
      room('orphan', { kind: 'direct', members: ['me', 'left'] }),
    ].filter((c) => inChatList(c, gone))
    assert.deepEqual(listed.map((c) => c.id), ['dm'])
  })
})

describe('category moves', () => {
  const layout = normalizeLayout({
    categories: [
      { id: 'a', name: 'A', position: 1 },
      { id: 'h', name: 'Hidden', position: 1.5, hidden: true },
      { id: 'b', name: 'B', position: 2 },
      { id: 'c', name: 'C', position: 3 },
    ],
  })
  /** What the header menu's Move up / Move down does: one place among the visible categories. */
  const step = (l: RoomLayout, id: string, by: -1 | 1) => {
    const visible = l.categories.filter((k) => !k.hidden)
    const at = visible.findIndex((k) => k.id === id)
    return moveCategory(id, positionAt(l.categories, id, at + by))(l)
  }
  const order = (l: RoomLayout) => l.categories.filter((k) => !k.hidden).map((k) => k.id)

  it('moves a category up and down past its visible neighbour, skipping hidden ones', () => {
    assert.deepEqual(order(step(layout, 'c', -1)), ['a', 'c', 'b'])
    assert.deepEqual(order(step(layout, 'a', 1)), ['b', 'a', 'c'])
    assert.deepEqual(order(step(step(layout, 'c', -1), 'c', -1)), ['c', 'a', 'b'])
    assert.deepEqual(order(step(layout, 'b', 1)), ['a', 'c', 'b'])
  })

  it('rewrites only the moved category, so a move from another device survives', () => {
    const moved = step(layout, 'c', -1)
    for (const k of layout.categories.filter((x) => x.id !== 'c')) {
      assert.equal(moved.categories.find((x) => x.id === k.id)?.position, k.position)
    }
  })
})

describe('rooms whose other member left', () => {
  const gone = new Set(['bot-off'])
  it('hides a 1:1 with a member who left, and nothing else', () => {
    assert.equal(peerLeft(room('dm', { kind: 'direct', members: ['me', 'bot-off'] }), gone), true)
    assert.equal(peerLeft(room('dm2', { kind: 'direct', members: ['me', 'bot'] }), gone), false)
    // A group keeps its history and its other members when one leaves.
    assert.equal(peerLeft(room('g', { kind: 'group', members: ['me', 'bot-off', 'bot'] }), gone), false)
    assert.equal(peerLeft(room('w', { kind: 'whisper', members: ['bot-off', 'bot'] }), gone), false)
  })
})

describe('picking DMs for a new group', () => {
  const order = ['a', 'b', 'c', 'd', 'e']
  const none: Picks = { ids: [], anchor: null }
  const click = (p: Picks, id: string) => pickRoom(p, id, false, order)
  const shift = (p: Picks, id: string) => pickRoom(p, id, true, order)

  it('adds and drops one DM per Cmd click, and runs Shift from the last one', () => {
    const two = click(click(none, 'b'), 'd')
    assert.deepEqual(two, { ids: ['b', 'd'], anchor: 'd' })
    assert.deepEqual(click(two, 'b'), { ids: ['d'], anchor: 'b' })
  })

  it('adds the run between the anchor and a Shift click, either way, keeping the other picks', () => {
    assert.deepEqual(shift(click(none, 'b'), 'd'), { ids: ['b', 'c', 'd'], anchor: 'b' })
    assert.deepEqual(shift(click(none, 'd'), 'b'), { ids: ['d', 'b', 'c'], anchor: 'd' })
    // A second Shift click runs from the same anchor and never drops a pick.
    const picked = shift(shift(click(click(none, 'a'), 'c'), 'e'), 'd')
    assert.deepEqual([...picked.ids].sort(), ['a', 'c', 'd', 'e'])
    assert.equal(picked.anchor, 'c')
  })

  it('treats Shift as Cmd when the anchor is not on the list', () => {
    assert.deepEqual(shift(none, 'c'), { ids: ['c'], anchor: 'c' })
    assert.deepEqual(shift({ ids: ['x'], anchor: 'x' }, 'c'), { ids: ['x', 'c'], anchor: 'c' })
  })

  it('drops picks and an anchor the list no longer shows, and keeps the object otherwise', () => {
    const p: Picks = { ids: ['a', 'c'], anchor: 'c' }
    assert.equal(prunePicks(p, order), p)
    assert.deepEqual(prunePicks(p, ['a', 'b']), { ids: ['a'], anchor: null })
    assert.deepEqual(prunePicks(p, []), none)
  })
})
