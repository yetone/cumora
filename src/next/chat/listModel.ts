/**
 * What the chat list shows, as pure functions over the room list: the View
 * filters, and the pinned tiles, categories and Other group of the unfiltered
 * list. Imports no store, so tests load it in node.
 */
import { isMuted } from '@/lib/conversationRow'
import type { Conversation, Participant } from '@/types'
import { byTileOrder, OTHER_GROUP, type Category, type RoomLayout } from './layoutModel'

export const STATIC_FILTERS = ['all', 'unread', 'agents', 'humans', 'groups', 'email', 'whispers'] as const
export type StaticFilter = (typeof STATIC_FILTERS)[number]
/** A static filter, or one project's rooms. */
export type ListFilter = StaticFilter | `project:${string}`

/** Whether a room shows under a filter. Whispers show only under their own. */
export function matchesFilter(c: Conversation, f: ListFilter, byId: Record<string, Pick<Participant, 'kind'> | undefined>): boolean {
  if (c.kind === 'whisper') return f === 'whispers'
  if (f.startsWith('project:')) return c.projectId === f.slice('project:'.length)
  switch (f) {
    case 'all': return true
    // Mute means "stop nagging me": a muted room keeps its own badge but stays out of Unread.
    case 'unread': return (c.unread ?? 0) > 0 && !isMuted(c)
    case 'groups': return c.kind === 'group'
    case 'email': return c.kind === 'email'
    case 'whispers': return false
  }
  const human = c.tag === 'human' || c.members.every((m) => byId[m]?.kind === 'human')
  return f === 'humans' ? human : c.kind === 'direct' && !human
}

/** A 1:1 room whose other member has left: an off-boarded agent or a removed
 *  member. Its history stays on the server, and re-hiring the agent brings it
 *  back, but no list, tile, palette or recent room shows it meanwhile. */
export function peerLeft(c: Conversation, gone: ReadonlySet<string>): boolean {
  return c.kind === 'direct' && c.members.some((m) => gone.has(m))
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
