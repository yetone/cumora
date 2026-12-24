/**
 * The phone tab bar's personal layout: the sections that are tabs after Chats,
 * in order. One list serves every screen of the account, and each screen shows
 * as many of its tabs as fit (`tabBarLimit`). Pure data and pure changes, so
 * one change applies to the copy on screen and again to a fresh server copy
 * (`tabBarStore.ts` via `/me/preferences`). Imports nothing at runtime, so
 * node:test loads it directly.
 */
import type { RailSection } from './railLayout'

/** Key in the per-user preferences blob (`GET/PUT /me/preferences`). */
export const TAB_BAR_PREF_KEY = 'tabBarLayout'

/** From this size on, a screen is an unfolded foldable or a tablet: Android's `sw600dp`. */
export const TABLET_MIN = 600

export const WIDE_TAB_BAR_QUERY = `(min-width: ${TABLET_MIN}px)`

/** How many tabs a screen shows, Chats included. A split screen's bar lies
 *  under the chat list (`column`), which is narrower than a phone. */
export const tabBarLimit = (wide: boolean, column = false): number => (column ? 3 : wide ? 6 : 4)

export interface TabBarLayout {
  /** The tabs after Chats. A section this viewer or this build cannot show
   *  keeps its place and is skipped on screen. */
  tabs: string[]
}

export const DEFAULT_TAB_BAR_LAYOUT: TabBarLayout = { tabs: ['boards'] }

export type TabBarChange = (layout: TabBarLayout) => TabBarLayout

/** The screen a layout is shown on. */
export interface TabBarView {
  /** The sections this viewer may open. */
  available: readonly RailSection[]
  /** `tabBarLimit` of the screen. */
  limit: number
}

/** The More sheet's order. A section it does not name comes after these. */
const MORE_ORDER: readonly RailSection[] = ['mail', 'whispers', 'shipping', 'calendar', 'docs', 'boards', 'observability']

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/** Read whatever another client or version stored under `tabBarLayout`. An
 *  empty list is a bar with Chats alone, not a missing layout. */
export function normalizeTabBarLayout(raw: unknown): TabBarLayout {
  if (!isObject(raw) || !Array.isArray(raw.tabs)) return DEFAULT_TAB_BAR_LAYOUT
  const tabs = raw.tabs.filter((id): id is string => typeof id === 'string' && id !== 'chats')
  return { tabs: [...new Set(tabs)] }
}

/** Stored shape in `/me/preferences`. What `stored` holds beyond the tabs
 *  stays, so a field a newer version added survives this one's write. */
export function serializeTabBarLayout(layout: TabBarLayout, stored?: unknown) {
  return { ...(isObject(stored) ? stored : {}), v: 1 as const, tabs: layout.tabs }
}

/** What one screen shows. Sections the viewer may not open are skipped before
 *  the list is cut to the screen's limit, so they take no place on the bar. */
export function splitTabBar(view: TabBarView, layout: TabBarLayout) {
  const stored = layout.tabs.flatMap((id) => view.available.find((s) => s === id) ?? [])
  const tabs: RailSection[] = ['chats', ...stored.slice(0, view.limit - 1)]
  const rest = view.available.filter((s) => !tabs.includes(s))
  return {
    /** Chats, then the stored tabs that fit this screen. */
    tabs,
    /** Stored tabs that did not fit. They are tabs on a wider screen. */
    overflow: stored.slice(view.limit - 1),
    /** Every other section, `overflow` included, in the More sheet's order. */
    more: [...MORE_ORDER.filter((s) => rest.includes(s)), ...rest.filter((s) => !MORE_ORDER.includes(s))],
  }
}

/** Make `section` a tab before the tab `before`, or after the last tab on
 *  screen when `before` is null or no tab. A section that is a tab moves. */
export const placeTab = (view: TabBarView, section: RailSection, before: RailSection | null): TabBarChange => (layout) => {
  const tabs = layout.tabs.filter((id) => id !== section)
  let at = before === null ? -1 : tabs.indexOf(before)
  if (at < 0) {
    const shown = splitTabBar(view, { tabs }).tabs
    at = tabs.indexOf(shown[shown.length - 1]) + 1
  }
  tabs.splice(at, 0, section)
  return { tabs }
}

