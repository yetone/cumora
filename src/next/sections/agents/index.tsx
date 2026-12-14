import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion, useTransform } from 'framer-motion'
import { useSwipeBackProps } from '@/mobile/useSwipeBack'
import { api } from '@/api/client'
import { useT } from '@/lib/i18n'
import { useAuth } from '@/stores/auth'
import { useComputers } from '@/stores/computers'
import { useParticipants } from '@/stores/participants'
import { haptic } from '../../haptics'
import { goBack, linkClick, navigate, useRoute, type Route } from '../../router'
import { Dialog, IconButton, INERT, SPRING_SHEET, Spinner, T_FAST } from '../../ui/primitives'
import { IAgents, IChevronLeft, IPlus } from '../../ui/icons'
import { errorText } from '../me/parts'
import { InviteDialog } from '../me/workspace'
import { AgentEditor } from './Editor'
import { AgentList } from './List'
import { AgentProfile } from './Profile'
import { agentHref, dialogHref, listHref, refreshRoster, useAgentActions, useCloseDialog, useRoster } from './shared'
import './agents.css'

const menuOpen = () => document.querySelector('.nx-menu, .nx-sheet') !== null

function EditorDialog({ route, onRefresh }: { route: Route; onRefresh: () => Promise<void> }) {
  const t = useT()
  const close = useCloseDialog(route)
  const creating = route.search.has('new')
  const editId = !creating && route.search.has('edit') ? route.id : null
  const agent = useParticipants((s) => (editId ? s.byId[editId] : undefined))
  const editing = agent?.kind === 'agent' && !agent.departedAt ? agent : null
  const guard = useRef<(() => boolean) | null>(null)
  const tryClose = useCallback(() => {
    if (menuOpen()) return
    if (guard.current?.() === false) return
    close()
  }, [close])
  const saved = async (id: string) => {
    await onRefresh()
    if (creating) navigate(agentHref(route, id), { replace: true })
    else close()
  }
  const open = creating || editing !== null
  return (
    <Dialog open={open} onClose={tryClose} title={editing ? t('agent.editAgent', { name: editing.name }) : t('agent.newAgent')}>
      {open && <AgentEditor key={editing?.id ?? 'new'} agent={editing} onCancel={tryClose} onSaved={saved} guard={guard} />}
    </Dialog>
  )
}

function OffboardDialog({ route, onRefresh }: { route: Route; onRefresh: () => Promise<void> }) {
  const t = useT()
  const close = useCloseDialog(route)
  const id = route.search.has('offboard') ? route.id : null
  const agent = useParticipants((s) => (id ? s.byId[id] : undefined))
  const target = agent?.kind === 'agent' && !agent.departedAt ? agent : null
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => setError(null), [id])
  const name = target?.name ?? ''
  const submit = async () => {
    if (!target) return
    setBusy(true)
    setError(null)
    try {
      await api.offboardAgent(target.id)
      await onRefresh()
      haptic('success')
      close()
    } catch (e) {
      haptic('error')
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={target !== null} onClose={() => { if (!busy) close() }} title={t('agents.offboardTitle', { name })}>
      <p className="nx-confirm__text">{t('agents.offboardBody1', { name })}</p>
      <p className="nx-confirm__text nx-agents-quiet">{t('agents.offboardBody2')}</p>
      {error && <p className="nx-form__error" role="alert">{error}</p>}
      <div className="nx-confirm__actions">
        <button type="button" className="nx-btn nx-btn--outline" disabled={busy} onClick={close}>{t('common.cancel')}</button>
        <button type="button" className="nx-btn nx-confirm__go" disabled={busy} aria-busy={busy || undefined} onClick={() => void submit()}>
          {busy && <Spinner />}
          {t('agents.offboard', { name })}
        </button>
      </div>
    </Dialog>
  )
}

function Invite({ route }: { route: Route }) {
  const close = useCloseDialog(route)
  const company = useAuth((s) => s.companies.find((c) => c.id === s.activeCompanyId) ?? null)
  if (!company) return null
  return <InviteDialog company={company} open={route.search.has('invite')} onClose={close} />
}

function Detail({ route, bar, children }: { route: Route; bar: boolean; children: ReactNode }) {
  const t = useT()
  const name = useParticipants((s) => (route.id ? s.byId[route.id]?.name : undefined))
  return (
    <section className="nx-agents-detail">
      {bar && (
        <header className="nx-agents-bar">
          <IconButton label={t('agents.back')} onClick={() => goBack(listHref(route))}><IChevronLeft /></IconButton>
          <span className="nx-agents-bar__title">{name}</span>
        </header>
      )}
      <div className="nx-agents-detail__scroll nx-scroll">{children}</div>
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

function Stack({ route, list, profile }: { route: Route; list: ReactNode; profile: ReactNode }) {
  const w = useWidth()
  const open = route.id !== null
  const swipe = useSwipeBackProps(() => goBack(listHref(route)))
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
            <Detail route={route} bar>{profile}</Detail>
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
  const route = useLastAgentsRoute()
  const roster = useRoster()
  const [refreshing, setRefreshing] = useState(false)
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

  const list = <AgentList route={route} roster={roster} refreshing={refreshing} actions={actions} />
  const profile = route.id ? <AgentProfile key={route.id} id={route.id} route={route} roster={roster} actions={actions} /> : null

  return (
    <>
      {stack ? <Stack route={route} list={list} profile={profile} /> : (
        <div className="nx-agents">
          {list}
          <Detail route={route} bar={false}>
            {profile
              ? <motion.div key={route.id} className="nx-agents-fade" initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={T_FAST}>{profile}</motion.div>
              : <PickAgent route={route} />}
          </Detail>
        </div>
      )}
      <EditorDialog route={route} onRefresh={refresh} />
      <OffboardDialog route={route} onRefresh={refresh} />
      <Invite route={route} />
    </>
  )
}
