/**
 * The app shell. App.tsx mounts this once the user is signed in; data, auth
 * and WebSocket boot still happen in App.tsx. On a desktop it draws the title
 * strip and the section rail around the screens; on a phone, PhoneShell.tsx
 * draws the screens under the tab bar (TabBar.tsx).
 */
import { lazy, Suspense, useEffect, useLayoutEffect, useState, type MouseEvent as ReactMouseEvent } from 'react'
// The screens load before ./document: the cascade follows import order, and
// their stylesheets have always come before ui.css, which wins the ties.
import { EmailComposer } from '@/components/EmailComposer'
import { ChatsLayout } from './chat/ChatsLayout'
import { AgentsSection } from './sections/agents'
import { BoardsSection } from './sections/boards'
import { CalendarSection } from './sections/calendar'
import { ConveneSection } from './sections/convene'
import { DocsSection } from './sections/docs'
import { WhispersSection } from './sections/whispers'
import { SettingsDialog } from './sections/me'
import { PhoneShell } from './PhoneShell'
import { initPushNotifications } from '@/lib/push'
import { useIsMobile } from '@/lib/utils'
import { isElectron, isMac, isWindows, trafficLightInset } from '@/lib/runtime'
import { useLocaleStore, useT, type MessageKey } from '@/lib/i18n'
import { useAppearanceStore, type Appearance } from '@/lib/theme'
import { useApp } from '@/stores/app'
import { useAuth } from '@/stores/auth'
import { useConversations } from '@/stores/conversations'
import { useDevtools } from '@/stores/devtools'
import { useNativeChrome, useNextDocument } from './document'
import { href, layoutHref, linkClick, ME_SHEET, navigate, useRoute, useRouteBridge, type Section } from './router'
import { unreadBadge, useIsOwner, useUnreadTotal } from './shellState'
import { Menu, Spinner, TooltipLayer, useMenu, useTooltip } from './ui/primitives'
import { Palette } from './chat/Palette'
import { openSettings } from './MeAvatar'
import { CreateWorkspaceDialog, InviteDialog } from './sections/me/workspace'
import { useRecentRooms, visitRoom } from './chat/recentStore'
import { bindPressHaptics } from './haptics'
import {
  IAgents, IBoard, ICalendar, IChat, ICheck, IDoc, IMonitor, IMoon, IObserve, IShip, ISun, IWhisper,
} from './ui/icons'
import 'glisse/styles.css'
import './styles/shell.css'
import './styles/chat.css'
import './styles/panel.css'

