/**
 * URL-first routing.
 *
 * The URL is the only source of truth: every screen, selection, panel and peek
 * is derived from `location`. The one thing kept beside it is the room the
 * chats screen showed last, which the URL forgets when another section opens
 * (see "The selected room" below).
 */
import { useCallback, useEffect, useLayoutEffect, useSyncExternalStore, type MouseEvent } from 'react'
import { bindShellBack } from './hardwareBack'
import { splitScreen } from './splitScreen'

export type Section =
  | 'chats' | 'mail' | 'whispers' | 'boards' | 'calendar' | 'docs'
  | 'shipping' | 'library' | 'observability' | 'convene' | 'me'

/** Query param of the phone's room panel sheet (panel/RightPanel.tsx). */
export const ROOM_SHEET = 'room'
/** Query param of the desktop's Settings, a dialog over the screen it opened
 *  from (sections/me); it names the open group. A phone keeps `/me/<group>`. */
export const ME_SHEET = 'me'

/** True while Settings is open on screen (desktop `?me=` dialog or phone `/me`). */
export function isSettingsOpen(route: Pick<Route, 'section' | 'search'>): boolean {
  return route.section === 'me' || route.search.has(ME_SHEET)
}
/** Query param of the room whose live session `/convene` shows. */
export const CONVENE_ROOM = 'conversation'
/** Query param of Ship's new-feature form. */
export const SHIP_NEW = 'new'

export type AgentTab = 'profile' | 'edit'

/** One level of the panel beside a room (a sheet on a phone): a reply thread
 *  or something a message points at. */
export type Peek =
  | { kind: 'thread'; id: string }
  | { kind: 'agent'; id: string; tab?: AgentTab }
  | { kind: 'doc'; id: string }
  | { kind: 'board'; id: string; cardId: string | null }
  | { kind: 'event'; id: string }

export interface Route {
  section: Section
  /** Conversation, email thread, whisper, agent, board, document or Ship feature id. */
  id: string | null
  /** The panel's levels, bottom first, one repeated `peek` param each. */
  stack: Peek[]
  search: URLSearchParams
}

const SECTION_SEGMENTS: Record<string, Section> = {
  c: 'chats',
  mail: 'mail',
  whispers: 'whispers',
  boards: 'boards',
  calendar: 'calendar',
  docs: 'docs',
  shipping: 'shipping',
  library: 'library',
  observability: 'observability',
  convene: 'convene',
  me: 'me',
}

/** The deepest panel a URL keeps; a deeper link keeps its newest levels. */
const MAX_STACK = 8

/** Paths this router owns. The admin console has its own router under /admin. */
export function isAppPath(pathname: string): boolean {
  return pathname !== '/admin' && !pathname.startsWith('/admin/')
}

/** True for `/` or any path whose leading segment names a current section. */
export function isKnownAppPath(pathname: string): boolean {
  const first = pathname.split('/').filter(Boolean)[0]
  return !first || first in SECTION_SEGMENTS
}

function parsePeek(raw: string): Peek | null {
  const [kind, id, extra] = raw.split(':')
  if (!id) return null
  if (kind === 'thread') return { kind, id }
  if (kind === 'agent') return extra === 'edit' ? { kind, id, tab: 'edit' } : { kind, id }
  if (kind === 'doc') return { kind, id }
  if (kind === 'event') return { kind, id }
  if (kind === 'board') return { kind, id, cardId: extra || null }
  return null
}

export function encodePeek(p: Peek): string {
  if (p.kind === 'board') return `board:${p.id}${p.cardId ? `:${p.cardId}` : ''}`
  if (p.kind === 'agent') return `agent:${p.id}${p.tab === 'edit' ? ':edit' : ''}`
  return `${p.kind}:${p.id}`
}

/** Stable key for the panel body: switching an agent's Profile/Edit tab keeps
 *  the view mounted so the segmented pill glides and the panel does not slide. */
export function peekBodyKey(p: Peek): string {
  return p.kind === 'agent' ? `agent:${p.id}` : encodePeek(p)
}

export function samePeek(a: Peek | null | undefined, b: Peek | null | undefined): boolean {
  return a === b || (!!a && !!b && encodePeek(a) === encodePeek(b))
}

