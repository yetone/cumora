/**
 * The desktop room panel's layout for the person and workspace signed in:
 * whether the docked panel (`>= 1280px`) is open and which tab it shows, kept
 * in `localStorage`, plus whether the narrow-window popup (`< 1280px`) was
 * opened in this session. Every room shares them, so switching rooms leaves
 * the panel as the person set it. Its width is kept per person and workspace
 * too (`panelWidthKey`).
 */
import { useSyncExternalStore } from 'react'
import { create } from 'zustand'
import { useAuth } from '@/stores/auth'
import { ownerOf } from '../chat/recentStore'
import { TABS, type Tab } from './tabs'

export const PANEL_DOCK_MEDIA = '(min-width: 1280px)'

interface Layout { open: boolean; tab: Tab }
interface RoomPanelState extends Layout {
  owner: string | null
  popup: boolean
}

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

export const useRoomPanel = create<RoomPanelState>(() => {
  const owner = ownerOf(useAuth.getState())
  return { owner, popup: false, ...read(owner) }
})

useAuth.subscribe((s) => {
  const owner = ownerOf(s)
  if (owner !== useRoomPanel.getState().owner) useRoomPanel.setState({ owner, popup: false, ...read(owner) })
})

export function isPanelDocked(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
    ? window.matchMedia(PANEL_DOCK_MEDIA).matches
    : true
}

function subscribeDock(onChange: () => void): () => void {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return () => {}
  const mq = window.matchMedia(PANEL_DOCK_MEDIA)
  mq.addEventListener('change', onChange)
  return () => mq.removeEventListener('change', onChange)
}

export function usePanelDocked(): boolean {
  return useSyncExternalStore(subscribeDock, isPanelDocked, () => true)
}

export function roomPanelOpen(state: Pick<RoomPanelState, 'open' | 'popup'>, docked: boolean): boolean {
  return docked ? state.open : state.popup
}

function persist(): void {
  const { owner, open, tab } = useRoomPanel.getState()
  if (!owner) return
  try {
    localStorage.setItem(`${KEY}:${owner}`, JSON.stringify({ open, tab }))
  } catch (e) {
    console.warn('[panel] could not store the room panel layout', e)
  }
}

export function setRoomPanel(patch: Partial<Layout>): void {
  useRoomPanel.setState(patch)
  persist()
}

/** Open or close the floating panel below 1280px without persisting it. */
export function setRoomPopup(popup: boolean): void {
  if (useRoomPanel.getState().popup === popup) return
  useRoomPanel.setState({ popup })
}

/** Promote an open narrow-window popup to the docked column when crossing 1280px. */
export function dockRoomPopup(): void {
  if (!useRoomPanel.getState().popup) return
  useRoomPanel.setState({ open: true, popup: false })
  persist()
}

/** A workspace switch remounts the app (App.tsx keys it by person and
 *  workspace), so the width reads its own key afresh. */
export function panelWidthKey(): string {
  return `panel:room:${useRoomPanel.getState().owner ?? 'none'}`
}
