/**
 * The viewer's own avatar and menus:
 * - On desktop, RailProfileButton lives at the bottom of the left rail and
 *   opens the profile menu (identity, icon buttons for appearance, language
 *   and Settings, plus Sign out — workspace controls stay in StatusBar.tsx).
 * - On a phone, MeAvatar sits at the top left of every top-level screen and
 *   opens the account sheet (viewer, Settings, appearance, every settings
 *   group, workspace switcher/settings and Sign out).
 * - useAccountMenu also serves the desktop status bar and first-run onboarding
 *   in 'workspace' mode (no personal Settings or Sign out).
 */
import { useCallback, useState, type ReactNode } from 'react'
import { api } from '@/api/client'
import { detectLocale, LOCALES, useLocaleStore, useT, type Locale, type MessageKey } from '@/lib/i18n'
import { useAppearanceStore, type Appearance } from '@/lib/theme'
import { useAuth } from '@/stores/auth'
import type { Participant } from '@/types'
import { accountRows, type AccountMenuKind } from './accountMenu'
import { getRoute, href, isSettingsOpen, ME_SHEET, navigate, useRoute, withRoute } from './router'
import { chooseLocale, GROUP_ICON, GROUP_TITLE, GROUPS, localeLabel, roleKey, useAutoLocale } from './sections/me/parts'
import { CreateWorkspaceDialog, InviteDialog } from './sections/me/workspace'
import { useDaemonOutdated, useMeParticipant } from './shellState'
import { Avatar } from './ui/Avatar'
import { IAlert, ICheck, IExit, IGear, IGlobe, IMonitor, IMoon, ISettings, ISun } from './ui/icons'
import { Menu, Segmented, useMenu, useTooltip, type MenuEntry } from './ui/primitives'

/** Opens Settings on group `group` (Profile by default) over the screen in the URL. */
export const openSettings = (group = 'profile') => navigate(withRoute(getRoute(), { params: { [ME_SHEET]: group } }))

async function signOut(): Promise<void> {
  // Revoke the session on the server before clearing local state, so a leaked
  // token stops working everywhere. Local sign-out still happens offline.
  try { await api.authLogout() } catch (e) { console.warn('[signout] server call failed', e) }
  useAuth.getState().clear()
  location.assign('/')
}

/** The workspace/account menu for one trigger. `onWorkspaceSettings` lets
 *  first-run onboarding open its own settings dialog. */
export function useAccountMenu(kind: AccountMenuKind, onWorkspaceSettings = () => openSettings('workspace')) {
  const t = useT()
  const companies = useAuth((s) => s.companies)
  const activeId = useAuth((s) => s.activeCompanyId)
  const setActive = useAuth((s) => s.setActiveCompany)
  const outdated = useDaemonOutdated()
  const menu = useMenu()
  const [dialog, setDialog] = useState<'invite' | 'create' | null>(null)
  const active = companies.find((c) => c.id === activeId) ?? companies[0] ?? null
  const entries = accountRows(companies, activeId, kind).map((row): MenuEntry => {
    if (row === 'sep') return 'sep'
    switch (row.kind) {
      case 'switchLabel': return { label: t('company.switchWorkspace') }
      case 'workspace': return {
        key: row.company.id,
        label: row.company.name,
        detail: t(roleKey(row.company.role)),
        icon: row.active ? <ICheck /> : undefined,
        onSelect: () => {
          if (row.active) return
          navigate(href({ section: 'chats' }), { replace: true })
          setActive(row.company.id)
        },
      }
      case 'workspaceSettings': return { key: 'workspace', label: t(row.admin ? 'company.workspaceSettings' : 'company.workspaceInfo'), onSelect: onWorkspaceSettings }
      case 'invite': return { key: 'invite', label: t('company.invitePeople', { name: row.company.name }), onSelect: () => setDialog('invite') }
      case 'create': return { key: 'create', label: t('company.createNew'), onSelect: () => setDialog('create') }
    }
    return { key: 'signout', label: t('common.signOut'), icon: <IExit />, danger: true, onSelect: () => void signOut() }
  })
  const layer = (
    <>
      <Menu
        open={menu.open}
        anchor={menu.anchor}
        onClose={menu.close}
        entries={outdated && kind !== 'workspace' ? [{ label: t('common.daemonOutdatedTip') }, ...entries] : entries}
        header={kind === 'phone' ? <SheetHead onClose={menu.close} /> : undefined}
      />
      {active && <InviteDialog company={active} open={dialog === 'invite'} onClose={() => setDialog(null)} />}
      <CreateWorkspaceDialog
        open={dialog === 'create'}
        onClose={() => setDialog(null)}
        onCreated={() => navigate(href({ section: 'chats' }), { replace: true })}
      />
    </>
  )
  return { active, open: menu.open, toggleFrom: menu.toggleFrom, layer, invite: () => setDialog('invite') }
}

export type ProfilePicker = 'appearance' | 'language' | null

function appearanceIcon(appearance: Appearance): JSX.Element {
  return appearance === 'dark' ? <IMoon /> : appearance === 'light' ? <ISun /> : <IMonitor />
}