export function parseRoute(pathname: string, searchString: string): Route {
  const search = new URLSearchParams(searchString)
  const parts = pathname.split('/').filter(Boolean).map(decodeURIComponent)
  const known = parts[0] ? SECTION_SEGMENTS[parts[0]] : undefined
  const section = known ?? 'chats'
  const id = known ? (parts[1] ?? null) : null
  // A thread lives in the room the path names.
  const room = section === 'chats' && id !== null
  const stack = search.getAll('peek').map(parsePeek)
    .filter((p): p is Peek => p !== null && (p.kind !== 'thread' || room))
    .slice(-MAX_STACK)
  return { section, id, stack, search }
}

export interface RouteInput {
  section: Section
  id?: string | null
  stack?: Peek[]
  /** Extra query params (tab, card, event, ...). */
  params?: Record<string, string | null | undefined>
}

export function href(r: RouteInput): string {
  const segment = Object.entries(SECTION_SEGMENTS).find(([, s]) => s === r.section)?.[0] ?? 'c'
  let path = ''
  if (r.section !== 'chats' || r.id) path += `/${segment}`
  if (r.id) path += `/${encodeURIComponent(r.id)}`
  const q = new URLSearchParams()
  for (const p of r.stack ?? []) q.append('peek', encodePeek(p))
  for (const [k, v] of Object.entries(r.params ?? {})) if (v) q.set(k, v)
  const qs = q.toString()
  return `${path || '/'}${qs ? `?${qs}` : ''}`
}

/** The same route with some fields changed. Params and the stack stay unless
 *  told, but the stack belongs to the screen in the path, so it goes when the
 *  section or the id changes. */
export function withRoute(cur: Route, patch: Partial<RouteInput>): string {
  const params: Record<string, string> = {}
  cur.search.forEach((v, k) => { if (k !== 'peek') params[k] = v })
  const section = patch.section ?? cur.section
  const id = patch.id !== undefined ? patch.id : cur.id
  const moved = section !== cur.section || id !== cur.id
  return href({ section, id, stack: patch.stack ?? (moved ? [] : cur.stack), params: { ...params, ...patch.params } })
}

/** The screen that shows a document, board or event whole, out of the panel. */
export function fullHref(p: Peek): string | null {
  if (p.kind === 'doc') return href({ section: 'docs', id: p.id })
  if (p.kind === 'board') return href({ section: 'boards', id: p.id, params: { card: p.cardId } })
  if (p.kind === 'event') return href({ section: 'calendar', params: { event: p.id } })
  return null
}

/** A phone lists documents and boards in the Library, opens a document in
 *  the panel sheet and a board as its own screen; a desktop gives each its
 *  own section. A URL of the other layout's kind, from a link or from a
 *  window resized across the phone width, becomes this layout's. The
 *  Library's old calendar tab is Schedule. */
export function layoutHref(route: Route, phone: boolean): string | null {
  if (route.section === 'library') {
    const tab = route.search.get('tab')
    if (tab === 'calendar') return href({ section: 'calendar' })
    const top = route.stack[route.stack.length - 1]
    if (phone) return top?.kind === 'board' ? fullHref(top) : null
    if (top?.kind === 'doc' || top?.kind === 'board') return fullHref(top)
    return href({ section: tab === 'boards' ? 'boards' : 'docs' })
  }
  if (!phone) return null
  if (route.section === 'boards') return route.id === null ? href({ section: 'library', params: { tab: 'boards' } }) : null
  if (route.section !== 'docs') return null
  const stack: Peek[] = route.id === null ? [] : [{ kind: 'doc', id: route.id }]
  return href({ section: 'library', stack, params: { tab: 'documents' } })
}

/* ── Location store ─────────────────────────────────────────────────── */

const NAV_EVENT = 'nx:navigate'
let cachedKey = ''
let cachedRoute: Route = parseRoute('/', '')

/** What the app keeps in each history entry: how many entries it pushed
 *  before this one, and, while the panel is open, the depth of the entry the
 *  panel's own entries started from. An entry a room stacked on itself (its
 *  sheet, its panel, a thread) also holds the depth of the entry that opened
 *  the room. History state survives a reload, which module state would not. */
interface NavState { nxDepth: number; nxFrom?: number; nxRoom?: number; nxMark?: string }

