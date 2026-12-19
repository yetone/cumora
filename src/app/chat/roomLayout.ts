/**
 * The chat list's personal layout on screen (layoutModel.ts), kept in
 * chat/layoutStorage.ts. Every change applies here first and is then applied
 * again to a fresh server copy, so two devices editing different parts never
 * undo each other. A failed write loads the server's copy back, so the list
 * never keeps a state the server does not have. Until the first load
 * succeeds the layout is read-only.
 */
import { create } from 'zustand'
import { useAuth } from '@/stores/auth'
import { useConversations } from '@/stores/conversations'
import {
  addCategory, deleteCategory, EMPTY_LAYOUT, MAX_CATEGORY_NAME, moveCategory, moveRoom, nextPosition, pruneRooms,
  renameCategory, setCategoryHidden, setCollapsed, setPinOrder, type Category, type LayoutChange, type RoomLayout,
} from './layoutModel'
import { loadLayout, saveLayout } from './layoutStorage'

interface State extends RoomLayout {
  /** idle: not loaded yet; error: the first load failed, so nothing can change. */
  status: 'idle' | 'ready' | 'error'
  /** The room being dragged with a mouse, so drop zones can show themselves. */
  dragging: string | null
  /** The category whose header is being dragged with a mouse. */
  draggingCategory: string | null
  load: () => Promise<void>
  /** Null while the layout is read-only. */
  createCategory: (name: string) => Category | null
  renameCategory: (id: string, name: string) => void
  moveCategory: (id: string, position: number) => void
  setHidden: (id: string, hidden: boolean) => void
  deleteCategory: (id: string) => void
  moveRoom: (roomId: string, categoryId: string | null) => void
  toggleCollapsed: (key: string) => void
  setPinOrder: (ids: string[]) => void
  setDragging: (id: string | null) => void
  setDraggingCategory: (id: string | null) => void
}

const layoutOf = (s: RoomLayout): RoomLayout => ({ categories: s.categories, roomCategory: s.roomCategory, collapsed: s.collapsed, pinOrder: s.pinOrder })
const same = (a: RoomLayout, b: RoomLayout) => JSON.stringify(layoutOf(a)) === JSON.stringify(layoutOf(b))
const epoch = () => useAuth.getState().contextEpoch

function newId(): string {
  // An insecure context (plain-http dev host) has no randomUUID.
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `k-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

/** Rooms that exist, or null while the room list is still loading (a
 *  workspace switch empties it), when nothing may be pruned. `named` counts
 *  as existing: a group made from a category header is filed before the list
 *  reloads with it. */
function liveRooms(named?: string): ReadonlySet<string> | null {
  const s = useConversations.getState()
  if (!s.loaded) return null
  const live = new Set(s.list.map((c) => c.id))
  if (named) live.add(named)
  return live
}

export const useRoomLayout = create<State>((set, get) => {
  /** Writes on their way. The server's copy replaces the one on screen only
   *  when none is left, so a quick second change never flickers back. */
  let pending = 0

  /** `room`: the room the change files, which pruning must keep. */
  const change = (op: LayoutChange, room?: string): boolean => {
    const companyId = useAuth.getState().activeCompanyId
    if (get().status !== 'ready' || !companyId) return false
    const at = epoch()
    set(op(layoutOf(get())))
    const live = liveRooms(room)
    pending++
    saveLayout(companyId, (l) => (live ? pruneRooms(op(l), live) : op(l))).then(
      (stored) => {
        pending--
        if (at === epoch() && pending === 0 && !same(stored, get())) set(stored)
      },
      (e) => {
        pending--
        console.warn('[chat] layout save failed', e)
        if (at === epoch()) void get().load()
      },
    )
    return true
  }

  // The layout belongs to one person in one workspace: drop it the moment
  // either changes, so the next workspace never paints the old categories.
  useAuth.subscribe((s, prev) => {
    if (s.contextEpoch !== prev.contextEpoch) set({ ...EMPTY_LAYOUT, status: 'idle', dragging: null, draggingCategory: null })
  })

  /** Native drag and drop holds back mouse events until it ends, so a
   *  buttonless mousemove means the drag is over, even when the source row
   *  unmounted mid-drag (the list is virtualized) and its dragend never came. */
  const endStaleDrag = (e: MouseEvent) => {
    if (e.buttons !== 0) return
    set({ dragging: null, draggingCategory: null })
    window.removeEventListener('mousemove', endStaleDrag)
  }
  const watchDrag = (active: boolean) => {
    if (active) window.addEventListener('mousemove', endStaleDrag)
    else window.removeEventListener('mousemove', endStaleDrag)
  }

  return {
    ...EMPTY_LAYOUT,
    status: 'idle',
    dragging: null,
    draggingCategory: null,

    async load() {
      const companyId = useAuth.getState().activeCompanyId
      if (!companyId) return
      const at = epoch()
      try {
        const layout = await loadLayout(companyId)
        // Changes made since are newer; they load the server's copy when they settle.
        if (at !== epoch() || pending > 0) return
        if (get().status !== 'ready' || !same(layout, get())) set({ ...layout, status: 'ready' })
      } catch (e) {
        if (at !== epoch()) return
        console.warn('[chat] layout load failed', e)
        // A failed refresh keeps the copy on screen; a failed first load leaves the list read-only.
        if (get().status !== 'ready') set({ status: 'error' })
      }
    },

    createCategory(name) {
      const category = { id: newId(), name: name.trim().slice(0, MAX_CATEGORY_NAME), position: nextPosition(get()), hidden: false }
      return category.name && change(addCategory(category)) ? category : null
    },
    renameCategory: (id, name) => { change(renameCategory(id, name.trim().slice(0, MAX_CATEGORY_NAME))) },
    moveCategory: (id, position) => { change(moveCategory(id, position)) },
    setHidden: (id, hidden) => { change(setCategoryHidden(id, hidden)) },
    deleteCategory: (id) => { change(deleteCategory(id)) },
    moveRoom(roomId, categoryId) {
      if ((get().roomCategory[roomId] ?? null) !== categoryId) change(moveRoom(roomId, categoryId), roomId)
    },
    toggleCollapsed: (key) => { change(setCollapsed(key, !get().collapsed.includes(key))) },
    setPinOrder: (ids) => { change(setPinOrder(ids)) },

    setDragging(id) {
      set({ dragging: id })
      watchDrag(id !== null)
    },
    setDraggingCategory(id) {
      set({ draggingCategory: id })
      watchDrag(id !== null)
    },
  }
})