export interface ProfileMenuEntriesInput {
  picker: ProfilePicker
  appearance: Appearance
  locale: Locale
  autoLocale: boolean
  detectedLocale: Locale
  outdated: boolean
  t: (key: MessageKey, vars?: Record<string, string | number>) => string
  onAppearance: (next: Appearance) => void
  onLocale: (next: Locale | 'auto') => void
  onOpenComputers: () => void
  onSignOut: () => void
}

/** Builds the desktop rail profile menu's selectable rows below its icon bar:
 *  an inline appearance or language picker when expanded, an outdated-daemon
 *  shortcut when needed, and Sign out. Workspace settings live in StatusBar. */
export function profileMenuEntries({
  picker,
  appearance,
  locale,
  autoLocale,
  detectedLocale,
  outdated,
  t,
  onAppearance,
  onLocale,
  onOpenComputers,
  onSignOut,
}: ProfileMenuEntriesInput): MenuEntry[] {
  const entries: MenuEntry[] = []
  if (picker === 'appearance') {
    entries.push(
      { label: t('common.appearance') },
      ...(['system', 'light', 'dark'] as const).map((key): MenuEntry => ({
        key: `appearance-${key}`,
        label: t(`common.appearance.${key}`),
        icon: appearanceIcon(key),
        detail: appearance === key ? <ICheck className="nx-profile-menu__check" /> : undefined,
        onSelect: () => onAppearance(key),
      })),
      'sep',
    )
  } else if (picker === 'language') {
    entries.push(
      { label: t('common.language') },
      {
        key: 'locale-auto',
        label: t('me.language.autoValue', { language: localeLabel(detectedLocale) }),
        detail: autoLocale ? <ICheck className="nx-profile-menu__check" /> : undefined,
        onSelect: () => onLocale('auto'),
      },
      ...LOCALES.map((item): MenuEntry => ({
        key: `locale-${item.code}`,
        label: item.label,
        lang: item.code,
        detail: !autoLocale && locale === item.code ? <ICheck className="nx-profile-menu__check" /> : undefined,
        onSelect: () => onLocale(item.code),
      })),
      'sep',
    )
  } else if (outdated) {
    entries.push(
      {
        key: 'daemon-outdated',
        label: t('common.daemonOutdatedTip'),
        icon: <IAlert />,
        onSelect: onOpenComputers,
      },
      'sep',
    )
  }
  entries.push({
    key: 'signout',
    label: t('common.signOut'),
    icon: <IExit />,
    danger: true,
    onSelect: onSignOut,
  })
  return entries
}

function ProfileActionButton({
  label,
  active,
  expanded,
  hasPopup,
  alert,
  onClick,
  children,
}: {
  label: string
  active?: boolean
  expanded?: boolean
  hasPopup?: 'dialog'
  alert?: boolean
  onClick: () => void
  children: ReactNode
}) {
  const tip = useTooltip(label)
  return (
    <button
      type="button"
      className="nx-profile-menu__btn"
      data-haptic
      aria-label={label}
      aria-expanded={expanded}
      aria-haspopup={hasPopup}
      data-active={active || undefined}
      onClick={onClick}
      {...tip}
    >
      {children}
      {alert && <span className="nx-profile-menu__alert" aria-hidden />}
    </button>
  )
}

/** Header of the desktop rail profile menu: viewer identity and the three
 *  icon-only controls (appearance, language, Settings). */
export function ProfileMenuHeader({
  me,
  email,
  appearance,
  picker,
  settingsOpen,
  outdated,
  onTogglePicker,
  onOpenSettings,
}: {
  me: Participant
  email: string | null
  appearance: Appearance
  picker: ProfilePicker
  settingsOpen: boolean
  outdated: boolean
  onTogglePicker: (next: 'appearance' | 'language') => void
  onOpenSettings: () => void
}) {
  const t = useT()
  return (
    <div className="nx-profile-menu">
      <div className="nx-profile-menu__me">
        <Avatar p={me} size={28} />
        <span className="nx-profile-menu__who">
          <b>{me.name}</b>
          {email && <span>{email}</span>}
        </span>
      </div>
      <div className="nx-profile-menu__actions">
        <ProfileActionButton
          label={t('common.appearance')}
          active={picker === 'appearance'}
          expanded={picker === 'appearance'}
          onClick={() => onTogglePicker('appearance')}
        >
          {appearanceIcon(appearance)}
        </ProfileActionButton>
        <ProfileActionButton
          label={t('common.language')}
          active={picker === 'language'}
          expanded={picker === 'language'}
          onClick={() => onTogglePicker('language')}
        >
          <IGlobe />
        </ProfileActionButton>
        <ProfileActionButton
          label={t('nav.me')}
          active={settingsOpen}
          hasPopup="dialog"
          alert={outdated}
          onClick={onOpenSettings}
        >
          <IGear />
        </ProfileActionButton>
      </div>
    </div>
  )
}