function navState(): NavState {
  const s = history.state as Partial<NavState> | null
  return { nxDepth: s?.nxDepth ?? 0, nxFrom: s?.nxFrom, nxRoom: s?.nxRoom, nxMark: s?.nxMark }
}

/** The mark a screen left on the current history entry with `navigate(…, { mark })`. */
export function historyMark(): string | undefined {
  return navState().nxMark
}

function snapshot(): Route {
  const key = location.pathname + location.search
  if (key !== cachedKey) {
    cachedKey = key
    cachedRoute = parseRoute(location.pathname, location.search)
  }
  return cachedRoute
}

function subscribe(cb: () => void): () => void {
  window.addEventListener('popstate', cb)
  window.addEventListener(NAV_EVENT, cb)
  return () => {
    window.removeEventListener('popstate', cb)
    window.removeEventListener(NAV_EVENT, cb)
  }
}

export function getRoute(): Route {
  return snapshot()
}

export function useRoute(): Route {
  return useSyncExternalStore(subscribe, snapshot, snapshot)
}

/** Whether the chats screen's URL names this room. A row asks about itself, so
 *  a move from room to room re-renders two rows and not every row. */
export function useRoomOpen(id: string): boolean {
  const open = () => {
    const r = snapshot()
    return r.section === 'chats' && r.id === id
  }
  return useSyncExternalStore(subscribe, open, open)
}

/** On a split screen a room takes the place of the one beside the list, so Back
 *  leaves the room for the list as on a phone, whatever opened it: a row, a
 *  menu, the palette, a notification. */
export const swapsRoom = (from: Route, to: Route, split: boolean): boolean =>
  split && from.section === 'chats' && to.section === 'chats' && from.id !== null && to.id !== null && from.id !== to.id

/** The room beside the list on a split screen holds one history entry, with
 *  its sheet and its panel stacked on it. How many entries a move from that
 *  room steps back before it lands: a room, this one again or another, takes
 *  the room's entry, and a move that replaces the room with another screen (a
 *  tab, the list after leaving the room) takes the entry under it, as on a
 *  phone, where no tab shows over a room. A move from the room's sheet to
 *  another section (a meeting started there) replaces the sheet alone, so Back
 *  returns to the room. */
function stepsBack(from: Route, to: Route, s: NavState, replace: boolean): number {
  if (from.section !== 'chats' || from.id === null) return 0
  const opened = s.nxRoom ?? s.nxDepth
  const over = s.nxDepth - opened
  if (to.section !== 'chats' && from.search.has(ROOM_SHEET)) return 0
  if (to.section !== 'chats' || to.id === null) return replace && opened > 0 ? over + 1 : 0
  return to.id !== from.id || chatLayer(to, true) === 'chat' ? over : 0
}

export function navigate(to: string, opts: { replace?: boolean; mark?: string } = {}): void {
  if (to === location.pathname + location.search) return
  const cur = navState()
  const [path, query = ''] = to.split('?')
  const from = getRoute()
  const next = parseRoute(path, query)
  const split = splitScreen()
  const back = split ? stepsBack(from, next, cur, opts.replace === true) : 0
  if (back > 0) {
    if (landing !== null) return
    landing = to
    history.go(-back)
    return
  }
  const replace = opts.replace || swapsRoom(from, next, split)
  const nxDepth = replace ? cur.nxDepth : cur.nxDepth + 1
  const panelled = new URLSearchParams(query).has('peek')
  const nxFrom = !panelled ? undefined : from.stack.length > 0 ? (cur.nxFrom ?? cur.nxDepth) : cur.nxDepth
  const state: NavState = { nxDepth }
  if (nxFrom !== undefined) state.nxFrom = nxFrom
  if (from.section === 'chats' && next.section === 'chats' && next.id !== null && from.id === next.id) state.nxRoom = cur.nxRoom ?? cur.nxDepth
  if (opts.mark !== undefined) state.nxMark = opts.mark
  if (replace) history.replaceState(state, '', to)
  else history.pushState(state, '', to)
  window.dispatchEvent(new Event(NAV_EVENT))
}

/** Back within the app when there is in-app history, else go to `fallback`. */
export function goBack(fallback: string): void {
  if (navState().nxDepth > 0) history.back()
  else navigate(fallback, { replace: true })
}

