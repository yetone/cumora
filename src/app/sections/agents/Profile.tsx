import { useEffect, useRef, type MutableRefObject, type ReactNode } from 'react'
import { engineLabel } from '@/lib/engines'
import { useT } from '@/lib/i18n'
import { useMe } from '@/stores/auth'
import { useParticipants } from '@/stores/participants'
import type { Computer, Participant } from '@/types'
import { useCanManageAgents, useCopy } from '../../hooks'
import type { AgentTab } from '../../router'
import { Avatar } from '../../ui/Avatar'
import { Segmented, Spinner } from '../../ui/primitives'
import { ICheck, ICompose, ICopy, IRepeat } from '../../ui/icons'
import { PrefsGate } from '../me/parts'
import { useAutonomy } from '../me/trust'
import { AgentEditor } from './Editor'
import { agentState, defaultModelLabelOf, engineOf, modelLabelOf, providerLabel, type LeaveGuard } from './model'
import { LoadError, refreshRoster, StateText, useHost, type AgentActions, type Roster } from './shared'
import './agents.css'

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="nx-agents-block">
      <h3>{title}</h3>
      {children}
    </section>
  )
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="nx-row">
      <span className="nx-row__text">{label}</span>
      <span className="nx-agents-value">{children}</span>
    </div>
  )
}

function Actions({ p, admin, actions }: { p: Participant; admin: boolean; actions: AgentActions }) {
  const t = useT()
  const me = useMe()
  const busy = actions.busy === p.id
  const failure = actions.failure?.id === p.id ? actions.failure : null
  if (p.id === me) return null
  if (p.departedAt && !admin) return null
  return (
    <div className="nx-agents-actions">
      {p.departedAt ? (
        <button type="button" className="nx-btn nx-btn--primary" disabled={busy} onClick={() => actions.rehire(p.id)}>
          {busy ? <Spinner /> : <IRepeat />}
          {t('agents.rehire')}
        </button>
      ) : (
        <button type="button" className="nx-btn nx-btn--primary" disabled={busy} onClick={() => actions.message(p.id)}>
          {busy ? <Spinner /> : <ICompose />}
          {t('agents.message')}
        </button>
      )}
      {failure && <p className="nx-agents-error" role="alert">{t(failure.key, { error: failure.error })}</p>}
    </div>
  )
}

function RunsOn({ p, host }: { p: Participant; host: Computer | undefined }) {
  const t = useT()
  const engine = engineOf(p, host)
  const provider = providerLabel(p, host)
  const fallback = engine ? defaultModelLabelOf(p, host, engine.id) : null
  const modelLabel = p.model ? (engine ? modelLabelOf(p, host, engine.id, p.model) : p.model) : null
  const fastModelLabel = p.fastModel ? (engine ? modelLabelOf(p, host, engine.id, p.fastModel) : p.fastModel) : null
  const local = host && host.kind !== 'cloud'
  return (
    <Block title={t('agents.runsOn')}>
      <div className="nx-rows">
        <Row label={t('agents.computer')}>
          {host?.name ?? (p.computerId ? t('agents.unknown') : t('agents.cloud'))}
          {local && <small data-s={host.status}>{t(`agents.computer.${host.status}`)}</small>}
        </Row>
        <Row label={t('agents.engine')}>
          {engine ? engineLabel(engine.id) : t('agents.unknown')}
          {engine?.inherited && <small>{t('agents.followsComputer')}</small>}
        </Row>
        {provider && <Row label={t('agents.provider')}>{provider}</Row>}
        <Row label={t('agents.model')}>
          {modelLabel
            ? modelLabel === p.model ? <span className="nx-mono">{modelLabel}</span> : modelLabel
            : fallback ? t('agents.modelDefaultIs', { model: fallback }) : t('agents.modelDefault')}
        </Row>
        {fastModelLabel && (
          <Row label={t('agents.fastModel')}>
            {fastModelLabel === p.fastModel ? <span className="nx-mono">{fastModelLabel}</span> : fastModelLabel}
          </Row>
        )}
      </div>
      {local && host.status === 'offline' && (
        <p className="nx-agents-note">{t('agents.offlineHint', { computer: host.name, name: p.name })}</p>
      )}
    </Block>
  )
}

function Email({ email }: { email: string }) {
  const t = useT()
  const copy = useCopy()
  return (
    <Block title={t('agents.email')}>
      <div className="nx-rows">
        <div className="nx-row">
          <span className="nx-row__text nx-mono nx-agents-email">{email}</span>
          <button type="button" className="nx-btn nx-btn--sm" aria-live="polite" onClick={() => copy.copy(email)}>
            {copy.done === 'copied' ? <ICheck /> : <ICopy />}
            {t(copy.done === 'copied' ? 'msg.copied' : 'agents.copy')}
          </button>
        </div>
      </div>
      {copy.done === 'failed' && <p className="nx-agents-error" role="alert">{t('msg.copyFailed')}</p>}
    </Block>
  )
}

