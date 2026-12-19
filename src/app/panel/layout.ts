/**
 * The desktop room panel's layout for the person and workspace signed in:
 * whether it is open and which tab it shows, kept in `localStorage`. Every
 * room shares it, so switching rooms leaves the panel as the person set it.
 * Its width is kept per person and workspace too (`panelWidthKey`).
 */
import { create } from 'zustand'
import { useAuth } from '@/stores/auth'
import { ownerOf } from '../chat/recentStore'

export const TABS = ['routines', 'members'] as const
export type Tab = (typeof TABS)[number]

interface Layout { open: boolean; tab: Tab }

const KEY = 'nx.roomPanel'
const CLOSED: Layout = { open: false, tab: TABS[0] }

function read(owner: string | null): Layout {
  if (!owner) return CLOSED
  try {
    const v = JSON.parse(localStorage.getItem(`${KEY}:${owner}`) ?? 'null') as Partial<Layout> | null
    return { open: v?.open === true, tab: TABS.find((x) => x === v?.tab) ?? TABS[0] }
  } catch (e) {
    console.warn('[panel] could not read the room panel layout', e)
    return CLOSED
  }
}

export const useRoomPanel = create<{ owner: string | null } & Layout>(() => {
  const owner = ownerOf(useAuth.getState())
  return { owner, ...read(owner) }
})

useAuth.subscribe((s) => {
  const owner = ownerOf(s)
  if (owner !== useRoomPanel.getState().owner) useRoomPanel.setState({ owner, ...read(owner) })
})

export function setRoomPanel(patch: Partial<Layout>): void {
  useRoomPanel.setState(patch)
  const { owner, open, tab } = useRoomPanel.getState()
  if (!owner) return
  try {
    localStorage.setItem(`${KEY}:${owner}`, JSON.stringify({ open, tab }))
  } catch (e) {
    console.warn('[panel] could not store the room panel layout', e)
  }
}

/** A workspace switch remounts the app (App.tsx keys it by person and
 *  workspace), so the width reads its own key afresh. */
export function panelWidthKey(): string {
  return `panel:room:${useRoomPanel.getState().owner ?? 'none'}`
}
