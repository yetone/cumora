/**
 * Persistence for the phone tab bar's layout. It lives under `tabBarLayout` in
 * the per-user preferences blob (`GET/PUT /me/preferences` via `usePrefs`), so
 * it follows the account to every device. Nothing writes it but a change the
 * person makes: a screen that shows fewer tabs than the list holds leaves the
 * list alone. Each device also keeps the layout it showed last, and a launch
 * opens on that until the account's preferences arrive.
 */
import { useEffect, useMemo } from 'react'
import { useMe } from '@/stores/auth'
import { usePrefs } from '@/stores/preferences'
import { updateLayoutPref } from './railStore'
import {
  normalizeTabBarLayout, serializeTabBarLayout, TAB_BAR_PREF_KEY,
  type TabBarChange, type TabBarLayout,
} from './tabBarLayout'

const SHOWN_KEY = 'nx.tabBar'

function lastShown(me: string | null): unknown {
  if (!me) return null
  try {
    return JSON.parse(localStorage.getItem(`${SHOWN_KEY}:${me}`) ?? 'null')
  } catch (e) {
    console.warn('[tab bar] could not read the layout shown last', e)
    return null
  }
}

/** Keep what this device shows for `me`, for its next launch. */
export function keepShownTabBar(me: string | null, stored: unknown): void {
  if (!me) return
  try {
    localStorage.setItem(`${SHOWN_KEY}:${me}`, JSON.stringify(stored ?? null))
  } catch (e) {
    console.warn('[tab bar] could not keep the layout shown last', e)
  }
}

/** The layout a screen shows: the account's once its preferences arrived, and
 *  until then the one this device showed last. */
export function shownTabBarLayout(me: string | null, loaded: boolean, stored: unknown): TabBarLayout {
  return normalizeTabBarLayout(loaded ? stored : lastShown(me))
}

export function useTabBarLayout(): TabBarLayout {
  const me = useMe()
  const loaded = usePrefs((s) => s.loaded)
  const stored = usePrefs((s) => s.prefs[TAB_BAR_PREF_KEY])
  useEffect(() => {
    if (loaded) keepShownTabBar(me, stored)
  }, [me, loaded, stored])
  return useMemo(() => shownTabBarLayout(me, loaded, stored), [me, loaded, stored])
}

/** Returns false while preferences have not loaded yet. */
export function updateTabBarLayout(change: TabBarChange): boolean {
  return updateLayoutPref(TAB_BAR_PREF_KEY, (stored) => serializeTabBarLayout(change(normalizeTabBarLayout(stored)), stored))
}
