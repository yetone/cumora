/**
 * The room panel's tabs. Every room puts Details first so room settings live in
 * one predictable place. A channel (`group`, `email`, `whisper`) keeps every
 * tab with Members last, so shared tabs stay in place across rooms. A DM
 * (`direct`) drops Members, and a human-to-human DM also drops agent-only tabs
 * (Coding and Computer) and shows Routines only when that DM has a routine
 * posting into it, leaving Details and Files otherwise.
 */
import type { Conversation, ConversationKind, Participant } from '@/types'
import type { Peek } from '../router'

export const TABS = ['details', 'routines', 'coding', 'computer', 'files', 'members'] as const
export type Tab = (typeof TABS)[number]

const DM_TABS = TABS.filter((t) => t !== 'members')
const HUMAN_DM_TABS_WITH_ROUTINES = DM_TABS.filter((t) => t !== 'coding' && t !== 'computer')
const HUMAN_DM_TABS = HUMAN_DM_TABS_WITH_ROUTINES.filter((t) => t !== 'routines')

const TABS_OF: Record<ConversationKind, readonly Tab[]> = {
  direct: DM_TABS,
  group: TABS,
  email: TABS,
  whisper: TABS,
}

export type PanelRoom = Pick<Conversation, 'kind' | 'members' | 'tag'>
export type ParticipantKinds = Readonly<Record<string, Pick<Participant, 'kind'> | undefined>>

export interface RoomTabOptions {
  /** Whether the room has at least one visible routine (affects human 1:1 DMs only). */
  hasRoutines?: boolean
}

/** True for a 1:1 DM between humans with no agent member. Loaded agent members
 *  always keep agent tabs; otherwise either the server's `human` tag (present
 *  before participants load) or all members resolved as humans identifies it. */
export function isHumanDirect(room: PanelRoom, byId: ParticipantKinds): boolean {
  if (room.kind !== 'direct') return false
  if (room.members.some((m) => byId[m]?.kind === 'agent')) return false
  return room.tag === 'human' || (room.members.length > 0 && room.members.every((m) => byId[m]?.kind === 'human'))
}

export function tabsOf(room: PanelRoom, byId: ParticipantKinds, opts?: RoomTabOptions): readonly Tab[] {
  if (isHumanDirect(room, byId)) {
    return opts?.hasRoutines ? HUMAN_DM_TABS_WITH_ROUTINES : HUMAN_DM_TABS
  }
  return TABS_OF[room.kind]
}

/** The tab a room shows for the stored one, which every room shares: the
 *  stored tab when the room has it, else the room's first. */
export function shownTab(room: PanelRoom, byId: ParticipantKinds, stored: Tab, opts?: RoomTabOptions): Tab {
  const tabs = tabsOf(room, byId, opts)
  return tabs.includes(stored) ? stored : tabs[0]
}

/** Where the 1:1 peer gear next to the name opens: inline Edit for an owner or
 *  admin on an active agent, Profile otherwise (non-admins, departed agents,
 *  and human teammates). */
export function peerSettingsPeek(peer: Pick<Participant, 'id' | 'kind' | 'departedAt'>, admin: boolean): Peek {
  if (admin && peer.kind === 'agent' && !peer.departedAt) {
    return { kind: 'agent', id: peer.id, tab: 'edit' }
  }
  return { kind: 'agent', id: peer.id }
}
