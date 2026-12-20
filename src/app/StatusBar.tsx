/**
 * The desktop status bar along the bottom of the window. It starts with the
 * workspace chip, which opens the account menu (MeAvatar.tsx), and shows what
 * the person would otherwise open Settings to check: their computers, their
 * agents and the fullest usage window. Each chip opens its Settings group;
 * Computers first lists the machines. A chip with nothing to show stays out.
 * Owners and admins also get Invite.
 */
import { useShallow } from 'zustand/react/shallow'
import { useT } from '@/lib/i18n'
import { useComputers } from '@/stores/computers'
import { isWorkspaceAdmin } from './accountMenu'
import { openSettings, useAccountMenu } from './MeAvatar'
import { count, GROUP_ICON } from './sections/me/parts'
import { useAgentCount } from './sections/me/trust'
import { useUsageReload, useUsageValue } from './sections/me/usage'
import { IChevronUp, IComputer, IUsers } from './ui/icons'
import { Menu, useMenu, useTooltip } from './ui/primitives'

export function StatusBar() {
  const t = useT()
  const account = useAccountMenu('desktop')
  const tip = useTooltip(account.active?.name ?? t('nav.workspace'))
  return (
    <section className="nx-status" aria-label={t('nav.status')}>
      <button
        type="button"
        className="nx-status__chip nx-status__ws"
        aria-label={t('nav.workspace')}
        aria-haspopup="menu"
        aria-expanded={account.open}
        onClick={(e) => account.toggleFrom(e.currentTarget)}
        {...tip}
      >
        <span className="nx-status__tile" aria-hidden>{(account.active?.name ?? '·').slice(0, 1).toUpperCase()}</span>
        <span className="nx-status__long">{account.active?.name}</span>
        <IChevronUp />
      </button>
      {account.layer}
      <ComputersChip />
      <AgentsChip />
      <UsageChip />
      {isWorkspaceAdmin(account.active) && <InviteChip onInvite={account.invite} />}
    </section>
  )
}

function ComputersChip() {
  const t = useT()
  const loaded = useComputers((s) => s.loaded)
  const list = useComputers(useShallow((s) => Object.values(s.byId)))
  const menu = useMenu()
  const online = list.filter((c) => c.status !== 'offline').length
  const outdated = list.filter((c) => c.daemonOutdated).length
  const label = t('me.computers.online', { n: online })
  const tip = useTooltip(outdated ? t('common.daemonOutdatedTip') : label)
  if (!loaded || list.length === 0) return null
  return (
    <>
      <button
        type="button"
        className="nx-status__chip"
        aria-label={outdated ? `${label} · ${t('common.daemonOutdatedTip')}` : label}
        aria-haspopup="menu"
        aria-expanded={menu.open}
        onClick={(e) => menu.toggleFrom(e.currentTarget)}
        {...tip}
      >
        <i className="nx-dot nx-status__dot" style={{ background: online ? 'var(--live)' : 'var(--muted-foreground)' }} aria-hidden />
        <span className="nx-status__long">{label}</span>
        <span className="nx-status__short nx-mono">{online}</span>
        {outdated > 0 && <span className="nx-status__warn nx-mono">· {outdated}</span>}
      </button>
      <Menu
        open={menu.open}
        anchor={menu.anchor}
        onClose={menu.close}
        entries={[
          { label: t('me.group.computers') },
          ...list.map((c) => ({
            key: c.id,
            label: c.name,
            icon: <i className="nx-dot" style={{ background: c.daemonOutdated ? 'var(--warn)' : c.status === 'offline' ? 'var(--muted-foreground)' : 'var(--live)' }} aria-hidden />,
            detail: c.daemonOutdated ? t('me.computers.updateChip') : t(`me.computers.status.${c.status}`),
            onSelect: () => openSettings('computers'),
          })),
          'sep',
          { key: 'open', label: t('status.openComputers'), icon: <IComputer />, onSelect: () => openSettings('computers') },
        ]}
      />
    </>
  )
}

function AgentsChip() {
  const t = useT()
  const agents = useAgentCount()
  const label = count(t, agents, 'status.agentOne', 'status.agents')
  const tip = useTooltip(t('me.group.trust'))
  if (agents === 0) return null
  return (
    <button type="button" className="nx-status__chip" aria-label={label} onClick={() => openSettings('trust')} {...tip}>
      {GROUP_ICON.trust}<span className="nx-status__long">{label}</span><span className="nx-status__short nx-mono">{agents}</span>
    </button>
  )
}

function UsageChip() {
  const t = useT()
  const usage = useUsageValue()
  useUsageReload()
  const tip = useTooltip(t('me.group.usage'))
  if (usage === null) return null
  return (
    <button type="button" className="nx-status__chip" onClick={() => openSettings('usage')} {...tip}>
      {t('me.usage.used', { n: usage })}
    </button>
  )
}

function InviteChip({ onInvite }: { onInvite: () => void }) {
  const t = useT()
  const tip = useTooltip(t('chats.invite'))
  return (
    <button type="button" className="nx-status__chip nx-status__end" aria-label={t('chats.invite')} onClick={onInvite} {...tip}>
      <IUsers /><span className="nx-status__long">{t('chats.invite')}</span>
    </button>
  )
}
