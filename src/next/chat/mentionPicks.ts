import type { Conversation, Participant } from '@/types'

/** One row of the composer's @ picker. `outside` marks someone who is not a
 *  member of the room. The server wakes only a room's members
 *  (server/src/agents/scheduler.ts), so a mention of them puts their name in
 *  the message without waking them, and the picker lists them apart. */
export type MentionPick = { kind: 'all' } | { kind: 'p'; p: Participant; outside: boolean }

/** A pick's identity. The composer's highlight keeps it rather than a row
 *  number, because an invite or a removal can reorder the list under an open
 *  picker (`@all` appears once a second member joins). */
export const pickKey = (pk: MentionPick): string => (pk.kind === 'all' ? '@all' : pk.p.id)

/** The highlighted row. A query that matched nobody when typed (`key` null)
 *  highlights the first candidate a roster update brings; a highlighted pick
 *  that has left the list gives -1, so Enter inserts nothing until the arrows
 *  or the pointer pick again. */
export const pickIndex = (picks: readonly MentionPick[], key: string | null): number =>
  key === null ? (picks.length > 0 ? 0 : -1) : picks.findIndex((pk) => pickKey(pk) === key)

/** The picker stops at this many rows, `@all` included. */
const MAX_PICKS = 7

/** `@all` is the broadcast token (server/src/agents/routing.ts), and an agent
 *  named "All" can get the id `all` (server/src/agents/create.ts), so picking
 *  that participant would broadcast to the room instead of naming them. */
const isBroadcastId = (p: Participant) => p.id.toLowerCase() === 'all'

/** Who the @ picker offers for `query` in `room`: `@all` when the room has two
 *  or more other members, then the room's members, then everyone else in the
 *  workspace who has not departed. An email room stops at its members: the
 *  server sends what is typed there to the external recipients as it is
 *  (replyInEmailConversation), so an outside `@id` would reach them as a raw
 *  id. A name or an id that contains the query matches. */
export function mentionPicks(
  byId: Readonly<Record<string, Participant>>,
  room: Pick<Conversation, 'kind' | 'members'>,
  me: string | null,
  query: string,
): MentionPick[] {
  const q = query.toLowerCase()
  const hit = (p: Participant) => p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q)
  // Counted before the broadcast id is dropped: an agent with the id `all` is
  // still one of the people `@all` reaches.
  const others = room.members.map((id) => byId[id]).filter((p): p is Participant => !!p && p.id !== me)
  const out: MentionPick[] = others.length > 1 && 'all'.startsWith(q) ? [{ kind: 'all' }] : []
  for (const p of others) {
    if (out.length >= MAX_PICKS) return out
    if (!isBroadcastId(p) && hit(p)) out.push({ kind: 'p', p, outside: false })
  }
  if (room.kind === 'email') return out
  const inRoom = new Set(room.members)
  for (const p of Object.values(byId)) {
    if (out.length >= MAX_PICKS) break
    if (!inRoom.has(p.id) && p.id !== me && !p.departedAt && !isBroadcastId(p) && hit(p)) out.push({ kind: 'p', p, outside: true })
  }
  return out
}