export function useNavigate(): (to: string, opts?: { replace?: boolean }) => void {
  return useCallback((to: string, opts?: { replace?: boolean }) => navigate(to, opts), [])
}

/** onClick for `<a href>` links: client-side push for plain left clicks, the
 *  browser's own behavior for Cmd/Ctrl/Shift/middle clicks (new tab works). */
export function linkClick(e: MouseEvent<HTMLAnchorElement>, opts: { replace?: boolean } = {}): void {
  if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
  const to = e.currentTarget.getAttribute('href')
  if (!to || !isAppPath(to.split('?')[0])) return
  e.preventDefault()
  navigate(to, opts)
}

/* ── Panel stack ────────────────────────────────────────────────────── */

/** Whether the latest click landed inside the panel (the panel's
 *  onClickCapture, which also sees its portaled menus), so what it opens goes
 *  on top of the stack, even when an opener writes after an await. Every
 *  click clears it first: a window capture listener runs before React's. */
let inPanel = false
if (typeof window !== 'undefined') window.addEventListener('click', () => { inPanel = false }, true)
export function markPanelClick(): void {
  inPanel = true
}

/** The URL a jump back several levels settles on once `history.go` lands. */
let landing: string | null = null

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', () => {
    if (landing === null) return
    const to = landing
    landing = null
    if (to !== location.pathname + location.search) history.replaceState(history.state, '', to)
  })
}

/** Open something in the panel. From inside the panel it goes on top of the
 *  stack (another card of the board on top replaces it); from anywhere else
 *  it starts a new stack. Something already in the stack brings the panel
 *  back to its level. */
export function openPeek(item: Peek): void {
  if (landing !== null) return
  const r = getRoute()
  const at = r.stack.findIndex((p) => samePeek(p, item))
  if (at >= 0) {
    jumpPanel(at + 1)
    return
  }
  const top = r.stack[r.stack.length - 1]
  if (inPanel && top?.kind === 'board' && item.kind === 'board' && top.id === item.id) {
    navigate(withRoute(r, { stack: [...r.stack.slice(0, -1), item] }), { replace: true })
    return
  }
  if (top?.kind === 'agent' && item.kind === 'agent' && top.id === item.id) {
    navigate(withRoute(r, { stack: [...r.stack.slice(0, -1), item] }), { replace: true })
    return
  }
  navigate(withRoute(r, { stack: inPanel ? [...r.stack, item].slice(-MAX_STACK) : [item] }))
}

/** Switch the top agent peek between Profile and Edit without pushing history. */
export function setAgentPeekTab(id: string, tab: AgentTab): void {
  const r = getRoute()
  const top = r.stack[r.stack.length - 1]
  if (!top || top.kind !== 'agent' || top.id !== id) return
  const next: Peek = tab === 'edit' ? { kind: 'agent', id, tab: 'edit' } : { kind: 'agent', id }
  if (samePeek(top, next)) return
  navigate(withRoute(r, { stack: [...r.stack.slice(0, -1), next] }), { replace: true })
}

/** Back to the first `level` items; 0 closes the panel. It walks back through
 *  the entries the panel pushed, so Back afterwards goes where it went before
 *  they were pushed, and a link that opened the stack whole is shortened in
 *  place. */
export function jumpPanel(level: number): void {
  const r = getRoute()
  if (landing !== null || level < 0 || level >= r.stack.length) return
  const target = withRoute(r, { stack: r.stack.slice(0, level) })
  const s = navState()
  const own = s.nxDepth - (s.nxFrom ?? s.nxDepth)
  const steps = level === 0 ? own : Math.min(r.stack.length - level, own)
  if (steps <= 0) {
    navigate(target, { replace: true })
    return
  }
  landing = target
  history.go(-steps)
}

export function popPeek(): void {
  jumpPanel(getRoute().stack.length - 1)
}

export function closePanel(): void {
  jumpPanel(0)
}

/* ── The selected room ──────────────────────────────────────────────── */

/** What a room's chat has on top of it. A phone (`stacked`) shows the chat as
 *  its own screen while the URL names a room, under the room's sheet or the
 *  panel when one is open. A desktop shows the chat beside the list and the
 *  panel, so only the Settings dialog covers it. */
