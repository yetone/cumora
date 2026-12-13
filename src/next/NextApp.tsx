/**
 * The app shell. App.tsx mounts this once the user is signed in; data, auth
 * and WebSocket boot still happen in App.tsx. On a desktop it draws the title
 * strip and the section rail around the screens; on a phone the classic phone
 * host draws the tab bar (TabBar.tsx).
 */
import { useEffect, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { DesktopApp } from '@/desktop/DesktopApp'
import { MobileApp } from '@/mobile/MobileApp'
import { InvitePeopleModal } from '@/components/InvitePeopleModal'
import { WorkspaceSettingsModal } from '@/components/WorkspaceSettingsModal'
import { Avatar } from '@/components/Avatar'
import { api } from '@/api/client'
import { useIsMobile } from '@/lib/utils'
import { isElectron, isMac, isWindows, trafficLightInset } from '@/lib/runtime'
import { useLocaleStore, useT, type MessageKey } from '@/lib/i18n'
import { useAppearanceStore, type Appearance } from '@/lib/theme'
import { useApp } from '@/stores/app'
import { useAuth } from '@/stores/auth'
import { useConversations } from '@/stores/conversations'
import { useDevtools } from '@/stores/devtools'
import { useNativeChrome, useNextDocument } from './document'
import { href, linkClick, navigate, useRoute, useRouteBridge, type Section } from './router'
import { unreadBadge, useDaemonOutdated, useIsOwner, useMeParticipant, useUnreadTotal } from './shellState'
import { Dialog, Menu, TooltipLayer, useMenu, useTooltip } from './ui/primitives'
import { Palette } from './chat/Palette'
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
  useGoneRoomGuard()
  useRecentVisits()
  useEffect(() => bindPressHaptics(), [])
  if (!bound) return null
  return (
    <TooltipLayer>
      {phone ? <MobileApp /> : <DesktopShell />}
      <Palette />
    </TooltipLayer>
  )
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

function DesktopShell() {
  return (
    <div className="nx-app">
      {ownTitleBar && <TitleStrip />}
      <div className="nx-app__body">
        <Rail />
        <main className="nx-main"><DesktopApp /></main>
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
      <MeButton active={route.section === 'me'} />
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
  const [dialog, setDialog] = useState<'invite' | 'settings' | 'create' | null>(null)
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
            { key: 'settings', label: t('company.workspaceSettings'), onSelect: () => setDialog('settings') },
            { key: 'invite', label: t('company.invitePeople', { name: active.name }), onSelect: () => setDialog('invite') },
          ] : []),
          { key: 'create', label: t('company.createNew'), onSelect: () => setDialog('create') },
        ]}
      />
      {dialog === 'invite' && active && (
        <InvitePeopleModal companyId={active.id} companyName={active.name} actorRole={active.role} onClose={() => setDialog(null)} />
      )}
      {dialog === 'settings' && active && (
        <WorkspaceSettingsModal
          company={active}
          companyCount={companies.length}
          onInvite={() => setDialog('invite')}
          onClose={() => setDialog(null)}
        />
      )}
      <CreateWorkspaceDialog open={dialog === 'create'} onClose={() => setDialog(null)} />
    </>
  )
}

function CreateWorkspaceDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT()
  const addCompany = useAuth((s) => s.addCompany)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const close = () => { setName(''); setErr(null); onClose() }
  const submit = async () => {
    const trimmed = name.trim()
    if (!trimmed || busy) return
    setBusy(true)
    setErr(null)
    try {
      const created = await api.createCompany(trimmed)
      navigate(href({ section: 'chats' }), { replace: true })
      addCompany({ id: created.id, name: created.name, slug: created.slug, role: created.role })
      close()
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={open} onClose={close} title={t('company.createNew')}>
      <form className="nx-form" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <input
          className="nx-input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('company.workspaceNamePh')}
          aria-label={t('company.workspaceNamePh')}
          autoFocus
        />
        {err && <p className="nx-form__error" role="alert">{err}</p>}
        <div className="nx-form__actions">
          <button type="button" className="nx-btn nx-btn--outline" onClick={close}>{t('common.cancel')}</button>
          <button type="submit" className="nx-btn nx-btn--primary" disabled={!name.trim() || busy} aria-busy={busy || undefined}>
            {t('company.createBtn')}
          </button>
        </div>
      </form>
    </Dialog>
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

async function signOut(): Promise<void> {
  // Revoke the session on the server before clearing local state, so a leaked
  // token stops working everywhere. Local sign-out still happens offline.
  try { await api.authLogout() } catch (e) { console.warn('[signout] server call failed', e) }
  useAuth.getState().clear()
  location.assign('/')
}

function MeButton({ active }: { active: boolean }) {
  const t = useT()
  const me = useMeParticipant()
  const outdated = useDaemonOutdated()
  const menu = useMenu()
  const tip = useTooltip(outdated ? t('common.daemonOutdatedTip') : me.name)
  return (
    <>
      <button
        type="button"
        className="nx-rail__me"
        data-haptic
        aria-current={active ? 'page' : undefined}
        aria-label={me.name}
        aria-haspopup="menu"
        onClick={(e) => menu.toggleFrom(e.currentTarget)}
        {...tip}
      >
        <Avatar p={me} size={28} showStatus={false} ringColor="var(--sidebar)" />
        {outdated && <span className="nx-rail__alert" aria-hidden />}
      </button>
      <Menu
        open={menu.open}
        anchor={menu.anchor}
        onClose={menu.close}
        entries={[
          ...(outdated ? [{ label: t('common.daemonOutdatedTip') }] : []),
          { key: 'me', label: t('nav.me'), onSelect: () => navigate(href({ section: 'me' })) },
          'sep',
          { key: 'signout', label: t('common.signOut'), danger: true, onSelect: () => void signOut() },
        ]}
      />
    </>
  )
}
