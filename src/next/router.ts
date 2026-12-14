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

/** Right-panel peeks opened from inside a conversation. */
export type Peek =
  | { kind: 'agent'; id: string }
  | { kind: 'doc'; id: string }
  | { kind: 'board'; id: string; cardId: string | null }
  | { kind: 'event'; id: string }

export interface Route {
  section: Section
  /** Conversation, whisper, agent, board or document id. */
  id: string | null
  /** Thread root message id (chats only). */
  threadId: string | null
  peek: Peek | null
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

/** Paths this router owns. The admin console has its own router under /admin. */
export function isAppPath(pathname: string): boolean {
  return pathname !== '/admin' && !pathname.startsWith('/admin/')
}

function parsePeek(raw: string | null): Peek | null {
  if (!raw) return null
  const [kind, id, extra] = raw.split(':')
  if (!id) return null
  if (kind === 'agent') return { kind, id }
  if (kind === 'doc') return { kind, id }
  if (kind === 'event') return { kind, id }
  if (kind === 'board') return { kind, id, cardId: extra || null }
  return null
}

function encodePeek(p: Peek): string {
  return p.kind === 'board' ? `board:${p.id}${p.cardId ? `:${p.cardId}` : ''}` : `${p.kind}:${p.id}`
}

export function parseRoute(pathname: string, searchString: string): Route {
  const search = new URLSearchParams(searchString)
  const parts = pathname.split('/').filter(Boolean).map(decodeURIComponent)
  const section = SECTION_SEGMENTS[parts[0] ?? ''] ?? 'chats'
  const id = parts[1] ?? null
  const threadId = section === 'chats' && parts[2] === 't' ? parts[3] ?? null : null
  return { section, id, threadId, peek: parsePeek(search.get('peek')), search }
}

export interface RouteInput {
  section: Section
  id?: string | null
  threadId?: string | null
  peek?: Peek | null
  /** Extra query params (tab, card, event, ...). */
  params?: Record<string, string | null | undefined>
}

export function href(r: RouteInput): string {
  const segment = Object.entries(SECTION_SEGMENTS).find(([, s]) => s === r.section)?.[0] ?? 'c'
  let path = ''
  if (r.section !== 'chats' || r.id) path += `/${segment}`
  if (r.id) path += `/${encodeURIComponent(r.id)}`
  if (r.section === 'chats' && r.id && r.threadId) path += `/t/${encodeURIComponent(r.threadId)}`
  const q = new URLSearchParams()
  if (r.peek) q.set('peek', encodePeek(r.peek))
  for (const [k, v] of Object.entries(r.params ?? {})) if (v) q.set(k, v)
  const qs = q.toString()
  return `${path || '/'}${qs ? `?${qs}` : ''}`
}

/** The same route with some fields changed (keeps peek and params unless told). */
export function withRoute(cur: Route, patch: Partial<RouteInput>): string {
  const params: Record<string, string> = {}
  cur.search.forEach((v, k) => { if (k !== 'peek') params[k] = v })
  return href({
    section: patch.section ?? cur.section,
    id: patch.id !== undefined ? patch.id : cur.id,
    threadId: patch.threadId !== undefined ? patch.threadId : cur.threadId,
    peek: patch.peek !== undefined ? patch.peek : cur.peek,
    params: { ...params, ...patch.params },
  })
}

/* ── Location store ─────────────────────────────────────────────────── */

const NAV_EVENT = 'nx:navigate'
let cachedKey = ''
let cachedRoute: Route = parseRoute('/', '')
/** Depth of history entries this app pushed, so Back can stay in-app. */
let depth = 0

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

export function navigate(to: string, opts: { replace?: boolean } = {}): void {
  if (to === location.pathname + location.search) return
  if (opts.replace) {
    history.replaceState({ nxDepth: depth }, '', to)
  } else {
    depth += 1
    history.pushState({ nxDepth: depth }, '', to)
  }
  window.dispatchEvent(new Event(NAV_EVENT))
}

/** Back within the app when there is in-app history, else go to `fallback`. */
export function goBack(fallback: string): void {
  const stateDepth = (history.state as { nxDepth?: number } | null)?.nxDepth ?? 0
  if (stateDepth > 0) history.back()
  else navigate(fallback, { replace: true })
}

window.addEventListener('popstate', () => {
  depth = (history.state as { nxDepth?: number } | null)?.nxDepth ?? 0
})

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

/* ── Classic projection ─────────────────────────────────────────────── */

let projecting = false
/** The layout the route was last projected for. */
let stackedLayout = false

/**
 * Write the route into `useApp`. App.tsx marks a conversation read only while
 * it is watched, which `mobileStack` says (lib/watching.ts). `stacked` = the
 * phone layout, where the chat is its own screen and is on top only while the
 * URL names a room. On a desktop the chat sits beside the list, so it is on
 * top unless the Settings dialog covers it.
 */
export function projectRoute(route: Route, stacked: boolean): void {
  stackedLayout = stacked
  const s = useApp.getState()
  const isChat = route.section === 'chats' && route.id !== null
  const next: Partial<ReturnType<typeof useApp.getState>> = {
    view: SECTION_VIEW[route.section],
    // Back to the phone's list keeps the room selected, so the chat sliding out
    // still shows its messages.
    selectedConversationId: route.section === 'chats' && (route.id !== null || !stacked) ? route.id : s.selectedConversationId,
    openThread: isChat && route.threadId ? { convoId: route.id!, rootId: route.threadId } : null,
    infoAgentId: route.peek?.kind === 'agent' ? route.peek.id : null,
    openDocumentId: route.peek?.kind === 'doc' ? route.peek.id : null,
    openBoardId: route.peek?.kind === 'board' ? route.peek.id : null,
    openBoardCardId: route.peek?.kind === 'board' ? route.peek.cardId : null,
    openCalendarEventId: route.peek?.kind === 'event' ? route.peek.id : null,
  }
  next.mobileStack = !stacked ? (route.search.has(ME_SHEET) ? 'sheet' : 'chat')
    : !isChat ? 'list'
      : route.search.has(ROOM_SHEET) || route.search.has(SETTINGS_SHEET) ? 'sheet' : 'chat'
  const changed = (Object.keys(next) as Array<keyof typeof next>).some((k) => {
    const a = s[k]
    const b = next[k]
    if (k === 'openThread') return (a as typeof s.openThread)?.rootId !== (b as typeof s.openThread)?.rootId
      || (a as typeof s.openThread)?.convoId !== (b as typeof s.openThread)?.convoId
    return a !== b
  })
  if (!changed) return
  projecting = true
  try {
    useApp.setState(next)
  } finally {
    projecting = false
  }
}

function peekOf(s: ReturnType<typeof useApp.getState>): Peek | null {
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
        // Classic "open in full" buttons set the artifact, then the view.
        const id = section === 'docs' ? s.openDocumentId : section === 'boards' ? s.openBoardId : null
        const params = section === 'calendar' && s.openCalendarEventId ? { event: s.openCalendarEventId }
          : section === 'boards' && s.openBoardCardId ? { card: s.openBoardCardId }
            : undefined
        navigate(href({ section, id, params }))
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
    const peek = peekOf(s)
    if (s.openThread !== prev.openThread) {
      // Opening a thread closes the peek in the same write.
      navigate(withRoute(cur, { threadId: s.openThread?.rootId ?? null, peek }))
      return
    }
    const prevPeek = cur.peek
    const same = (peek === null && prevPeek === null)
      || (peek !== null && prevPeek !== null && encodePeek(peek) === encodePeek(prevPeek))
    if (same) return
    // On a phone the peek is a screen over the page, so closing it steps back,
    // as the Back key does; a pushed entry would bring it back on the next Back.
    if (peek === null && stackedLayout) goBack(withRoute(cur, { peek: null }))
    else navigate(withRoute(cur, { peek, threadId: peek ? null : cur.threadId }))
  })
}

/**
 * Android's Back key (lib/native.ts sends it as `cumora:hardware-back`): close
 * what is on top, then leave the screen, then the section. Left unhandled on
 * the chat list, native code closes the app.
 */
export function handleHardwareBack(e: Event, route: Route, stacked: boolean): void {
  if (e.defaultPrevented) return
  if (route.threadId || route.peek) {
    e.preventDefault()
    goBack(withRoute(route, { threadId: null, peek: null }))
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
  useEffect(() => {
    const onBack = (e: Event) => handleHardwareBack(e, getRoute(), stacked)
    window.addEventListener('cumora:hardware-back', onBack)
    return () => window.removeEventListener('cumora:hardware-back', onBack)
  }, [stacked])
  return bound
}
