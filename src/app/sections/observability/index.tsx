import { useRef } from 'react'
import { useT } from '@/lib/i18n'
import { useDevtools } from '@/stores/devtools'
import { MeAvatar } from '../../MeAvatar'
import { PanelStack } from '../../panel/PanelStack'
import { useRoute, type Route } from '../../router'
import { Costs } from './Costs'
import { observabilityParams } from './params'
import { useAgents, Waiting } from './parts'
import { Traces } from './Traces'
import { Workspace } from './Workspace'
import './observability.css'

function useLastObservabilityRoute(): Route {
  const live = useRoute()
  const last = useRef(live)
  if (live.section === 'observability') last.current = live
  return last.current
}

function Tab({ route, phone }: { route: Route; phone: boolean }) {
  const params = observabilityParams(route.search)
  const agents = useAgents()
  if (params.tab === 'workspace') return <Workspace route={route} params={params} phone={phone} agents={agents} />
  if (params.tab === 'traces') return <Traces route={route} params={params} phone={phone} agents={agents} />
  return <Costs key={params.tab} tab={params.tab} params={params} phone={phone} agents={agents} />
}

export function ObservabilitySection({ stack }: { stack: boolean }) {
  const t = useT()
  const enabled = useDevtools((s) => s.enabled)
  const route = useLastObservabilityRoute()
  const live = useRoute()
  const top = live.section === 'observability' ? live.stack[live.stack.length - 1] : undefined
  if (!enabled) {
    return (
      <section className={stack ? 'nx-obs__phone' : 'nx-obs__page'} aria-label={t('nav.observe')}>
        <header className={stack ? 'nx-obs__phead' : 'nx-obs__head'}>
          {stack ? <div className="nx-obs__prow"><MeAvatar phone /></div> : <MeAvatar phone={false} />}
        </header>
        <Waiting />
      </section>
    )
  }
  if (stack) return <Tab route={route} phone />
  const panel = !top ? null : top.kind === 'doc' || top.kind === 'board' ? 'clamp(420px, 42vw, 640px)' : 'max(320px, min(360px, 35vw))'
  return (
    <div className="nx-obs" style={{ gridTemplateColumns: panel ? `minmax(0, 1fr) ${panel}` : 'minmax(0, 1fr)' }}>
      <section className="nx-obs__page" aria-label={t('nav.observe')}><Tab route={route} phone={false} /></section>
      {panel && <PanelStack />}
    </div>
  )
}