export function chatLayer(route: Route, stacked: boolean): 'list' | 'chat' | 'sheet' {
  if (!stacked) return route.search.has(ME_SHEET) ? 'sheet' : 'chat'
  if (route.section !== 'chats' || route.id === null) return 'list'
  return route.search.has(ROOM_SHEET) || route.stack.length > 0 ? 'sheet' : 'chat'
}

/**
 * `selected` is the room the chats screen shows, or showed last: another
 * section keeps it, so Chats reopens it and its messages stay loaded, and a
 * phone keeps it while its chat slides back to the list. `inView` is the room
 * a person can see right now: that chat, or the email thread Mail shows. Only
 * `inView` may mark messages read: a room that is selected but off screen,
 * under a sheet or behind the list would otherwise mark read what nobody saw,
 * and the server's read cursor never moves back.
 */
interface Rooms { selected: string | null; inView: string | null }

let rooms: Rooms = { selected: null, inView: null }
const roomListeners = new Set<() => void>()

function setRooms(next: Rooms): void {
  if (next.selected === rooms.selected && next.inView === rooms.inView) return
  rooms = next
  for (const cb of roomListeners) cb()
}

function subscribeRooms(cb: () => void): () => void {
  roomListeners.add(cb)
  return () => { roomListeners.delete(cb) }
}

export const selectedRoom = (): string | null => rooms.selected
export const roomInView = (): string | null => rooms.inView

export function useSelectedRoom(): string | null {
  return useSyncExternalStore(subscribeRooms, selectedRoom, selectedRoom)
}

export function useRoomInView(): string | null {
  return useSyncExternalStore(subscribeRooms, roomInView, roomInView)
}

/** Follow the route on screen. A desktop's empty chats screen clears the
 *  selection; a phone's chat list keeps it. An open email thread is in view
 *  but never selected, so the rail's Chats link does not reopen it. */
export function trackRoom(route: Route, stacked: boolean): void {
  const chats = route.section === 'chats'
  // As with a chat: a phone's panel sheet covers the thread, a desktop's
  // panel sits beside it and only Settings covers it.
  const mail = route.section === 'mail' && (stacked ? route.stack.length === 0 : !route.search.has(ME_SHEET))
  setRooms({
    selected: chats && (route.id !== null || !stacked) ? route.id : rooms.selected,
    inView: (chats && chatLayer(route, stacked) === 'chat') || mail ? route.id : null,
  })
}

/** Nothing is selected, as when the person or the workspace changes. */
export function forgetRoom(): void {
  setRooms({ selected: null, inView: null })
}

/** A selected room that is gone (left, deleted, or answering 404) stops being
 *  selected, and the chat list takes its place when the URL shows it. */
export function dropRoom(id: string): void {
  if (rooms.selected !== id) return
  forgetRoom()
  const r = getRoute()
  if (r.section === 'chats' && r.id === id) navigate(href({ section: 'chats' }))
}

/** Open a room from outside the chat list (a push notification, a group just
 *  made). It replaces an empty chats screen, so Back does not return to it. */
export function openRoom(id: string): void {
  const r = getRoute()
  navigate(href({ section: 'chats', id }), { replace: r.section === 'chats' && r.id === null })
}

/**
 * Android's Back key (lib/native.ts sends it as `cumora:hardware-back`): close
 * the panel's top item, then leave the screen, then the section. Left
 * unhandled on the chat list, native code closes the app.
 */
export function handleHardwareBack(e: Event, route: Route, stacked: boolean): void {
  if (e.defaultPrevented) return
  if (route.stack.length > 0) {
    e.preventDefault()
    popPeek()
    return
  }
  if (stacked && route.id) {
    e.preventDefault()
    goBack(href({ section: route.section }))
    return
  }
  if (route.section !== 'chats') {
    e.preventDefault()
    navigate(href({ section: 'chats' }), { replace: true })
  }
}

/** Run by the shell: keeps the selected room in step with the route and
 *  answers Android's Back. Once the shell is gone (signed out, or onboarding
 *  in its place), no room is in view. */
export function useShellRoute(stacked: boolean): void {
  const route = useRoute()
  useLayoutEffect(() => { trackRoom(route, stacked) }, [route, stacked])
  useLayoutEffect(() => () => setRooms({ selected: rooms.selected, inView: null }), [])
  useEffect(() => bindShellBack((e) => handleHardwareBack(e, getRoute(), stacked)), [stacked])
}
