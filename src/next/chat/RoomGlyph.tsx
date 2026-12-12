import { useEffect } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useMe } from '@/stores/auth'
import { useParticipants } from '@/stores/participants'
import type { Conversation, Participant } from '@/types'
import { Avatar, AvatarStack } from '../ui/Avatar'
import { IHash, IMail } from '../ui/icons'

/** A group, a whisper or an email room can reach the list before its members
 *  reach the roster (created on another client, or pulled in by an agent).
 *  One refetch per window then fills every such row, instead of one per row. */
let lastBackfill = 0
function backfillRoster(): void {
  if (Date.now() - lastBackfill < 8000) return
  lastBackfill = Date.now()
  void useParticipants.getState().refresh()
}

/** Up to two faces besides the viewer's, agents first. */
function facesOf(c: Conversation, byId: Record<string, Participant>, me: string | null): Participant[] {
  return c.members
    .filter((id) => id !== me)
    .map((id) => byId[id])
    .filter((p): p is Participant => p !== undefined)
    .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'agent' ? -1 : 1))
    .slice(0, 2)
}

/** The room's face wherever a room is listed: the peer for a 1:1 (with its
 *  presence ring), an envelope for email, two faces for a group or a whisper,
 *  a hash otherwise. */
export function RoomGlyph({ c, size = 36 }: { c: Conversation; size?: number }) {
  const me = useMe()
  const peerId = c.kind === 'direct' ? c.members.find((m) => m !== me) ?? c.members[0] : null
  const peer = useParticipants((s) => (peerId ? s.byId[peerId] : undefined))
  const faces = useParticipants(useShallow((s) => (c.kind === 'group' || c.kind === 'whisper' ? facesOf(c, s.byId, me) : [])))
  const unresolved = useParticipants((s) => c.kind !== 'direct' && c.members.length > 0 && c.members.every((id) => !s.byId[id]))
  useEffect(() => {
    if (unresolved) backfillRoster()
  }, [unresolved])
  const box = { width: size, height: size }
  if (c.kind === 'direct' && peer) return <Avatar p={peer} size={size} presence />
  if (c.kind === 'email') return <span className="nx-room-glyph" style={box}><IMail /></span>
  if (faces.length === 2) {
    return <span className="nx-room-glyph nx-room-glyph--faces" style={box}><AvatarStack ps={faces} size={Math.round((size * 2) / 3)} max={2} /></span>
  }
  return <span className="nx-room-glyph" style={box}><IHash /></span>
}
