/**
 * The app shell. App.tsx mounts this once the user is signed in; data, auth
 * and WebSocket boot still happen in App.tsx. On a desktop it draws the title
 * strip, the section rail and the status bar (StatusBar.tsx) around the
 * screens; on a phone, PhoneShell.tsx
 * draws the screens under the tab bar (TabBar.tsx).
 */
import { lazy, Suspense, useEffect, useLayoutEffect } from 'react'
// The screens load before ./document: the cascade follows import order, and
// their stylesheets have always come before ui.css, which wins the ties.
import { ChatsLayout } from './chat/ChatsLayout'
import { Compose, MailSection } from './sections/mail'
import { AgentSettingsDialog } from './sections/agents/SettingsDialog'
import { BoardsSection } from './sections/boards'
import { CalendarSection } from './sections/calendar'
import { ConveneSection } from './sections/convene'
import { DocsSection } from './sections/docs'
import { WhispersSection } from './sections/whispers'
import { SettingsDialog } from './sections/me'
import { PhoneShell } from './PhoneShell'
import { initPushNotifications } from '@/lib/push'
import { useIsMobile } from '@/lib/utils'
import { useConversations } from '@/stores/conversations'
import { useDevtools } from '@/stores/devtools'
import './document'
import { forgetRoom, href, isKnownAppPath, layoutHref, ME_SHEET, navigate, useRoute, useShellRoute, withRoute, type Section } from './router'
import { Spinner, TooltipLayer } from './ui/primitives'
import { Palette } from './chat/Palette'
import { Rail } from './Rail'
import { StatusBar } from './StatusBar'
import { useRecentRooms, visitRoom } from './chat/recentStore'
import { bindPressHaptics } from './haptics'
import { ownTitleBar, TitleStrip } from './TitleStrip'
import 'glisse/styles.css'
import './styles/shell.css'
import './styles/chat.css'
import './styles/panel.css'

export function AppShell() {
  const phone = useIsMobile()
  useShellRoute(phone)
  useSettingsUrl(phone)
  useLayoutUrl(phone)
  useUnknownPathGuard()
  useGoneRoomGuard()
  useRoomSectionUrl()
  useRecentVisits()
  useDevtoolsGate()
  useEffect(() => bindPressHaptics(), [])
  useEffect(() => bindInputKind(), [])
  useEffect(() => { void initPushNotifications() }, [])
  return (
    <TooltipLayer>
      {phone ? <PhoneShell /> : <DesktopShell />}
      <Palette />
      <Compose phone={phone} />
      <AgentSettingsDialog />
      {!phone && <SettingsDialog />}
    </TooltipLayer>
  )
}

function useDevtoolsGate(): void {
  const section = useRoute().section
  const loaded = useDevtools((s) => s.loaded)
  const enabled = useDevtools((s) => s.enabled)
  useEffect(() => { void useDevtools.getState().load() }, [])
  useEffect(() => {
    if (section === 'observability' && loaded && !enabled) navigate(href({ section: 'chats' }), { replace: true })
  }, [section, loaded, enabled])
}

/** Settings is a dialog on a desktop (`?me=<group>`) and a section on a phone
 *  (`/me/<group>`). A URL of the other kind, from a link or from a window
 *  resized across the phone width, becomes this layout's. */
function useSettingsUrl(phone: boolean): void {
  const route = useRoute()
  const group = route.search.get(ME_SHEET)
  useLayoutEffect(() => {
    if (phone && group !== null) navigate(href({ section: 'me', id: group }), { replace: true })
    if (!phone && route.section === 'me') navigate(href({ section: 'chats', params: { [ME_SHEET]: route.id ?? 'profile' } }), { replace: true })
  }, [phone, group, route.section, route.id])
}

function useLayoutUrl(phone: boolean): void {
  const to = layoutHref(useRoute(), phone)
  useLayoutEffect(() => {
    if (to) navigate(to, { replace: true })
  }, [to])
}

/** Any path whose leading segment does not name a section replaces the URL with Chats. */
function useUnknownPathGuard(): void {
  const route = useRoute()
  useLayoutEffect(() => {
    if (!isKnownAppPath(location.pathname)) navigate(withRoute(route, { section: 'chats', id: null }), { replace: true })
  }, [route])
}

