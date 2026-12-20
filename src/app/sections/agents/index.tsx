import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion, useTransform } from 'framer-motion'
import { useSwipeBackProps } from '@/mobile/useSwipeBack'
import { useT } from '@/lib/i18n'
import { useAuth } from '@/stores/auth'
import { useComputers } from '@/stores/computers'
import { useParticipants } from '@/stores/participants'
import { goBack, linkClick, navigate, useRoute, withRoute, type AgentTab, type Route } from '../../router'
import { Dialog, IconButton, INERT, SPRING_SHEET, T_FAST } from '../../ui/primitives'
import { IAgents, IChevronLeft, IPlus } from '../../ui/icons'
import { InviteDialog } from '../me/workspace'
import { AgentEditor } from './Editor'
import { AgentList } from './List'
import type { LeaveGuard } from './model'
import { AgentProfile } from './Profile'
import { agentHref, dialogHref, listHref, OffboardDialog, refreshRoster, useAgentActions, useCloseDialog, useRoster } from './shared'
import './agents.css'

function HireDialog({ route, onRefresh }: { route: Route; onRefresh: () => Promise<void> }) {
  const t = useT()
  const close = useCloseDialog(route)
  const open = route.search.has('new')
  const guard = useRef<LeaveGuard | null>(null)
  const tryClose = useCallback(() => {
    if (guard.current) guard.current(close)
    else close()
  }, [close])
  const saved = async (id: string) => {
    await onRefresh()
    navigate(agentHref(route, id), { replace: true })
  }
  return (
    <Dialog open={open} onClose={tryClose} title={t('agent.newAgent')}>
      {open && <AgentEditor key="new" agent={null} onCancel={close} onSaved={saved} guard={guard} />}
    </Dialog>
  )
}

function Offboard({ route, onRefresh }: { route: Route; onRefresh: () => Promise<void> }) {
  const close = useCloseDialog(route)
  const id = route.search.has('offboard') ? route.id : null
  const agent = useParticipants((s) => (id ? s.byId[id] : undefined))
  return <OffboardDialog agent={agent?.kind === 'agent' && !agent.departedAt ? agent : null} onClose={close} onDone={onRefresh} />
}

function Invite({ route }: { route: Route }) {
  const close = useCloseDialog(route)
  const company = useAuth((s) => s.companies.find((c) => c.id === s.activeCompanyId) ?? null)
  if (!company) return null
  return <InviteDialog company={company} open={route.search.has('invite')} onClose={close} />
}

function Detail({ route, bar, onBack, children }: { route: Route; bar: boolean; onBack: () => void; children: ReactNode }) {
  const t = useT()
  const name = useParticipants((s) => (route.id ? s.byId[route.id]?.name : undefined))
  return (
    <section className="nx-agents-detail">
      {bar && (
        <header className="nx-agents-bar">
          <IconButton label={t('agents.back')} onClick={onBack}><IChevronLeft /></IconButton>
          <span className="nx-agents-bar__title">{name}</span>
        </header>
      )}
      <div className="nx-agents-detail__body">{children}</div>
    </section>
  )
}

function PickAgent({ route }: { route: Route }) {
  const t = useT()
  return (
    <div className="nx-empty nx-agents-fill">
      <IAgents className="nx-agents-pick-icon" />
      <b>{t('agents.pickTitle')}</b>
      {t('agents.pickBody')}
      <a className="nx-btn nx-btn--outline nx-btn--sm" href={dialogHref(route, 'new')} onClick={linkClick}>
        <IPlus />
        {t('agents.hire')}
      </a>
    </div>
  )
}

function useWidth(): number {
  const [w, setW] = useState(() => window.innerWidth)
  useEffect(() => {
    const on = () => setW(window.innerWidth)
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return w
}

function Stack({ route, list, profile, onBack }: { route: Route; list: ReactNode; profile: ReactNode; onBack: () => void }) {
  const w = useWidth()
  const open = route.id !== null
  const swipe = useSwipeBackProps(onBack)
  const baseX = useTransform(swipe.x, (v) => -w * 0.3 + (Math.min(v, w) / w) * w * 0.3)
  return (
    <div className="nx-agents-stack">
      <motion.div className="nx-agents-stack__base" style={{ x: open ? baseX : 0 }} {...(open ? INERT : {})}>
        {list}
      </motion.div>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key="profile"
            className="nx-agents-stack__pushed"
            initial={{ x: w }}
            animate={{ x: 0 }}
            exit={{ x: w }}
            transition={SPRING_SHEET}
            {...swipe.props}
            style={{ ...swipe.props.style, zIndex: 1 }}
          >
            <Detail route={route} bar onBack={onBack}>{profile}</Detail>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

function useLastAgentsRoute(): Route {
  const live = useRoute()
  const last = useRef(live)
  if (live.section === 'agents') last.current = live
  return last.current
}

export function AgentsSection({ stack }: { stack: boolean }) {
  const t = useT()
  const route = useLastAgentsRoute()
  const roster = useRoster()
  const [refreshing, setRefreshing] = useState(false)
  const leaveGuard = useRef<LeaveGuard | null>(null)
  const refresh = useCallback(async () => {
    setRefreshing(true)
    try {
      await refreshRoster()
    } finally {
      setRefreshing(false)
    }
  }, [])
  const actions = useAgentActions(refresh)
  useEffect(() => { void useComputers.getState().refresh() }, [])

  const tab: AgentTab = route.search.get('tab') === 'edit' ? 'edit' : 'profile'
  const setTab = useCallback((next: AgentTab) => {
    navigate(withRoute(route, { params: { tab: next === 'edit' ? 'edit' : null } }), { replace: true })
  }, [route])
  const back = useCallback(() => {
    const proceed = () => goBack(listHref(route))
    if (leaveGuard.current) leaveGuard.current(proceed)
    else proceed()
  }, [route])

  const list = <AgentList phone={stack} route={route} roster={roster} refreshing={refreshing} actions={actions} />
  const profile = route.id ? (
    <AgentProfile
      key={route.id}
      id={route.id}
      tab={tab}
      onTab={setTab}
      roster={roster}
      actions={actions}
      onRefresh={refresh}
      guard={leaveGuard}
      notFoundAction={(
        <a className="nx-btn nx-btn--outline nx-btn--sm" href={listHref(route)} onClick={(e) => linkClick(e, { replace: true })}>
          {t('agents.allAgents')}
        </a>
      )}
    />
  ) : null

  return (
    <>
      {stack ? <Stack route={route} list={list} profile={profile} onBack={back} /> : (
        <div className="nx-agents">
          {list}
          <Detail route={route} bar={false} onBack={back}>
            {profile
              ? <motion.div key={route.id} className="nx-agents-fade" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={T_FAST}>{profile}</motion.div>
              : <PickAgent route={route} />}
          </Detail>
        </div>
      )}
      <HireDialog route={route} onRefresh={refresh} />
      <Offboard route={route} onRefresh={refresh} />
      <Invite route={route} />
    </>
  )
}
