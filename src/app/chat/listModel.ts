/**
 * What the chat list shows, as pure functions over the room list: the View
 * filters, and the pinned tiles, categories and Other group of the unfiltered
 * list. Imports no store, so tests load it in node.
 */
import { isMuted } from '@/lib/conversationRow'
import type { Conversation, Participant } from '@/types'
import { byTileOrder, OTHER_GROUP, type Category, type RoomLayout } from './layoutModel'

export const STATIC_FILTERS = ['all', 'unread', 'agents', 'humans', 'groups', 'whispers'] as const
export type StaticFilter = (typeof STATIC_FILTERS)[number]
/** A static filter, or one project's rooms. */
export type ListFilter = StaticFilter | `project:${string}`

type Kinds = Record<string, Pick<Participant, 'kind'> | undefined>

/** Whether a room holds people only. The server's tag says so before the roster loads. */
const peopleOnly = (c: Pick<Conversation, 'tag' | 'members'>, byId: Kinds): boolean =>
  c.tag === 'human' || c.members.every((m) => byId[m]?.kind === 'human')

/** Whether a room shows under a filter. Whispers show only under their own. */
export function matchesFilter(c: Conversation, f: ListFilter, byId: Kinds): boolean {
  if (c.kind === 'whisper') return f === 'whispers'
  if (f.startsWith('project:')) return c.projectId === f.slice('project:'.length)
  switch (f) {
    case 'all': return true
    // Mute means "stop nagging me": a muted room keeps its own badge but stays out of Unread.
    case 'unread': return (c.unread ?? 0) > 0 && !isMuted(c)
    case 'groups': return c.kind === 'group'
    case 'whispers': return false
  }
  const human = peopleOnly(c, byId)
  return f === 'humans' ? human : c.kind === 'direct' && !human
}

/** What a room of the list is to its reader: a group, or a 1:1 with an agent
 *  or with a teammate. */
export type ListedKind = 'group' | 'agent' | 'human'

/** Null for a whisper or an email thread, which the list marks as neither, and
 *  for a 1:1 with a member the roster does not hold yet: until it does, only
 *  the server's tag tells a teammate from an agent. */
export function listedKind(c: Pick<Conversation, 'kind' | 'tag' | 'members'>, byId: Kinds): ListedKind | null {
  if (c.kind === 'group') return 'group'
  if (c.kind !== 'direct') return null
  if (c.tag !== 'human' && c.members.some((m) => !byId[m])) return null
  return peopleOnly(c, byId) ? 'human' : 'agent'
}

/** The sign before a room's name. It reads no roster, so a name stays in place
 *  when the roster arrives. */
export const KIND_SIGN: Partial<Record<Conversation['kind'], string>> = { group: '#', direct: '@' }

/** A 1:1 room whose other member has left: an off-boarded agent or a removed
 *  member. Its history stays on the server, and re-hiring the agent brings it
 *  back, but no list, tile, palette or recent room shows it meanwhile. */
export function peerLeft(c: Conversation, gone: ReadonlySet<string>): boolean {
  return c.kind === 'direct' && c.members.some((m) => gone.has(m))
}

/** A room the chat list, the tiles, the palette, the recent rooms and the
 *  Chats badge count. Email threads live in Mail instead. */
export function inChatList(c: Conversation, gone: ReadonlySet<string>): boolean {
  return c.kind !== 'email' && !peerLeft(c, gone)
}

/** Unread rooms the user hears about: muted ones stay out of every total. */
export function unreadOf(rooms: Conversation[]): number {
  return rooms.reduce((n, c) => n + (isMuted(c) ? 0 : (c.unread ?? 0)), 0)
}

export function alertsIn(c: Conversation): number {
  return (c.unreadMentions ?? 0) + (c.openAsks ?? 0)
}

/** The red count counts in muted rooms too: a mute quiets the room, not the person's name or a question to them. */
export function alertsOf(rooms: Conversation[]): number {
  return rooms.reduce((n, c) => n + alertsIn(c), 0)
}

