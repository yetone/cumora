/**
 * The room panel's tabs. A channel (`group`, `email`, `whisper`) keeps every
 * tab with Members last, so shared tabs stay in place across rooms. A DM
 * (`direct`) drops Members, and a human-to-human DM also drops agent-only tabs
 * (Coding and Computer) while keeping Routines (calendar `agent_task`
 * dispatches can assign a human and post into a human 1:1 DM) and Files.
 */
import type { Conversation, ConversationKind, Participant } from '@/types'

export const TABS = ['routines', 'coding', 'computer', 'files', 'members'] as const
export type Tab = (typeof TABS)[number]

const DM_TABS = TABS.filter((t) => t !== 'members')
const HUMAN_DM_TABS = DM_TABS.filter((t) => t !== 'coding' && t !== 'computer')

const TABS_OF: Record<ConversationKind, readonly Tab[]> = {
  direct: DM_TABS,
  group: TABS,
  email: TABS,
  whisper: TABS,
}

export type PanelRoom = Pick<Conversation, 'kind' | 'members' | 'tag'>
export type ParticipantKinds = Readonly<Record<string, Pick<Participant, 'kind'> | undefined>>

/** True for a 1:1 DM between humans with no agent member. Loaded agent members
 *  always keep agent tabs; otherwise either the server's `human` tag (present
 *  before participants load) or all members resolved as humans identifies it. */
export function isHumanDirect(room: PanelRoom, byId: ParticipantKinds): boolean {
  if (room.kind !== 'direct') return false
  if (room.members.some((m) => byId[m]?.kind === 'agent')) return false
  return room.tag === 'human' || (room.members.length > 0 && room.members.every((m) => byId[m]?.kind === 'human'))
}

export function tabsOf(room: PanelRoom, byId: ParticipantKinds): readonly Tab[] {
  if (isHumanDirect(room, byId)) return HUMAN_DM_TABS
  return TABS_OF[room.kind]
}

/** The tab a room shows for the stored one, which every room shares: the
 *  stored tab when the room has it, else the room's first. */
export function shownTab(room: PanelRoom, byId: ParticipantKinds, stored: Tab): Tab {
  const tabs = tabsOf(room, byId)
  return tabs.includes(stored) ? stored : tabs[0]
}
