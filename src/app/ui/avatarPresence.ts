import type { Computer, Participant } from '@/types'

export type Presence = 'avail' | 'thinking' | 'working' | 'waiting' | 'off'

/** One presence vocabulary for every avatar: thinking agents show a spinning
 *  rim arc, working agents show a breathing emerald ring, waiting holds an
 *  amber ring, idle online is "avail" (ringed for humans only — agents stay
 *  quiet when idle), and anything else is off. A BYOA agent whose computer is
 *  offline is off whatever it last reported. */
export function presenceOf(
  p: Pick<Participant, 'id' | 'kind' | 'status' | 'computerId'> | undefined,
  selfId: string | undefined,
  host: Pick<Computer, 'kind' | 'status'> | undefined,
): Presence {
  if (!p) return 'off'
  if (p.id === selfId && p.kind === 'human') return 'avail'
  if (host && host.kind !== 'cloud' && host.status !== 'online') return 'off'
  if (p.status === 'thinking') return 'thinking'
  if (p.status === 'working') return 'working'
  if (p.status === 'waiting') return 'waiting'
  if (p.status === 'avail') return 'avail'
  return 'off'
}

/** Whether an avatar draws a static ring: waiting always does, online humans
 *  do, and idle agents stay borderless. */
export function hasStaticRing(state: Presence, kind: Participant['kind']): boolean {
  return state === 'waiting' || (state === 'avail' && kind === 'human')
}
