/**
 * The chat list's personal layout in one workspace: custom categories (their
 * order and whether they are hidden), the category each room sits in, the
 * collapsed groups and the order of the pinned tiles. Pure data and pure
 * changes, so one change applies to the copy on screen and again to a fresh
 * server copy (chat/layoutStorage.ts). Imports nothing, so tests load it in node.
 */
export interface Category { id: string; name: string; position: number; hidden: boolean }

export interface RoomLayout {
  /** In list order: by position, then by id. */
  categories: Category[]
  /** Room id → category id. A room in no category sits under Other. */
  roomCategory: Record<string, string>
  /** Group keys: category ids, or OTHER_GROUP. */
  collapsed: string[]
  /** Pinned room ids in tile order. The pins themselves are a room column on the server. */
  pinOrder: string[]
}

/** Group key of the built-in section for rooms in no category. */
export const OTHER_GROUP = 'other'

/** How long a category name may be. */
export const MAX_CATEGORY_NAME = 60

export const EMPTY_LAYOUT: RoomLayout = { categories: [], roomCategory: {}, collapsed: [], pinOrder: [] }

export type LayoutChange = (l: RoomLayout) => RoomLayout

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === 'string' && x !== ''))] : []

const byPosition = (a: Category, b: Category) => a.position - b.position || a.id.localeCompare(b.id)

/** A stored layout, whatever another client or an older version left there,
 *  as a layout the list can draw. A room filed under a category that no longer
 *  exists falls back to Other. */
export function normalizeLayout(raw: unknown): RoomLayout {
  if (!isObject(raw)) return EMPTY_LAYOUT
  const ids = new Set<string>()
  const categories: Category[] = []
  for (const c of Array.isArray(raw.categories) ? raw.categories : []) {
    if (!isObject(c) || typeof c.id !== 'string' || !c.id || ids.has(c.id) || typeof c.name !== 'string') continue
    const name = c.name.trim().slice(0, MAX_CATEGORY_NAME)
    if (!name) continue
    ids.add(c.id)
    const position = typeof c.position === 'number' && Number.isFinite(c.position) ? c.position : categories.length
    categories.push({ id: c.id, name, position, hidden: c.hidden === true })
  }
  categories.sort(byPosition)
  const roomCategory: Record<string, string> = {}
  if (isObject(raw.roomCategory)) {
    for (const [room, category] of Object.entries(raw.roomCategory)) {
      if (typeof category === 'string' && ids.has(category)) roomCategory[room] = category
    }
  }
  return {
    categories,
    roomCategory,
    collapsed: strings(raw.collapsed).filter((k) => k === OTHER_GROUP || ids.has(k)),
    pinOrder: strings(raw.pinOrder),
  }
}

/** What goes into storage. `v` lets a later shape tell this one apart. */
export function serializeLayout(l: RoomLayout) {
  return { v: 1 as const, ...l }
}

/** Drop rooms that no longer exist (left, deleted) from the layout. */
export function pruneRooms(l: RoomLayout, live: ReadonlySet<string>): RoomLayout {
  return {
    ...l,
    roomCategory: Object.fromEntries(Object.entries(l.roomCategory).filter(([room]) => live.has(room))),
    pinOrder: l.pinOrder.filter((id) => live.has(id)),
  }
}

export const addCategory = (c: Category): LayoutChange => (l) => ({
  ...l,
  categories: [...l.categories.filter((x) => x.id !== c.id), c].sort(byPosition),
})

/** A change to a category another device deleted meanwhile changes nothing. */
const patchCategory = (id: string, patch: Partial<Category>): LayoutChange => (l) => ({
  ...l,
  categories: l.categories.map((c) => (c.id === id ? { ...c, ...patch } : c)).sort(byPosition),
})

export const renameCategory = (id: string, name: string) => patchCategory(id, { name })
export const moveCategory = (id: string, position: number) => patchCategory(id, { position })
export const setCategoryHidden = (id: string, hidden: boolean) => patchCategory(id, { hidden })

/** Its rooms go back to Other. */
export const deleteCategory = (id: string): LayoutChange => (l) => ({
  categories: l.categories.filter((c) => c.id !== id),
  roomCategory: Object.fromEntries(Object.entries(l.roomCategory).filter(([, c]) => c !== id)),
  collapsed: l.collapsed.filter((k) => k !== id),
  pinOrder: l.pinOrder,
})

/** File a room under a category, or under Other with null. */
export const moveRoom = (roomId: string, categoryId: string | null): LayoutChange => (l) => {
  const roomCategory = { ...l.roomCategory }
  if (categoryId && l.categories.some((c) => c.id === categoryId)) roomCategory[roomId] = categoryId
  else delete roomCategory[roomId]
  return { ...l, roomCategory }
}

export const setCollapsed = (key: string, collapsed: boolean): LayoutChange => (l) => {
  const rest = l.collapsed.filter((k) => k !== key)
  return { ...l, collapsed: collapsed ? [...rest, key] : rest }
}

export const setPinOrder = (ids: string[]): LayoutChange => (l) => ({ ...l, pinOrder: ids })

/** The position that puts category `id` at `index` among the visible
 *  categories, counted without it: the midpoint of its new neighbours, so a
 *  move rewrites one category. */
export function positionAt(categories: Category[], id: string, index: number): number {
  const rest = categories.filter((c) => !c.hidden && c.id !== id)
  const before = rest[index - 1]?.position
  const after = rest[index]?.position
  // ponytail: each midpoint halves a gap, so about 50 moves into the same gap
  // exhaust a double's precision; renumber every position if anyone gets there.
  if (before === undefined) return after === undefined ? 1 : after - 1
  return after === undefined ? before + 1 : (before + after) / 2
}

/** Where a new category goes: after the last one. */
export function nextPosition(l: RoomLayout): number {
  return l.categories.reduce((max, c) => Math.max(max, c.position), 0) + 1
}

/** Pinned rooms in tile order: the person's own order first, then pins it
 *  does not know yet (pinned on another device, or by another member, since a
 *  pin is shared) in the list's own order. */
export function byTileOrder<T extends { id: string }>(pinned: T[], order: string[]): T[] {
  const rank = new Map(order.map((id, i) => [id, i]))
  return pinned
    .map((c, i) => ({ c, rank: rank.get(c.id) ?? order.length + i }))
    .sort((a, b) => a.rank - b.rank)
    .map((x) => x.c)
}
