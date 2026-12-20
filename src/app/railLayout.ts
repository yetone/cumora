/**
 * The desktop section rail's personal layout: custom order and hidden sections.
 * Pure data and pure changes, so one change applies to the copy on screen and
 * again to a fresh server copy (`railStore.ts` via `/me/preferences`).
 * Imports nothing at runtime, so node:test loads it directly.
 */
import type { Section } from './router'

/** Canonical section order of the desktop rail. */
export const DEFAULT_RAIL_ORDER = [
  'chats',
  'mail',
  'whispers',
  'shipping',
  'observability',
  'boards',
  'calendar',
  'docs',
  'agents',
] as const

export type RailSection = (typeof DEFAULT_RAIL_ORDER)[number]

/** Key in the per-user preferences blob (`GET/PUT /me/preferences`). */
export const RAIL_PREF_KEY = 'railLayout'

export interface RailLayout {
  /** Custom section order. Missing sections append in DEFAULT_RAIL_ORDER. */
  order: RailSection[]
  /** Sections hidden from the rail. */
  hidden: RailSection[]
}

export const DEFAULT_RAIL_LAYOUT: RailLayout = { order: [], hidden: [] }

export type RailLayoutChange = (layout: RailLayout) => RailLayout

const VALID_SECTIONS: ReadonlySet<string> = new Set(DEFAULT_RAIL_ORDER)

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

function uniqueSections(v: unknown): RailSection[] {
  if (!Array.isArray(v)) return []
  const seen = new Set<RailSection>()
  const out: RailSection[] = []
  for (const item of v) {
    if (typeof item !== 'string' || !VALID_SECTIONS.has(item)) continue
    const section = item as RailSection
    if (seen.has(section)) continue
    seen.add(section)
    out.push(section)
  }
  return out
}

/** Normalize whatever another client or older version stored under `railLayout`. */
export function normalizeRailLayout(raw: unknown): RailLayout {
  if (!isObject(raw)) return DEFAULT_RAIL_LAYOUT
  return {
    order: uniqueSections(raw.order),
    hidden: uniqueSections(raw.hidden),
  }
}

/** Stored shape in `/me/preferences`. `v` lets future versions tell this one apart. */
export function serializeRailLayout(layout: RailLayout) {
  return { v: 1 as const, order: layout.order, hidden: layout.hidden }
}

/** Full canonical order of every rail section: stored order first, then any
 *  unlisted or newly added sections in DEFAULT_RAIL_ORDER. */
export function fullRailOrder(layout: RailLayout): RailSection[] {
  const seen = new Set<RailSection>(layout.order)
  const rest = DEFAULT_RAIL_ORDER.filter((s) => !seen.has(s))
  return [...layout.order, ...rest]
}

/** Split currently available sections (gated by workspace role / devtools)
 *  into visible and hidden lists, both in the user's order. */
export function partitionRailSections(
  available: readonly RailSection[],
  layout: RailLayout,
): { visible: RailSection[]; hidden: RailSection[] } {
  const allowed = new Set<RailSection>(available)
  const hiddenSet = new Set<RailSection>(layout.hidden)
  const ordered = fullRailOrder(layout).filter((s) => allowed.has(s))
  return {
    visible: ordered.filter((s) => !hiddenSet.has(s)),
    hidden: ordered.filter((s) => hiddenSet.has(s)),
  }
}

/** True when any available section is hidden or their order differs from default. */
export function isRailCustomized(available: readonly RailSection[], layout: RailLayout): boolean {
  const allowed = new Set<RailSection>(available)
  const { hidden } = partitionRailSections(available, layout)
  if (hidden.length > 0) return true
  const current = fullRailOrder(layout).filter((s) => allowed.has(s))
  const expected = DEFAULT_RAIL_ORDER.filter((s) => allowed.has(s))
  return current.length !== expected.length || current.some((s, i) => s !== expected[i])
}

export const hideRailSection = (section: RailSection): RailLayoutChange => (layout) =>
  layout.hidden.includes(section) ? layout : { ...layout, hidden: [...layout.hidden, section] }

export const showRailSection = (section: RailSection): RailLayoutChange => (layout) =>
  layout.hidden.includes(section) ? { ...layout, hidden: layout.hidden.filter((s) => s !== section) } : layout

export const showAllRailSections = (available: readonly RailSection[]): RailLayoutChange => (layout) => {
  const allowed = new Set<RailSection>(available)
  const next = layout.hidden.filter((s) => !allowed.has(s))
  return next.length === layout.hidden.length ? layout : { ...layout, hidden: next }
}

/** Place `section` immediately before or after `target` in the full order,
 *  preserving the relative positions of hidden and unavailable sections. */
export const placeRailSection = (
  section: RailSection,
  target: RailSection,
  side: 'before' | 'after',
): RailLayoutChange => (layout) => {
  if (section === target) return layout
  const order = fullRailOrder(layout).filter((s) => s !== section)
  const at = order.indexOf(target)
  if (at < 0) return layout
  order.splice(side === 'after' ? at + 1 : at, 0, section)
  return { ...layout, order }
}

/** Move `section` one visible slot up (-1) or down (+1) by swapping it with
 *  its adjacent visible neighbor, keeping hidden and unavailable sections at
 *  their exact positions so moving up then down is an exact round trip. */
export const moveRailSection = (
  available: readonly RailSection[],
  section: RailSection,
  direction: -1 | 1,
): RailLayoutChange => (layout) => {
  const { visible } = partitionRailSections(available, layout)
  const from = visible.indexOf(section)
  const to = from + direction
  if (from < 0 || to < 0 || to >= visible.length) return layout
  const neighbor = visible[to]
  const order = fullRailOrder(layout)
  const i = order.indexOf(section)
  const j = order.indexOf(neighbor)
  if (i < 0 || j < 0) return layout
  ;[order[i], order[j]] = [order[j], order[i]]
  return { ...layout, order }
}

export const resetRailLayout = (): RailLayoutChange => () => DEFAULT_RAIL_LAYOUT

/** Which section to navigate to after hiding `hiding`: the first remaining
 *  visible section when hiding the active section, or null when staying put
 *  (different active section, or no visible sections left). */
export function nextSectionAfterHide(
  available: readonly RailSection[],
  layout: RailLayout,
  hiding: RailSection,
  activeSection: Section,
): RailSection | null {
  if (activeSection !== hiding) return null
  const { visible } = partitionRailSections(available, hideRailSection(hiding)(layout))
  return visible[0] ?? null
}

/** Drop indicator side for hovering `target` while dragging `dragging`,
 *  returning null when dropping there would leave the visible order unchanged. */
export function railDropSide(
  visible: readonly RailSection[],
  dragging: RailSection | null,
  target: RailSection,
  side: 'before' | 'after',
): 'before' | 'after' | null {
  if (!dragging || dragging === target) return null
  const from = visible.indexOf(dragging)
  const to = visible.indexOf(target)
  if (from < 0 || to < 0) return null
  if (side === 'before' && from === to - 1) return null
  if (side === 'after' && from === to + 1) return null
  return side
}