/** Marks the page `data-input="pointer"` after a click or a tap, until Tab or
 *  an arrow key moves focus: focus rings show only then (tokens.css). */
function bindInputKind(): () => void {
  const root = document.documentElement
  const onPointer = () => { root.dataset.input = 'pointer' }
  const onKey = (e: KeyboardEvent) => { if (e.key === 'Tab' || e.key.startsWith('Arrow')) delete root.dataset.input }
  window.addEventListener('pointerdown', onPointer, true)
  window.addEventListener('keydown', onKey, true)
  return () => {
    window.removeEventListener('pointerdown', onPointer, true)
    window.removeEventListener('keydown', onKey, true)
    delete root.dataset.input
  }
}

/** A room URL whose room is gone (deleted, left, another workspace) falls back
 *  to the chat list once the list has loaded. */
function useGoneRoomGuard(): void {
  const route = useRoute()
  const loaded = useConversations((s) => s.loaded)
  const exists = useConversations((s) => route.id === null || s.list.some((c) => c.id === route.id))
  useEffect(() => {
    if (route.section !== 'chats' || !loaded || exists) return
    navigate(href({ section: 'chats' }), { replace: true })
  }, [route.section, loaded, exists])
}

/** An email thread lives in Mail and every other room in chats: a URL that
 *  names one under the other section (an old link) opens it in its own. The
 *  chats screen forgets an email thread, so the rail's Chats link does not
 *  lead back to it. */
function useRoomSectionUrl(): void {
  const route = useRoute()
  const home = useConversations((s) => {
    if (route.section !== 'chats' && route.section !== 'mail') return null
    const c = s.list.find((x) => x.id === route.id)
    return c ? (c.kind === 'email' ? 'mail' : 'chats') : null
  })
  useLayoutEffect(() => {
    if (!home || !route.id || home === route.section) return
    if (home === 'mail') forgetRoom()
    navigate(href({ section: home, id: route.id }), { replace: true })
  }, [home, route.section, route.id])
}

/** Every room opened goes to the front of this device's recent rooms. */
function useRecentVisits(): void {
  const route = useRoute()
  const id = route.section === 'chats' ? route.id : null
  const known = useConversations((s) => id !== null && s.list.some((c) => c.id === id))
  // The list belongs to the person and workspace signed in, which can arrive after the room in the URL.
  const owner = useRecentRooms((s) => s.owner)
  useEffect(() => {
    if (!id || !known) return
    // A workspace switch empties the room list a moment after the URL still
    // names the old room, so the room is recorded only if it is still listed then.
    const t = window.setTimeout(() => {
      if (useConversations.getState().list.some((c) => c.id === id)) visitRoom(id)
    })
    return () => window.clearTimeout(t)
  }, [id, known, owner])
}


const ShippingSection = lazy(() => import('./sections/shipping').then((m) => ({ default: m.ShippingSection })))
const ObservabilitySection = lazy(() => import('./sections/observability').then((m) => ({ default: m.ObservabilitySection })))

function DesktopScreen({ section }: { section: Section }) {
  switch (section) {
    case 'chats': return <ChatsLayout />
    case 'mail': return <MailSection stack={false} />
    case 'boards': return <BoardsSection stack={false} />
    case 'calendar': return <CalendarSection stack={false} />
    case 'docs': return <DocsSection />
    case 'whispers': return <WhispersSection stack={false} />
    case 'convene': return <ConveneSection stack={false} />
    case 'shipping': return <Suspense fallback={<div className="nx-center" aria-busy="true"><Spinner large /></div>}><ShippingSection stack={false} /></Suspense>
    case 'observability': return <Suspense fallback={<div className="nx-center" aria-busy="true"><Spinner large /></div>}><ObservabilitySection stack={false} /></Suspense>
    default: return null
  }
}

function DesktopShell() {
  const section = useRoute().section
  return (
    <div className="nx-app">
      {ownTitleBar && <TitleStrip />}
      <div className="nx-app__body">
        <Rail />
        <main className="nx-main"><DesktopScreen section={section} /></main>
      </div>
      <StatusBar />
    </div>
  )
}
