/**
 * The room panel's tabs. The room's kind decides them, never its member
 * count: a DM (`direct`) has no Members tab, and every other kind is a
 * channel that has it, last, so the shared tabs keep their places when the
 * reader moves between a DM and a channel.
 */
import type { ConversationKind } from '@/types'

export const TABS = ['routines', 'coding', 'computer', 'files', 'members'] as const
export type Tab = (typeof TABS)[number]

const DM_TABS = TABS.filter((t) => t !== 'members')

const TABS_OF: Record<ConversationKind, readonly Tab[]> = {
  direct: DM_TABS,
  group: TABS,
  email: TABS,
  whisper: TABS,
}

export function tabsOf(kind: ConversationKind): readonly Tab[] {
  return TABS_OF[kind]
}

/** The tab a room shows for the stored one, which every room shares: the
 *  stored tab when the room has it, else the room's first. */
export function shownTab(kind: ConversationKind, stored: Tab): Tab {
  const tabs = tabsOf(kind)
  return tabs.includes(stored) ? stored : tabs[0]
}