function Autonomy({ p }: { p: Participant }) {
  const t = useT()
  const { record, value, busy, error, input } = useAutonomy(p.id)
  return (
    <Block title={t('agents.autonomy')}>
      <PrefsGate />
      <div className="nx-rows">
        <label className="nx-agents-autonomy">
          <span className="nx-agents-autonomy__top">
            <span>{t('agents.autonomyLabel')}</span>
            {busy && <Spinner />}
            <span className="nx-mono">{value.toFixed(2)}</span>
          </span>
          <input {...input} className="nx-agents-range" aria-label={t('me.trust.threshold', { name: p.name })} />
          <span className="nx-row__hint">{t('agents.autonomyHint', { name: p.name })}</span>
          <span className="nx-row__hint nx-mono">
            {t('me.trust.record', { pulled: record?.pulled ?? 0, led: record?.led ?? 0, noise: record?.dissolved ?? 0 })}
          </span>
          {error && <span className="nx-agents-error" role="alert">{error}</span>}
        </label>
      </div>
    </Block>
  )
}

function ProfileOverview({ p, admin, actions }: { p: Participant; admin: boolean; actions: AgentActions }) {
  const t = useT()
  const host = useHost(p)
  const isAgent = p.kind === 'agent'
  const departed = Boolean(p.departedAt)
  const avatar = <Avatar p={p} size={80} presence={!departed} />
  return (
    <article className="nx-agents-profile" aria-label={p.name}>
      <header className="nx-agents-hero">
        {departed ? <span className="nx-agents-gone">{avatar}</span> : avatar}
        <h2>{p.name}</h2>
        {(p.role || !isAgent) && <span className="nx-agents-hero__role">{p.role ?? t('agents.teammate')}</span>}
        {isAgent && <StateText p={p} state={agentState(p, host)} />}
      </header>
      <Actions p={p} admin={admin} actions={actions} />
      {isAgent && (p.bio || p.systemPrompt) && (
        <Block title={t('agents.about')}>
          {p.bio && <p className="nx-agents-about">{p.bio}</p>}
          {p.systemPrompt && <p className="nx-agents-about" data-quiet={p.bio ? '' : undefined}>{p.systemPrompt}</p>}
        </Block>
      )}
      {isAgent && <RunsOn p={p} host={host} />}
      {isAgent && p.tools && p.tools.length > 0 && (
        <Block title={t('agents.tools')}>
          <div className="nx-agents-tools">
            {p.tools.map((tool) => <span key={tool} className="nx-chip nx-mono">{tool}</span>)}
          </div>
        </Block>
      )}
      {p.email && <Email email={p.email} />}
      {isAgent && !departed && <Autonomy p={p} />}
    </article>
  )
}

function ProfileSkeleton() {
  return (
    <div className="nx-agents-pane nx-scroll">
      <div className="nx-agents-profile" aria-hidden>
        <div className="nx-agents-hero">
          <span className="nx-skel" style={{ width: 80, height: 80, borderRadius: 999 }} />
          <span className="nx-skel" style={{ width: 120, height: 20, marginTop: 8 }} />
          <span className="nx-skel" style={{ width: 88, height: 12 }} />
        </div>
        <span className="nx-skel" style={{ height: 132 }} />
      </div>
    </div>
  )
}

export function AgentProfile({ id, tab = 'profile', onTab, roster, actions, onRefresh, guard }: {
  id: string
  tab?: AgentTab
  onTab?: (tab: AgentTab) => void
  roster: Roster
  actions: AgentActions
  onRefresh?: () => Promise<void>
  guard?: MutableRefObject<LeaveGuard | null>
}) {
  const t = useT()
  const admin = useCanManageAgents()
  const p = useParticipants((s) => s.byId[id])
  const editorGuard = useRef<LeaveGuard | null>(null)
  const editable = admin && p?.kind === 'agent' && !p.departedAt
  const activeTab: AgentTab = editable && onTab ? tab : 'profile'

  useEffect(() => {
    if (p && !editable && tab === 'edit') onTab?.('profile')
  }, [p, editable, tab, onTab])

  useEffect(() => {
    if (!guard) return
    if (activeTab !== 'edit') {
      guard.current = null
      return
    }
    guard.current = (proceed) => {
      if (editorGuard.current) editorGuard.current(proceed)
      else proceed()
    }
    return () => { guard.current = null }
  }, [guard, activeTab])

  if (roster.state === 'loading') return <ProfileSkeleton />
  if (roster.state === 'error') return <LoadError onRetry={roster.retry} />
  if (!p) {
    return (
      <div className="nx-empty nx-agents-fill">
        <b>{t('agents.notFound')}</b>
      </div>
    )
  }

  const switchTab = (next: AgentTab) => {
    if (!onTab || next === activeTab) return
    if (activeTab === 'edit' && editorGuard.current) editorGuard.current(() => onTab(next))
    else onTab(next)
  }
  const finish = async () => {
    await (onRefresh ?? refreshRoster)()
    onTab?.('profile')
  }

  return (
    <div className="nx-agents-shell">
      {editable && onTab && (
        <div className="nx-agents-tabs">
          <Segmented<AgentTab>
            label={p.name}
            value={activeTab}
            onChange={switchTab}
            items={[
              { key: 'profile', label: t('panel.profile') },
              { key: 'edit', label: t('agents.edit') },
            ]}
          />
        </div>
      )}
      {activeTab === 'edit' ? (
        <div className="nx-agents-tab-body" role="tabpanel">
          <AgentEditor
            key={p.id}
            agent={p}
            inline
            onCancel={() => onTab?.('profile')}
            onSaved={finish}
            onOffboarded={finish}
            guard={editorGuard}
          />
        </div>
      ) : (
        <div className="nx-agents-pane nx-scroll" role={editable && onTab ? 'tabpanel' : undefined}>
          <ProfileOverview p={p} admin={admin} actions={actions} />
        </div>
      )}
    </div>
  )
}
