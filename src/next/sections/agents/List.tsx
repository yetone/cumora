import { memo, useCallback, useState } from 'react'
import { motion, PresenceContext } from 'framer-motion'
import { engineLabel } from '@/lib/engines'
import { useT, type MessageKey } from '@/lib/i18n'
import { useAuth } from '@/stores/auth'
import { useParticipants } from '@/stores/participants'
import type { Participant } from '@/types'
import { useHold } from '../../hooks'
import { MeAvatar } from '../../MeAvatar'
import { linkClick, navigate, type Route } from '../../router'
import { useIsOwner } from '../../shellState'
import { whispersHref } from '../whispers/link'
import { Avatar } from '../../ui/Avatar'
import { IconButton, Menu, Spinner, T_FAST, type MenuAnchor, type MenuEntry } from '../../ui/primitives'
import { ICompose, IExit, IPencil, IPlus, IRepeat, IWhisper } from '../../ui/icons'
import { agentsFor, agentState, engineOf, parseFilter } from './model'
import { agentHref, dialogHref, FilterTabs, LoadError, StateText, useHost, useTeam, type AgentActions, type Roster } from './shared'

const HUMAN_STATE: Record<Participant['status'], MessageKey> = {
  avail: 'agents.state.avail',
  working: 'agents.state.working',
  thinking: 'agents.state.thinking',
  waiting: 'agents.state.waiting',
  resting: 'agents.state.resting',
}

const AgentRow = memo(function AgentRow({ p, to, active, onMenu }: {
  p: Participant
  to: string
  active: boolean
  onMenu: (p: Participant, x: number, y: number) => void
}) {
  const t = useT()
  const host = useHost(p)
  const hold = useHold((x, y) => onMenu(p, x, y))
  const isAgent = p.kind === 'agent'
  const engine = isAgent ? engineOf(p, host) : null
  const where = isAgent
    ? [engine && engine.id !== 'managed' ? engineLabel(engine.id) : null, p.model, host?.name ?? (p.computerId ? null : t('agents.cloud'))]
      .filter(Boolean).join(' · ')
    : t(HUMAN_STATE[p.status])
  return (
    <a
      href={to}
      onClick={(e) => linkClick(e, { replace: active })}
      className="nx-agents-row"
      aria-current={active ? 'page' : undefined}
      data-departed={p.departedAt ? '' : undefined}
      {...(isAgent ? hold : {})}
    >
      {active && (
        <PresenceContext.Provider value={null}>
          <motion.span layoutId="nx-agents-sel" className="nx-agents-row__sel" transition={T_FAST} />
        </PresenceContext.Provider>
      )}
      <Avatar p={p} size={36} presence={!p.departedAt} />
      <span className="nx-agents-row__main">
        <span className="nx-agents-row__top">
          <span className="nx-agents-row__name">{p.name}</span>
          {p.role && <span className="nx-agents-row__role">{p.role}</span>}
        </span>
        <span className="nx-agents-row__meta">
          {isAgent ? <StateText p={p} state={agentState(p, host)} /> : <span>{t('agents.teammate')}</span>}
          {where && <span className="nx-agents-row__where">{where}</span>}
        </span>
      </span>
    </a>
  )
})

function Skeleton() {
  return (
    <div aria-hidden>
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="nx-agents-row nx-agents-row--skel">
          <span className="nx-skel" style={{ width: 36, height: 36, borderRadius: 999 }} />
          <span className="nx-agents-row__main">
            <span className="nx-skel" style={{ width: '45%', height: 12 }} />
            <span className="nx-skel" style={{ width: '80%', height: 10 }} />
          </span>
        </div>
      ))}
    </div>
  )
}

