/**
 * URL-first routing.
 *
 * The URL is the only source of truth: every screen, selection, panel and peek
 * is derived from `location`. Classic screens still read and write `useApp`
 * (App.tsx marks conversations read from `view` + `selectedConversationId` +
 * `mobileStack`, the toast and push handlers call `selectConversation`, message
 * cards call `openDocumentPeek`, ...), so this module keeps `useApp` as a
 * projection of the URL and turns those classic writes back into navigations.
 */
import { useCallback, useEffect, useLayoutEffect, useState, useSyncExternalStore, type MouseEvent } from 'react'
import { useApp } from '@/stores/app'
import type { ViewKey } from '@/types'
import { bindShellBack } from './hardwareBack'

export type Section =
  | 'chats' | 'whispers' | 'agents' | 'boards' | 'calendar' | 'docs'
  | 'shipping' | 'library' | 'observability' | 'convene' | 'me'

/** Query params of the sheets a room opens over its chat: the phone's room
 *  panel (panel/RightPanel.tsx) and the room's settings (panel/EditDialog.tsx). */
export const ROOM_SHEET = 'room'
export const SETTINGS_SHEET = 'settings'
/** Query param of the desktop's Settings, a dialog over the screen it opened
 *  from (sections/me); it names the open group. A phone keeps `/me/<group>`. */
export const ME_SHEET = 'me'
/** Query param of the room whose live session `/convene` shows. */
export const CONVENE_ROOM = 'conversation'
/** Query param of Ship's new-feature form. */
export const SHIP_NEW = 'new'

/** One level of the panel beside a room (a sheet on a phone): a reply thread
 *  or something a message points at. */
export type Peek =
  | { kind: 'thread'; id: string }
  | { kind: 'agent'; id: string }
  | { kind: 'doc'; id: string }
  | { kind: 'board'; id: string; cardId: string | null }
  | { kind: 'event'; id: string }

export interface Route {
  section: Section
  /** Conversation, whisper, agent, board, document or Ship feature id. */
  id: string | null
  /** The panel's levels, bottom first, one repeated `peek` param each. */
  stack: Peek[]
  search: URLSearchParams
}

const SECTION_SEGMENTS: Record<string, Section> = {
  c: 'chats',
  whispers: 'whispers',
  agents: 'agents',
  boards: 'boards',
  calendar: 'calendar',
  docs: 'docs',
  shipping: 'shipping',
  library: 'library',
  observability: 'observability',
  convene: 'convene',
  me: 'me',
}

export const SECTION_VIEW: Record<Section, ViewKey['view']> = {
  chats: 'conversations',
  whispers: 'whispers',
  agents: 'agents',
  boards: 'boards',
  calendar: 'calendar',
  docs: 'documents',
  shipping: 'shipping',
  library: 'library',
  observability: 'observability',
  convene: 'convene',
  me: 'me',
}

const VIEW_SECTION = Object.fromEntries(
  Object.entries(SECTION_VIEW).map(([section, view]) => [view, section]),
) as Record<ViewKey['view'], Section>

/** The deepest panel a URL keeps; a deeper link keeps its newest levels. */
const MAX_STACK = 8

/** Paths this router owns. The admin console has its own router under /admin. */
export function isAppPath(pathname: string): boolean {
  return pathname !== '/admin' && !pathname.startsWith('/admin/')
}

function parsePeek(raw: string): Peek | null {
  const [kind, id, extra] = raw.split(':')
  if (!id) return null
  if (kind === 'thread') return { kind, id }
  if (kind === 'agent') return { kind, id }
  if (kind === 'doc') return { kind, id }
  if (kind === 'event') return { kind, id }
  if (kind === 'board') return { kind, id, cardId: extra || null }
  return null
}

export function encodePeek(p: Peek): string {
  return p.kind === 'board' ? `board:${p.id}${p.cardId ? `:${p.cardId}` : ''}` : `${p.kind}:${p.id}`
}

export function samePeek(a: Peek | null | undefined, b: Peek | null | undefined): boolean {
  return a === b || (!!a && !!b && encodePeek(a) === encodePeek(b))
}

