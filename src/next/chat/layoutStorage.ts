/**
 * Where the chat list's layout is kept: the `chatLayout` key of the per-user
 * preferences blob (GET/PUT /me/preferences), one entry per workspace id.
 * Nothing else knows this; moving layouts to a server table changes this file
 * alone.
 */
import { usePrefs } from '@/stores/preferences'
import { normalizeLayout, serializeLayout, type LayoutChange, type RoomLayout } from './layoutModel'

const KEY = 'chatLayout'

const byWorkspace = (v: unknown): Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v) ? v as Record<string, unknown> : {}

export async function loadLayout(companyId: string): Promise<RoomLayout> {
  const prefs = await usePrefs.getState().reload()
  return normalizeLayout(byWorkspace(prefs[KEY])[companyId])
}

/** Apply `change` to the server's current copy, keeping other workspaces'
 *  layouts, and store it. Resolves with the layout as stored. */
export async function saveLayout(companyId: string, change: LayoutChange): Promise<RoomLayout> {
  const prefs = await usePrefs.getState().updatePref(KEY, (stored) => {
    const all = byWorkspace(stored)
    return { ...all, [companyId]: serializeLayout(change(normalizeLayout(all[companyId]))) }
  })
  return normalizeLayout(byWorkspace(prefs[KEY])[companyId])
}
