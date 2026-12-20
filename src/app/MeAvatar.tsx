/**
 * The person's own avatar, at the top left of every top-level screen, and the
 * account menu it opens: the workspaces to switch to, the active one's
 * settings (its info for a member), Invite for owners and admins, New
 * workspace, Settings and Sign out. The status bar's workspace chip opens the
 * same menu. On a phone the menu is a sheet that starts with the person, the
 * appearance and every settings group.
 */
import { useState } from 'react'
import { api } from '@/api/client'
import { useT } from '@/lib/i18n'
import { useAppearanceStore } from '@/lib/theme'
import { useAuth } from '@/stores/auth'
import { accountRows, type AccountMenuKind } from './accountMenu'
import { getRoute, href, isSettingsOpen, ME_SHEET, navigate, useRoute, withRoute } from './router'
import { GROUP_ICON, GROUP_TITLE, GROUPS, roleKey } from './sections/me/parts'
import { CreateWorkspaceDialog, InviteDialog } from './sections/me/workspace'
import { useDaemonOutdated, useMeParticipant } from './shellState'
import { Avatar } from './ui/Avatar'
import { ICheck, ISettings } from './ui/icons'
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

/** The account menu for one trigger. `onWorkspaceSettings` lets first-run
 *  onboarding open its own settings dialog. */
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
      case 'settings': return { key: 'me', label: t('nav.me'), onSelect: () => openSettings('profile') }
    }
    return { key: 'signout', label: t('common.signOut'), danger: true, onSelect: () => void signOut() }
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

export function MeAvatar({ phone }: { phone: boolean }) {
  const t = useT()
  const me = useMeParticipant()
  const outdated = useDaemonOutdated()
  const settingsOpen = isSettingsOpen(useRoute())
  const account = useAccountMenu(phone ? 'phone' : 'desktop')
  const tip = useTooltip(outdated ? t('common.daemonOutdatedTip') : me.name, 'below')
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
        {...(phone ? {} : tip)}
      >
        <Avatar p={me} size={32} />
        {outdated && <span className="nx-self__alert" aria-hidden />}
      </button>
      {account.layer}
    </>
  )
}