function AgentMenu({ open, route, actions, onClose }: {
  open: { id: string; anchor: MenuAnchor } | null
  route: Route
  actions: AgentActions
  onClose: () => void
}) {
  const t = useT()
  const owner = useIsOwner()
  const p = useParticipants((s) => (open ? s.byId[open.id] : undefined))
  const entries: MenuEntry[] = !p ? [] : p.departedAt
    ? [
        { label: p.name },
        { key: 'rehire', label: t('agents.rehire'), icon: <IRepeat />, onSelect: () => actions.rehire(p.id) },
      ]
    : [
        { label: p.name },
        { key: 'message', label: t('agents.message'), icon: <ICompose />, onSelect: () => actions.message(p.id) },
        { key: 'edit', label: t('agents.edit'), icon: <IPencil />, onSelect: () => navigate(dialogHref(route, 'edit', p.id)) },
        ...(owner ? [{ key: 'whisper', label: t('agents.whisper'), icon: <IWhisper />, onSelect: () => navigate(whispersHref([p.id])) }] : []),
        'sep',
        { key: 'offboard', label: t('agents.offboard', { name: p.name }), icon: <IExit />, danger: true, onSelect: () => navigate(dialogHref(route, 'offboard', p.id)) },
      ]
  return <Menu open={open !== null && p !== undefined} anchor={open?.anchor ?? null} onClose={onClose} entries={entries} />
}

export function AgentList({ phone, route, roster, refreshing, actions }: {
  phone: boolean
  route: Route
  roster: Roster
  refreshing: boolean
  actions: AgentActions
}) {
  const t = useT()
  const filter = parseFilter(route.search.get('filter'))
  const team = useTeam()
  const admin = useAuth((s) => {
    const role = s.companies.find((c) => c.id === s.activeCompanyId)?.role
    return role === 'owner' || role === 'admin'
  })
  const [menu, setMenu] = useState<{ id: string; anchor: MenuAnchor } | null>(null)
  const onMenu = useCallback((p: Participant, x: number, y: number) => setMenu({ id: p.id, anchor: { x, y } }), [])
  const rows = (items: Participant[]) => items.map((p) => (
    <AgentRow key={p.id} p={p} to={agentHref(route, p.id)} active={p.id === route.id} onMenu={onMenu} />
  ))
  const failure = actions.failure && actions.failure.id !== route.id ? actions.failure : null

  const all = (
    <>
      {team.agents.length === 0 ? (
        <div className="nx-empty">
          <b>{t('agents.emptyTitle')}</b>
          {t('agents.emptyBody')}
          <a className="nx-btn nx-btn--outline nx-btn--sm" href={dialogHref(route, 'new')} onClick={linkClick}>
            <IPlus />
            {t('agents.hire')}
          </a>
        </div>
      ) : (
        <section aria-label={t('agents.groupAgents')}>
          <h2 className="nx-group-label">{t('agents.groupAgents')}</h2>
          {rows(team.agents)}
        </section>
      )}
      {(team.humans.length > 0 || admin) && (
        <section aria-label={t('agents.groupPeople')}>
          <h2 className="nx-group-label">{t('agents.groupPeople')}</h2>
          {rows(team.humans)}
          {admin && (
            <a className="nx-agents-row nx-agents-invite" href={dialogHref(route, 'invite')} onClick={linkClick}>
              <span className="nx-agents-invite__icon"><IPlus /></span>
              <span className="nx-agents-row__name">{t('chats.invite')}</span>
            </a>
          )}
        </section>
      )}
    </>
  )
  const filtered = filter === 'all' ? [] : agentsFor(team, filter)
  const none = filter === 'working' ? 'agents.noneWorking' : filter === 'idle' ? 'agents.noneIdle' : null

  return (
    <aside className="nx-agents-list" aria-label={t('agents.title')}>
      <header className="nx-agents-head">
        <MeAvatar phone={phone} />
        {refreshing && <Spinner label={t('agents.refreshing')} />}
        <IconButton label={t('agents.hire')} tipPlace="below" ring onClick={() => navigate(dialogHref(route, 'new'))}>
          <IPlus />
        </IconButton>
      </header>
      <div className="nx-agents-filters"><FilterTabs route={route} team={team} /></div>
      <div className="nx-agents-scroll nx-scroll" aria-busy={roster.state === 'loading' || undefined}>
        {failure && <p className="nx-agents-note nx-agents-error" role="alert">{t(failure.key, { error: failure.error })}</p>}
        {roster.state === 'loading' ? <Skeleton />
          : roster.state === 'error' ? <LoadError onRetry={roster.retry} />
            : filter === 'all' ? all : (
              <>
                {filter === 'departed' && <p className="nx-agents-note">{t('agents.formerBody')}</p>}
                {none && filtered.length === 0 && <div className="nx-empty">{t(none)}</div>}
                {rows(filtered)}
              </>
            )}
      </div>
      <AgentMenu open={menu} route={route} actions={actions} onClose={() => setMenu(null)} />
    </aside>
  )
}
