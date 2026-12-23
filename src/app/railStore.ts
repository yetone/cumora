/**
 * Persistence and mouse-drag state for the desktop section rail.
 *
 * The layout lives under `railLayout` in the per-user preferences blob
 * (`GET/PUT /me/preferences` via `usePrefs`), so it survives restarts and
 * follows the account across devices while preserving every other preference
 * key. Until the first preferences load succeeds, writes are refused so a
 * client never replaces server state it has not read yet.
 */
import { useMemo } from 'react'
import { create } from 'zustand'
import { usePrefs } from '@/stores/preferences'
import {
  normalizeRailLayout, RAIL_PREF_KEY, serializeRailLayout,
  type RailLayout, type RailLayoutChange, type RailSection,
} from './railLayout'

export function useRailLayout(): RailLayout {
  const raw = usePrefs((s) => s.prefs[RAIL_PREF_KEY])
  return useMemo(() => normalizeRailLayout(raw), [raw])
}

export function useRailEditable(): boolean {
  return usePrefs((s) => s.loaded)
}

/** Retry loading preferences when an earlier boot fetch failed, so the rail
 *  menu recovers without a reload. */
export function ensureRailPrefsLoaded(): void {
  if (!usePrefs.getState().loaded) {
    void usePrefs.getState().reload().catch(() => {})
  }
}

/** Apply `write` to the value stored under `key` locally at once and persist it
 *  through the serialized preferences writer, which applies it again to a fresh
 *  server copy. Returns false while preferences have not loaded yet. */
export function updateLayoutPref(key: string, write: (stored: unknown) => unknown): boolean {
  const state = usePrefs.getState()
  if (!state.loaded) return false
  usePrefs.setState((s) => ({ prefs: { ...s.prefs, [key]: write(s.prefs[key]) } }))
  // updatePref logs failures and reloads the server's copy to roll back.
  void state.updatePref(key, write).catch(() => {})
  return true
}

export function updateRailLayout(change: RailLayoutChange): boolean {
  return updateLayoutPref(RAIL_PREF_KEY, (stored) => serializeRailLayout(change(normalizeRailLayout(stored))))
}

export type DropSide = 'before' | 'after'

interface RailDragState {
  dragging: RailSection | null
  target: RailSection | null
  side: DropSide | null
  setDragging: (section: RailSection | null) => void
  setDrop: (target: RailSection | null, side: DropSide | null) => void
  clear: () => void
}

export const useRailDrag = create<RailDragState>((set) => {
  // Native drag and drop suppresses mousemove until the drag ends, so a
  // buttonless mousemove cleans up if dragend never fired.
  const endStaleDrag = (e: MouseEvent) => {
    if (e.buttons !== 0) return
    set({ dragging: null, target: null, side: null })
    window.removeEventListener('mousemove', endStaleDrag)
  }
  const watchDrag = (active: boolean) => {
    if (typeof window === 'undefined') return
    if (active) window.addEventListener('mousemove', endStaleDrag)
    else window.removeEventListener('mousemove', endStaleDrag)
  }

  return {
    dragging: null,
    target: null,
    side: null,
    setDragging(section) {
      set(section ? { dragging: section } : { dragging: null, target: null, side: null })
      watchDrag(section !== null)
    },
    setDrop(target, side) {
      set((s) => (s.target === target && s.side === side ? s : { target, side }))
    },
    clear() {
      set({ dragging: null, target: null, side: null })
      watchDrag(false)
    },
  }
})