/** When each open question of these rooms was asked. */
export function asksOf(rooms: Conversation[]): string[] {
  return rooms.flatMap((c) => c.openAskTimes ?? [])
}

/** What Mark as read does to some rooms. */
export interface ReadPlan {
  /** The rooms with unread messages, muted ones too. */
  unread: string[]
  /** The rooms with open cards, each with the time its newest one was asked:
   *  a card asked later is not in the counts, so it stays open. */
  asked: { id: string; through: string }[]
  /** Their questions and secret requests, which it dismisses. */
  dismiss: number
  /** Their requests that only a decision closes, which it rejects. */
  reject: number
}

export function readPlan(rooms: Conversation[]): ReadPlan {
  const asked = rooms.flatMap((c) => {
    const through = c.openAskTimes?.at(-1)
    return through === undefined ? [] : [{ room: c, through }]
  })
  const reject = asked.reduce((n, { room }) => n + (room.openRequests ?? 0), 0)
  return {
    unread: rooms.filter((c) => (c.unread ?? 0) > 0).map((c) => c.id),
    asked: asked.map(({ room, through }) => ({ id: room.id, through })),
    dismiss: asked.reduce((n, { room }) => n + (room.openAsks ?? 0), 0) - reject,
    reject,
  }
}

export interface RoomGroup {
  key: string
  /** Null for Other when no category exists: the list then needs no header. */
  category: Category | null
  /** Whether this group draws a header. */
  headed: boolean
  rooms: Conversation[]
}

export interface Sections {
  pinned: Conversation[]
  /** Visible categories in order, then Other. */
  groups: RoomGroup[]
  hidden: RoomGroup[]
}

/** The DMs picked in the list to start a group from, and the one a Shift
 *  click runs from. */
export interface Picks {
  ids: string[]
  anchor: string | null
}

/** A pick click on a DM. Cmd (Ctrl elsewhere) adds or drops it. Shift adds
 *  every DM from the anchor to it in `order`, the pickable rooms as the list
 *  shows them, and keeps the anchor; with no anchor in `order`, it acts like Cmd. */
export function pickRoom(p: Picks, id: string, run: boolean, order: readonly string[]): Picks {
  const from = run && p.anchor !== null ? order.indexOf(p.anchor) : -1
  const to = order.indexOf(id)
  if (from < 0 || to < 0) return { ids: p.ids.includes(id) ? p.ids.filter((x) => x !== id) : [...p.ids, id], anchor: id }
  const span = order.slice(Math.min(from, to), Math.max(from, to) + 1)
  return { ids: [...p.ids, ...span.filter((x) => !p.ids.includes(x))], anchor: p.anchor }
}

/** The picks the list still shows: the same object when none went. */
export function prunePicks(p: Picks, order: readonly string[]): Picks {
  const ids = p.ids.filter((id) => order.includes(id))
  const anchor = p.anchor !== null && order.includes(p.anchor) ? p.anchor : null
  return ids.length === p.ids.length && anchor === p.anchor ? p : { ids, anchor }
}

/** The unfiltered list: pinned tiles on top, then each category, then Other.
 *  Rooms keep the list's own order (most recent first) inside a group. */
export function buildSections(rooms: Conversation[], layout: RoomLayout): Sections {
  const byCategory = new Map(layout.categories.map((k) => [k.id, [] as Conversation[]]))
  const other: Conversation[] = []
  for (const c of rooms) {
    if (c.pinned) continue
    const bucket = byCategory.get(layout.roomCategory[c.id] ?? '')
    if (bucket) bucket.push(c)
    else other.push(c)
  }
  const ofCategory = (k: Category): RoomGroup => ({ key: k.id, category: k, headed: true, rooms: byCategory.get(k.id) ?? [] })
  return {
    pinned: byTileOrder(rooms.filter((c) => c.pinned), layout.pinOrder),
    groups: [
      ...layout.categories.filter((k) => !k.hidden).map(ofCategory),
      { key: OTHER_GROUP, category: null, headed: layout.categories.length > 0, rooms: other },
    ],
    hidden: layout.categories.filter((k) => k.hidden).map(ofCategory),
  }
}