/** Viewer avatar pinned at the bottom of the desktop rail, opening the
 *  profile menu (appearance, language and Settings icon buttons + Sign out). */
export function RailProfileButton() {
  const t = useT()
  const me = useMeParticipant()
  const email = useAuth((s) => s.user?.email ?? null)
  const outdated = useDaemonOutdated()
  const settingsOpen = isSettingsOpen(useRoute())
  const appearance = useAppearanceStore((s) => s.appearance)
  const setAppearance = useAppearanceStore((s) => s.setAppearance)
  const locale = useLocaleStore((s) => s.locale)
  const autoLocale = useAutoLocale()
  const menu = useMenu()
  const [picker, setPicker] = useState<ProfilePicker>(null)
  const close = useCallback(() => {
    setPicker(null)
    menu.close()
  }, [menu])
  const togglePicker = useCallback((next: 'appearance' | 'language') => {
    setPicker((current) => (current === next ? null : next))
  }, [])
  const tip = useTooltip(outdated ? t('common.daemonOutdatedTip') : me.name)
  const entries = profileMenuEntries({
    picker,
    appearance,
    locale,
    autoLocale,
    detectedLocale: detectLocale(),
    outdated,
    t,
    onAppearance: setAppearance,
    onLocale: chooseLocale,
    onOpenComputers: () => openSettings('computers'),
    onSignOut: () => void signOut(),
  })
  return (
    <>
      <button
        type="button"
        className="nx-rail__item nx-rail__avatar"
        data-haptic
        aria-label={outdated ? `${me.name} · ${t('common.daemonOutdatedTip')}` : me.name}
        aria-haspopup="menu"
        aria-expanded={menu.open}
        onClick={(e) => {
          if (menu.open) { close(); return }
          menu.toggleFrom(e.currentTarget)
        }}
        {...tip}
      >
        <Avatar p={me} size={32} />
        {outdated && <span className="nx-self__alert nx-rail__alert" aria-hidden />}
      </button>
      <Menu
        open={menu.open}
        anchor={menu.anchor}
        onClose={close}
        header={(
          <ProfileMenuHeader
            me={me}
            email={email}
            appearance={appearance}
            picker={picker}
            settingsOpen={settingsOpen}
            outdated={outdated}
            onTogglePicker={togglePicker}
            onOpenSettings={() => { close(); openSettings('profile') }}
          />
        )}
        entries={entries}
      />
    </>
  )
}

/** The top of the phone's account sheet: who is signed in where, Settings,
 *  the appearance, and every settings group one tap away. */
function SheetHead({ onClose }: { onClose: () => void }) {
  const t = useT()
  const me = useMeParticipant()
  const company = useAuth((s) => s.companies.find((c) => c.id === s.activeCompanyId) ?? null)
  const outdated = useDaemonOutdated()
  const appearance = useAppearanceStore((s) => s.appearance)
  const setAppearance = useAppearanceStore((s) => s.setAppearance)
  const go = (group?: string) => {
    onClose()
    navigate(href({ section: 'me', id: group ?? null }))
  }
  return (
    <div className="nx-mesheet">
      <div className="nx-mesheet__me">
        <Avatar p={me} size={40} />
        <span className="nx-mesheet__who">
          <b>{me.name}</b>
          {company && <span>{company.name} · {t(roleKey(company.role))}</span>}
        </span>
        <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" data-haptic onClick={() => go()}>
          <ISettings />{t('nav.me')}
        </button>
      </div>
      <Segmented
        label={t('common.appearance')}
        value={appearance}
        onChange={setAppearance}
        items={(['system', 'light', 'dark'] as const).map((k) => ({ key: k, label: t(`common.appearance.${k}`) }))}
      />
      <div className="nx-mesheet__grid">
        {GROUPS.map((k) => (
          <button key={k} type="button" className="nx-mesheet__tile" data-haptic onClick={() => go(k)}>
            <span className="nx-mesheet__icon">
              {GROUP_ICON[k]}
              {k === 'computers' && outdated && <i className="nx-mesheet__alert" role="img" aria-label={t('me.computers.needsUpdate')} />}
            </span>
            {t(GROUP_TITLE[k])}
          </button>
        ))}
      </div>
    </div>
  )
}

/** Phone top-level header avatar opening the full account & settings sheet. */
export function MeAvatar() {
  const t = useT()
  const me = useMeParticipant()
  const outdated = useDaemonOutdated()
  const settingsOpen = isSettingsOpen(useRoute())
  const account = useAccountMenu('phone')
  return (
    <>
      <button
        type="button"
        className="nx-self"
        data-haptic
        aria-current={settingsOpen ? 'page' : undefined}
        aria-label={outdated ? `${me.name} · ${t('common.daemonOutdatedTip')}` : me.name}
        aria-haspopup="menu"
        aria-expanded={account.open}
        onClick={(e) => account.toggleFrom(e.currentTarget)}
      >
        <Avatar p={me} size={32} />
        {outdated && <span className="nx-self__alert" aria-hidden />}
      </button>
      {account.layer}
    </>
  )
}