export function NextApp() {
  useNextDocument()
  useNativeChrome()
  const phone = useIsMobile()
  const bound = useRouteBridge(phone)
  useSettingsUrl(phone)
  useLayoutUrl(phone)
  useGoneRoomGuard()
  useRecentVisits()
  useDevtoolsGate()
  useEffect(() => bindPressHaptics(), [])
  useEffect(() => bindInputKind(), [])
  useEffect(() => { void initPushNotifications() }, [])
  if (!bound) return null
  return (
    <TooltipLayer>
      {phone ? <PhoneShell /> : <DesktopShell />}
      <Palette />
      {!phone && (
        <>
          <EmailComposer />
          <SettingsDialog />
        </>
      )}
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

/** The title strip exists where the desktop app draws its own window frame. */
const ownTitleBar = isElectron && (isMac || isWindows)

const ShippingSection = lazy(() => import('./sections/shipping').then((m) => ({ default: m.ShippingSection })))
const ObservabilitySection = lazy(() => import('./sections/observability').then((m) => ({ default: m.ObservabilitySection })))

function DesktopScreen({ section }: { section: Section }) {
  switch (section) {
    case 'chats': return <ChatsLayout />
    case 'agents': return <AgentsSection stack={false} />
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
    </div>
  )
}

/** What you drag the window by. It keeps clear of the macOS traffic lights and
 *  holds the App and Edit menus on Windows, whose title bar it replaces. */
function TitleStrip() {
  const t = useT()
  const locale = useLocaleStore((s) => s.locale)
  const showMenu = (menu: 'app' | 'edit', e: ReactMouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    void window.cumora?.window?.showMenu({ menu, locale, x: r.left, y: r.bottom })
  }
  return (
    <div className="nx-titlestrip" style={{ paddingLeft: Math.max(8, trafficLightInset) }}>
      {isWindows && (
        <>
          <button type="button" className="nx-titlestrip__menu" aria-haspopup="menu" onClick={(e) => showMenu('app', e)}>{t('common.applicationMenu')}</button>
          <button type="button" className="nx-titlestrip__menu" aria-haspopup="menu" onClick={(e) => showMenu('edit', e)}>{t('common.editMenu')}</button>
        </>
      )}
    </div>
  )
}

interface NavItem { section: Section; label: MessageKey; icon: JSX.Element }

const NAV: NavItem[] = [
  { section: 'chats', label: 'nav.chats', icon: <IChat /> },
  { section: 'whispers', label: 'nav.whispers', icon: <IWhisper /> },
  { section: 'shipping', label: 'nav.ship', icon: <IShip /> },
  { section: 'observability', label: 'nav.observe', icon: <IObserve /> },
  { section: 'boards', label: 'nav.boards', icon: <IBoard /> },
  { section: 'calendar', label: 'nav.calendar', icon: <ICalendar /> },
  { section: 'docs', label: 'nav.docs', icon: <IDoc /> },
  { section: 'agents', label: 'nav.agents', icon: <IAgents /> },
]

/** Whispers are for the workspace owner (the server gates them), observability
 *  for workspaces with devtools on. */
function useNav(): NavItem[] {
  const owner = useIsOwner()
  const devtools = useDevtools((s) => s.enabled)
  return NAV.filter((n) => (n.section !== 'whispers' || owner) && (n.section !== 'observability' || devtools))
}

function Rail() {
  const t = useT()
  const nav = useNav()
  const route = useRoute()
  return (
    <nav className="nx-rail" aria-label={t('nav.sections')}>
      <WorkspaceButton />
      <div className="nx-rail__items">
        {nav.map((item) => <RailLink key={item.section} item={item} active={route.section === item.section} />)}
      </div>
      <AppearanceButton />
    </nav>
  )
}

function RailLink({ item, active }: { item: NavItem; active: boolean }) {
  const t = useT()
  const tip = useTooltip(t(item.label))
  const unread = useUnreadTotal()
  // Coming back to chats reopens the room that was open, as the classic rail did.
  const room = useApp((s) => s.selectedConversationId)
  return (
    <a
      href={href({ section: item.section, id: item.section === 'chats' ? room : null })}
      onClick={linkClick}
      className="nx-rail__item"
      data-haptic
      aria-current={active ? 'page' : undefined}
      aria-label={t(item.label)}
      {...tip}
    >
      {item.icon}
      {item.section === 'chats' && unread > 0 && <span className="nx-badge nx-rail__badge">{unreadBadge(unread)}</span>}
    </a>
  )
}

function WorkspaceButton() {
  const t = useT()
  const companies = useAuth((s) => s.companies)
  const activeId = useAuth((s) => s.activeCompanyId)
  const setActive = useAuth((s) => s.setActiveCompany)
  const active = companies.find((c) => c.id === activeId) ?? companies[0] ?? null
  const menu = useMenu()
  const tip = useTooltip(active?.name ?? t('nav.workspace'), 'below')
  const [dialog, setDialog] = useState<'invite' | 'create' | null>(null)
  const admin = active !== null && (active.role === 'owner' || active.role === 'admin')
  return (
    <>
      <button
        type="button"
        className="nx-rail__ws"
        aria-label={t('nav.workspace')}
        aria-haspopup="menu"
        onClick={(e) => menu.toggleFrom(e.currentTarget)}
        {...tip}
      >
        {(active?.name ?? '·').slice(0, 1).toUpperCase()}
      </button>
      <Menu
        open={menu.open}
        anchor={menu.anchor}
        onClose={menu.close}
        entries={[
          { label: t('company.switchWorkspace') },
          ...companies.map((c) => ({
            key: c.id,
            label: c.name,
            detail: c.role,
            icon: c.id === active?.id ? <ICheck /> : undefined,
            onSelect: () => {
              if (c.id === active?.id) return
              navigate(href({ section: 'chats' }), { replace: true })
              setActive(c.id)
            },
          })),
          'sep',
          ...(admin && active ? [
            { key: 'settings', label: t('company.workspaceSettings'), onSelect: () => openSettings('workspace') },
            { key: 'invite', label: t('company.invitePeople', { name: active.name }), onSelect: () => setDialog('invite') },
          ] : []),
          { key: 'create', label: t('company.createNew'), onSelect: () => setDialog('create') },
        ]}
      />
      {active && <InviteDialog company={active} open={dialog === 'invite'} onClose={() => setDialog(null)} />}
      <CreateWorkspaceDialog
        open={dialog === 'create'}
        onClose={() => setDialog(null)}
        onCreated={() => navigate(href({ section: 'chats' }), { replace: true })}
      />
    </>
  )
}

/** System / Light / Dark, one click from anywhere on a desktop. */
function AppearanceButton() {
  const t = useT()
  const appearance = useAppearanceStore((s) => s.appearance)
  const setAppearance = useAppearanceStore((s) => s.setAppearance)
  const menu = useMenu()
  const tip = useTooltip(t('common.appearance'))
  const icon = appearance === 'dark' ? <IMoon /> : appearance === 'light' ? <ISun /> : <IMonitor />
  const option = (key: Appearance, label: MessageKey, glyph: JSX.Element) => ({
    key,
    label: t(label),
    icon: appearance === key ? <ICheck /> : glyph,
    onSelect: () => setAppearance(key),
  })
  return (
    <>
      <button
        type="button"
        className="nx-rail__item"
        aria-label={t('common.appearance')}
        aria-haspopup="menu"
        onClick={(e) => menu.toggleFrom(e.currentTarget)}
        {...tip}
      >
        {icon}
      </button>
      <Menu
        open={menu.open}
        anchor={menu.anchor}
        onClose={menu.close}
        entries={[
          { label: t('common.appearance') },
          option('system', 'common.appearance.system', <IMonitor />),
          option('light', 'common.appearance.light', <ISun />),
          option('dark', 'common.appearance.dark', <IMoon />),
        ]}
      />
    </>
  )
}