export function parseRoute(pathname: string, searchString: string): Route {
  const search = new URLSearchParams(searchString)
  const parts = pathname.split('/').filter(Boolean).map(decodeURIComponent)
  const section = SECTION_SEGMENTS[parts[0] ?? ''] ?? 'chats'
  const id = parts[1] ?? null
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
 *  panel's own entries started from. History state survives a reload, which
 *  module state would not. */
interface NavState { nxDepth: number; nxFrom?: number; nxMark?: string }

function navState(): NavState {
  const s = history.state as Partial<NavState> | null
  return { nxDepth: s?.nxDepth ?? 0, nxFrom: s?.nxFrom, nxMark: s?.nxMark }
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

export function navigate(to: string, opts: { replace?: boolean; mark?: string } = {}): void {
  if (to === location.pathname + location.search) return
  const cur = navState()
  const nxDepth = opts.replace ? cur.nxDepth : cur.nxDepth + 1
  const panelled = new URLSearchParams(to.split('?')[1] ?? '').has('peek')
  const nxFrom = !panelled ? undefined : getRoute().stack.length > 0 ? (cur.nxFrom ?? cur.nxDepth) : cur.nxDepth
  const state: NavState = { nxDepth }
  if (nxFrom !== undefined) state.nxFrom = nxFrom
  if (opts.mark !== undefined) state.nxMark = opts.mark
  if (opts.replace) history.replaceState(state, '', to)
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
window.addEventListener('click', () => { inPanel = false }, true)
export function markPanelClick(): void {
  inPanel = true
}

/** The URL a jump back several levels settles on once `history.go` lands. */
let landing: string | null = null

window.addEventListener('popstate', () => {
  if (landing === null) return
  const to = landing
  landing = null
  if (to !== location.pathname + location.search) history.replaceState(history.state, '', to)
})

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
  navigate(withRoute(r, { stack: inPanel ? [...r.stack, item].slice(-MAX_STACK) : [item] }))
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

/* ── Classic projection ─────────────────────────────────────────────── */

let projecting = false

/**
 * Write the route into `useApp`. App.tsx marks a conversation read only while
 * it is watched, which `mobileStack` says (lib/watching.ts). `stacked` = the
 * phone layout, where the chat is its own screen and is on top only while the
 * URL names a room and no sheet covers it. On a desktop the chat sits beside
 * the list and the panel, so it is on top unless the Settings dialog covers it.
 * The classic fields hold the panel's top item only.
 */
export function projectRoute(route: Route, stacked: boolean): void {
  const s = useApp.getState()
  const isChat = route.section === 'chats' && route.id !== null
  const top = route.stack[route.stack.length - 1]
  const next: Partial<ReturnType<typeof useApp.getState>> = {
    view: SECTION_VIEW[route.section],
    // Back to the phone's list keeps the room selected, so the chat sliding out
    // still shows its messages.
    selectedConversationId: route.section === 'chats' && (route.id !== null || !stacked) ? route.id : s.selectedConversationId,
    infoAgentId: top?.kind === 'agent' ? top.id : null,
    openDocumentId: top?.kind === 'doc' ? top.id : null,
    openBoardId: top?.kind === 'board' ? top.id : null,
    openBoardCardId: top?.kind === 'board' ? top.cardId : null,
    openCalendarEventId: top?.kind === 'event' ? top.id : null,
  }
  next.mobileStack = !stacked ? (route.search.has(ME_SHEET) ? 'sheet' : 'chat')
    : !isChat ? 'list'
      : route.search.has(ROOM_SHEET) || route.search.has(SETTINGS_SHEET) || route.stack.length > 0 ? 'sheet' : 'chat'
  const changed = (Object.keys(next) as Array<keyof typeof next>).some((k) => s[k] !== next[k])
  if (!changed) return
  projecting = true
  try {
    useApp.setState(next)
  } finally {
    projecting = false
  }
}

function classicTop(s: ReturnType<typeof useApp.getState>): Peek | null {
  return s.infoAgentId ? { kind: 'agent', id: s.infoAgentId }
    : s.openDocumentId ? { kind: 'doc', id: s.openDocumentId }
      : s.openBoardId ? { kind: 'board', id: s.openBoardId, cardId: s.openBoardCardId }
        : s.openCalendarEventId ? { kind: 'event', id: s.openCalendarEventId }
          : null
}

/** Translate writes that classic code makes to `useApp` into navigations. */
export function bindLegacyWrites(): () => void {
  return useApp.subscribe((s, prev) => {
    if (projecting) return
    const cur = snapshot()
    if (s.view !== prev.view || s.selectedConversationId !== prev.selectedConversationId) {
      // A room can change in the background. Only a classic view change requests another section.
      const section = s.view === prev.view ? cur.section : VIEW_SECTION[s.view] ?? 'chats'
      if (section === 'chats') {
        if (s.selectedConversationId !== cur.id || cur.section !== 'chats') {
          // Picking the first room on an empty chats screen replaces it, so Back
          // never lands on a screen that picks a room again.
          const replace = cur.section === 'chats' && cur.id === null && s.selectedConversationId !== null
          navigate(href({ section: 'chats', id: s.selectedConversationId }), { replace })
        }
      } else if (section !== cur.section) {
        navigate(href({ section }))
      }
      return
    }
    // The classic phone shell moves between the chat list and the chat by
    // writing `mobileStack`, and its swipe-back gestures land here.
    if (s.mobileStack !== prev.mobileStack && cur.section === 'chats') {
      // Tapping the room that stayed selected after Back changes only the stack.
      if (!cur.id) {
        if (s.mobileStack === 'chat' && s.selectedConversationId) navigate(href({ section: 'chats', id: s.selectedConversationId }))
      } else if (s.mobileStack === 'list') goBack(href({ section: 'chats' }))
      return
    }
    // A classic opener (an artifact card, a link, a mention chip) writes one
    // field and clears the rest.
    const want = classicTop(s)
    if (want && !samePeek(want, cur.stack[cur.stack.length - 1])) openPeek(want)
  })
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

/**
 * Ties `useApp` to the URL for the screens under it. Returns false until the
 * classic writes are bound, so a screen that writes `useApp` while it mounts
 * is never lost.
 */
export function useRouteBridge(stacked: boolean): boolean {
  const route = useRoute()
  const [bound, setBound] = useState(false)
  useLayoutEffect(() => {
    const off = bindLegacyWrites()
    setBound(true)
    return off
  }, [])
  useLayoutEffect(() => { projectRoute(route, stacked) }, [route, stacked])
  useEffect(() => bindShellBack((e) => handleHardwareBack(e, getRoute(), stacked)), [stacked])
  return bound
}