/** Put `section` where the tab `target` is. `target` leaves the bar, or takes
 *  the place `section` had when both are tabs. */
export const replaceTab = (view: TabBarView, section: RailSection, target: RailSection): TabBarChange => (layout) => {
  const to = layout.tabs.indexOf(target)
  if (to < 0) return placeTab(view, section, null)(layout)
  const tabs = [...layout.tabs]
  const from = tabs.indexOf(section)
  tabs[to] = section
  if (from >= 0) tabs[from] = target
  return { tabs }
}

export const removeTab = (section: RailSection): TabBarChange => (layout) =>
  layout.tabs.includes(section) ? { tabs: layout.tabs.filter((id) => id !== section) } : layout

/** Move a tab one place left (-1) or right (+1) among the tabs on screen.
 *  Sections that are not on screen keep their places in the list. */
export const moveTab = (view: TabBarView, section: RailSection, direction: -1 | 1): TabBarChange => (layout) => {
  const shown = splitTabBar(view, layout).tabs
  const from = shown.indexOf(section)
  const neighbor = shown[from + direction]
  if (from < 1 || !neighbor || neighbor === 'chats') return layout
  return replaceTab(view, section, neighbor)(layout)
}

export const resetTabBar = (): TabBarChange => () => DEFAULT_TAB_BAR_LAYOUT

/** Where a tab is along the bar, measured when a drag lifts. */
export interface TabSpan { section: RailSection; start: number; end: number }

export type TabDrop =
  /** Becomes a tab before `before`, or the last tab on screen. The drop line goes at `line`. */
  | { kind: 'place'; before: RailSection | null; line: number }
  | { kind: 'replace'; target: RailSection }
  | { kind: 'remove' }

/**
 * What letting go at `x` over the bar does with the dragged section. A tab
 * moves. Another section becomes a tab while the bar has room, and replaces
 * the nearest tab when it is full. Nothing goes before Chats, and a tab let go
 * where it is does nothing.
 */
export function barDrop(view: TabBarView, layout: TabBarLayout, dragged: RailSection, spans: readonly TabSpan[], x: number): TabDrop | null {
  const { tabs, overflow } = splitTabBar(view, layout)
  const others = spans.filter((s) => s.section !== dragged)
  const from = tabs.indexOf(dragged)
  if (from < 0 && tabs.length >= view.limit) {
    const away = (s: TabSpan) => Math.max(s.start - x, x - s.end, 0)
    const target = others.slice(1).reduce<TabSpan | null>((best, s) => (best && away(best) <= away(s) ? best : s), null)
    return target && { kind: 'replace', target: target.section }
  }
  const slot = Math.max(1, others.filter((s) => (s.start + s.end) / 2 < x).length)
  if (slot === from) return null
  const next = others[slot]
  return {
    kind: 'place',
    before: next?.section ?? overflow.find((s) => s !== dragged) ?? null,
    line: next ? next.start : others[others.length - 1].end,
  }
}

/** How far above the bar a drop still lands on it. */
export const BAR_REACH = 24

/** Where the More sheet, the bar and its tabs are on screen, measured when a drag lifts. */
export interface DragBounds {
  sheet: { left: number; right: number; top: number }
  bar: { left: number; top: number }
  spans: readonly TabSpan[]
}

/**
 * What letting go at (`x`, `y`) does with the dragged section. From
 * `BAR_REACH` above the bar down, it drops on the bar. Higher up, a tab let go
 * over the sheet leaves the bar, and any other section stays where it was.
 */
export function dropAt(view: TabBarView, layout: TabBarLayout, dragged: RailSection, bounds: DragBounds, x: number, y: number): TabDrop | null {
  if (y >= bounds.bar.top - BAR_REACH) return barDrop(view, layout, dragged, bounds.spans, x)
  const inSheet = x >= bounds.sheet.left && x <= bounds.sheet.right && y >= bounds.sheet.top
  return inSheet && splitTabBar(view, layout).tabs.includes(dragged) ? { kind: 'remove' } : null
}
