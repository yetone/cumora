/** Shell state that the desktop rail and the phone tab bar both show. */
import { useT } from '@/lib/i18n'
import { useAuth, useMe } from '@/stores/auth'
import { useComputers } from '@/stores/computers'
import { useConversations } from '@/stores/conversations'
import { useMemo } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { inChatList, unreadOf } from './chat/listModel'
import { useParticipants } from '@/stores/participants'
import type { Participant } from '@/types'

/** Unread rooms the user hears about: muting a room is a promise of quiet. */
/** Participants who have left the workspace. A 1:1 room with one of them is
 *  hidden from the chat list (chat/listModel `peerLeft`). */
export function useDepartedIds(): ReadonlySet<string> {
  const ids = useParticipants(useShallow((s) => Object.values(s.byId).filter((p) => p.departedAt).map((p) => p.id)))
  return useMemo(() => new Set(ids), [ids])
}

/** Unread rooms the user hears about: muted rooms and the hidden 1:1 rooms
 *  of departed members stay out, so the badge matches the list. Email
 *  threads count on Mail's badge instead. */
export function useUnreadTotal(): number {
  const list = useConversations((s) => s.list)
  const gone = useDepartedIds()
  return useMemo(() => unreadOf(list.filter((c) => inChatList(c, gone))), [list, gone])
}

/** Where a conversation opens: Mail for an email thread, chats otherwise. */
export function roomSection(id: string): 'chats' | 'mail' {
  return useConversations.getState().list.some((c) => c.id === id && c.kind === 'email') ? 'mail' : 'chats'
}

export function useMailUnread(): number {
  const list = useConversations((s) => s.list)
  return useMemo(() => unreadOf(list.filter((c) => c.kind === 'email')), [list])
}

export function unreadBadge(n: number): string {
  return n > 99 ? '99+' : String(n)
}

export function useIsOwner(): boolean {
  return useAuth((s) => s.companies.find((c) => c.id === s.activeCompanyId)?.role === 'owner')
}

export function useDaemonOutdated(): boolean {
  return useComputers((s) => Object.values(s.byId).some((c) => c.daemonOutdated))
}

/** The signed-in user. The participant record carries the avatar picture; before
 *  it loads, a stand-in with the account name keeps the placeholder from flashing. */
export function useMeParticipant(): Participant {
  const t = useT()
  const meId = useMe()
  const user = useAuth((s) => s.user)
  const me = useParticipants((s) => (meId ? s.byId[meId] : undefined))
  return me ?? ({
    id: user?.id ?? 'me',
    kind: 'human',
    name: user?.name ?? t('common.you'),
    initial: (user?.name ?? 'Y').charAt(0).toUpperCase(),
    avatarBg: 'var(--primary)',
    status: 'avail',
  } as Participant)
}
