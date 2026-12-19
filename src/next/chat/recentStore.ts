/**
 * The rooms this device opened, the newest first, for the person and
 * workspace signed in (the recent rooms panel, chat/RecentRooms.tsx, and the
 * ⌘K palette). Each pair keeps its own list in `localStorage`.
 */
import { create } from 'zustand'
import { useAuth } from '@/stores/auth'
import { RECENT_MAX, visit } from './recent'

const KEY = 'nx.recentRooms'

/** Whose list it is: one person in one workspace. A sign-in carried in the
 *  URL holds a user without an id until /auth/me answers (AuthGate), and
 *  that user owns no list. */
export function ownerOf(s: { user: { id: string } | null; activeCompanyId: string | null }): string | null {
  return s.user?.id && s.activeCompanyId ? `${s.user.id}:${s.activeCompanyId}` : null
}

function read(owner: string | null): string[] {
  if (!owner) return []
  try {
    const v: unknown = JSON.parse(localStorage.getItem(`${KEY}:${owner}`) ?? '[]')
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string').slice(0, RECENT_MAX) : []
  } catch (e) {
    console.warn('[chats] could not read the recent rooms', e)
    return []
  }
}

export const useRecentRooms = create<{ owner: string | null; ids: string[] }>(() => {
  const owner = ownerOf(useAuth.getState())
  return { owner, ids: read(owner) }
})

useAuth.subscribe((s) => {
  const owner = ownerOf(s)
  if (owner !== useRecentRooms.getState().owner) useRecentRooms.setState({ owner, ids: read(owner) })
})

/** Puts a room just opened at the front of the list. */
export function visitRoom(id: string): void {
  const { owner, ids } = useRecentRooms.getState()
  if (!owner || ids[0] === id) return
  const next = visit(ids, id)
  useRecentRooms.setState({ ids: next })
  try {
    localStorage.setItem(`${KEY}:${owner}`, JSON.stringify(next))
  } catch (e) {
    console.warn('[chats] could not store the recent rooms', e)
  }
}
