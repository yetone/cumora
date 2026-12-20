/**
 * Computer: the machine one of the room's agents runs on, as dense facts in
 * two columns under a jump list, with tags for its state and one button that
 * copies everything. A paired computer's daemon describes its machine with
 * every heartbeat (shared/host-info.ts), so the tab reads the list again every
 * 30 s while it is open in a visible window. The server leaves out the
 * account, the home and the addresses for anyone but owners and admins
 * (`restricted`).
 */
import { useEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { engineLabel } from '@/lib/engines'
import { useLocale, useT } from '@/lib/i18n'
import { useComputers } from '@/stores/computers'
import { useParticipants } from '@/stores/participants'
import type { Conversation, Participant } from '@/types'
import { bytes, dateTime, relative } from '../format'
import { useCopy } from '../hooks'
import { defaultModelLabelOf, engineOf, modelLabelOf, providerLabel } from '../sections/agents/model'
import { ICheck, ICopy } from '../ui/icons'
import { Waiting } from './parts'
import { computerSupportsCapability } from '../../../shared/host-info'
import './computer.css'

const REFRESH_MS = 30_000

type SectionKey = 'overview' | 'system' | 'network' | 'agent' | 'daemon'
interface Fact { label: string; value: string; mono?: boolean; wide?: boolean; quiet?: boolean }
interface Section { key: SectionKey; facts: Fact[] }
type Tone = 'live' | 'warn' | 'idle'
interface Tag { label: string; tone?: Tone; dot?: boolean }

/** Widens a fact that would sit alone in its row, so every row's line spans the card. */
function fullRows(facts: Fact[]): Fact[] {
  let column = 0
  return facts.map((f, i) => {
    const alone = !f.wide && column === 0 && (!facts[i + 1] || !!facts[i + 1].wide)
    column = f.wide || alone ? 0 : 1 - column
    return alone ? { ...f, wide: true } : f
  })
}

export function ComputerTab({ c }: { c: Conversation }) {
  const t = useT()
  const agents = useParticipants(useShallow((s) => c.members
    .map((id) => s.byId[id])
    .filter((p): p is Participant => !!p && p.kind === 'agent' && !p.departedAt)))
  const [picked, setPicked] = useState<string | null>(null)
  const agent = agents.find((a) => a.id === picked) ?? agents[0]

  useEffect(() => {
    const read = () => { if (!document.hidden) void useComputers.getState().refresh() }
    read()
    const timer = window.setInterval(read, REFRESH_MS)
    return () => window.clearInterval(timer)
  }, [])

  if (!agent) return <div className="nx-empty"><b>{t('computer.noAgents')}</b></div>
  return (
    <div className="nx-computer">
      {agents.length > 1 && (
        <div className="nx-computer__agents" role="group" aria-label={t('computer.agents')}>
          {agents.map((a) => (
            <button key={a.id} type="button" aria-pressed={a.id === agent.id} onClick={() => setPicked(a.id)}>{a.name}</button>
          ))}
        </div>
      )}
      <AgentComputer key={agent.id} agent={agent} />
    </div>
  )
}

function AgentComputer({ agent }: { agent: Participant }) {
  const t = useT()
  const locale = useLocale()
  const copy = useCopy()
  const loaded = useComputers((s) => s.loaded)
  const host = useComputers((s) => (agent.computerId ? s.byId[agent.computerId] : undefined))
  const anchors = useRef<Partial<Record<SectionKey, HTMLElement | null>>>({})

  if (!loaded) return <Waiting label={t('computer.loading')} />

  const cloud = !agent.computerId || host?.kind === 'cloud'
  const info = host?.hostInfo ?? null
  const title = cloud ? t('agents.cloud') : host?.name ?? t('computer.unknown')
  const no = t('computer.no')

  const tags: Tag[] = []
  if (host && !cloud) {
    tags.push({ label: t(`agents.computer.${host.status}`), tone: host.status === 'online' ? 'live' : host.status === 'busy' ? 'warn' : 'idle', dot: true })
    tags.push({ label: t(host.kind === 'vps' ? 'computer.kindVps' : 'computer.kindLocal') })
    if (host.unsandboxedActive) tags.push({ label: t('computer.sandboxOffTag'), tone: 'warn' })
    else if (host.networkActive) tags.push({ label: t('computer.internetTag'), tone: 'warn' })
    if (info?.vm) tags.push({ label: info.vm })
    if (info?.container) tags.push({ label: info.container })
    if (host.daemonOutdated) tags.push({ label: t('computer.outdatedTag'), tone: 'warn' })
  }

  const overview: Fact[] = []
  if (cloud) overview.push({ label: t('agents.computer'), value: t('computer.cloudNote'), wide: true })
  else if (host) {
    overview.push({ label: t('computer.hostname'), value: info?.hostname ?? host.name, mono: true })
    if (host.status === 'offline' && host.lastSeenAt) overview.push({ label: t('computer.lastSeen'), value: relative(new Date(host.lastSeenAt), locale) })
    if (host.pairedAt) overview.push({ label: t('computer.paired'), value: dateTime(host.pairedAt, locale) })
    if (!info) overview.push({ label: t('computer.section.system'), value: t('computer.oldDaemon', { name: host.name }), wide: true, quiet: true })
  }

  const sections: Section[] = [{ key: 'overview', facts: overview }]
  if (info) {
    const system: Fact[] = [
      { label: t('computer.os'), value: info.osName ?? info.platform ?? t('computer.unknownValue') },
      { label: t('computer.kernel'), value: [info.platform, info.kernel].filter(Boolean).join(' '), mono: true },
      { label: t('computer.arch'), value: [info.arch, info.rosetta ? 'Rosetta' : null].filter(Boolean).join(' · '), mono: true },
      { label: t('computer.cores'), value: info.cpuCores === null ? '' : String(info.cpuCores), mono: true },
      { label: t('computer.cpu'), value: info.cpuModel ?? '', wide: true },
      { label: t('computer.memory'), value: info.memoryBytes === null ? '' : bytes(info.memoryBytes), mono: true },
      { label: t('computer.memoryFree'), value: info.memoryFreeBytes === null ? '' : bytes(info.memoryFreeBytes), mono: true },
      { label: t('computer.disk'), value: info.diskFreeBytes === null || info.diskTotalBytes === null ? '' : t('computer.diskValue', { free: bytes(info.diskFreeBytes), total: bytes(info.diskTotalBytes) }) },
      { label: t('computer.load'), value: info.loadAverage?.map((n) => n.toFixed(2)).join(' · ') ?? '', mono: true },
      { label: t('computer.vm'), value: info.vm === null ? t('computer.unknownValue') : info.vm || no },
      { label: t('computer.container'), value: info.container ?? no },
      { label: t('computer.booted'), value: info.bootedAt ? relative(new Date(info.bootedAt), locale) : '' },
    ]
    sections.push({ key: 'system', facts: system.filter((f) => f.value) })
    sections.push({
      key: 'network',
      facts: [info.restricted
        ? { label: t('computer.addresses'), value: t('computer.restricted'), wide: true, quiet: true }
        : { label: t('computer.addresses'), value: info.addresses.map((a) => `${a.address}  ${a.iface}`).join('\n') || t('computer.noAddresses'), wide: true, mono: true }],
    })
  }

  const engine = engineOf(agent, host)
  const fallback = engine ? defaultModelLabelOf(agent, host, engine.id) : null
  const modelLabel = agent.model ? (engine ? modelLabelOf(agent, host, engine.id, agent.model) : agent.model) : null
  const fastModelLabel = agent.fastModel ? (engine ? modelLabelOf(agent, host, engine.id, agent.fastModel) : agent.fastModel) : null
  const provider = providerLabel(agent, host)
  const sep = info?.platform === 'win32' ? '\\' : '/'
  const agentFacts: Fact[] = [
    { label: t('agents.engine'), value: engine ? engineLabel(engine.id) : t('agents.unknown') },
    { label: t('agents.model'), value: modelLabel ?? (fallback ? t('agents.modelDefaultIs', { model: fallback }) : t('agents.modelDefault')), mono: !!modelLabel && modelLabel === agent.model },
    ...(provider ? [{ label: t('agents.provider'), value: provider }] : []),
    ...(fastModelLabel ? [{ label: t('agents.fastModel'), value: fastModelLabel, mono: fastModelLabel === agent.fastModel }] : []),
    ...(info?.agentsDir ? [{ label: t('computer.workdir'), value: `${info.agentsDir}${sep}${agent.id}`, mono: true, wide: true }] : []),
    ...(info?.user ? [{ label: t('computer.user'), value: info.user, mono: true }] : []),
    ...(info?.home ? [{ label: t('computer.home'), value: info.home, mono: true }] : []),
  ]
  sections.push({ key: 'agent', facts: agentFacts })

  if (host && !cloud) {
    const engines = host.detectedEngines?.map((e) => [engineLabel(e.id), e.version].filter(Boolean).join(' ')).join('\n')
    const daemon: Fact[] = [
      { label: t('computer.daemonVersion'), value: host.daemonVersion ? `v${host.daemonVersion}` : t('computer.unknownValue'), mono: true },
      ...(host.daemonOutdated && host.latestDaemonVersion ? [{ label: t('computer.latest'), value: `v${host.latestDaemonVersion}`, mono: true }] : []),
      { label: t('computer.runsAs'), value: host.daemonSupervised === null || host.daemonSupervised === undefined ? t('computer.unknownValue') : t(host.daemonSupervised ? 'computer.runService' : 'computer.runTerminal') },
      { label: t('computer.sandbox'), value: t(host.unsandboxedActive ? 'computer.sandboxOff' : 'computer.sandboxOn') },
      { label: t('computer.internet'), value: t(host.unsandboxedActive || host.networkActive ? 'computer.internetOn' : 'computer.internetOff') },
      {
        label: t('computer.github'),
        value: !computerSupportsCapability(info, 'github.auth')
          ? t('me.computers.daemonUpdateRequired')
          : info?.githubAuth
            ? info.githubAuth.state === 'connected'
              ? t('computer.githubConnected', {
                  login: info.githubAuth.login ?? '?',
                  source: t(info.githubAuth.source === 'device' ? 'me.github.source.device'
                    : info.githubAuth.source === 'pat' ? 'me.github.source.pat' : 'me.github.source.hostGh'),
                })
              : info.githubAuth.state === 'invalid'
                ? t('computer.githubInvalid', {
                    login: info.githubAuth.login ?? '?',
                    error: info.githubAuth.error ?? t('computer.unknownValue'),
                  })
                : t('computer.githubNotConnected')
            : t('computer.githubNotConnected'),
        wide: info?.githubAuth?.state === 'invalid',
        quiet: !computerSupportsCapability(info, 'github.auth'),
      },
      ...(info?.nodeVersion ? [{ label: 'Node', value: info.nodeVersion, mono: true }] : []),
      ...(info?.timezone ? [{ label: t('computer.timezone'), value: info.timezone, mono: true }] : []),
      ...(engines ? [{ label: t('computer.engines'), value: engines, wide: true }] : []),
    ]
    sections.push({ key: 'daemon', facts: daemon })
  }

  const shown = sections.filter((s) => s.facts.length > 0)
  const text = [
    [title, ...tags.map((g) => g.label)].join(' · '),
    ...shown.flatMap((s) => [`\n${t(`computer.section.${s.key}`)}`, ...s.facts.map((f) => `${f.label}: ${f.value.replace(/\n/g, ', ')}`)]),
  ].join('\n')

  return (
    <>
      <div className="nx-computer__head">
        <b>{title}</b>
        <button type="button" className="nx-btn nx-btn--sm" aria-live="polite" onClick={() => copy.copy(text)}>
          {copy.done === 'copied' ? <ICheck /> : <ICopy />}
          {copy.done ? copy.label : t('computer.copyAll')}
        </button>
      </div>
      {tags.length > 0 && (
        <div className="nx-computer__tags">
          {tags.map((g) => (
            <span key={g.label} className="nx-chip" data-tone={g.tone}>
              {g.dot && <i className="nx-computer__dot" aria-hidden />}
              {g.label}
            </span>
          ))}
        </div>
      )}
      {shown.length > 2 && (
        <nav className="nx-computer__nav" aria-label={t('computer.sections')}>
          {shown.map((s) => (
            <button key={s.key} type="button" onClick={() => anchors.current[s.key]?.scrollIntoView({ block: 'start', behavior: 'smooth' })}>
              {t(`computer.section.${s.key}`)}
            </button>
          ))}
        </nav>
      )}
      {shown.map((s) => (
        <section key={s.key} ref={(el) => { anchors.current[s.key] = el }} aria-label={t(`computer.section.${s.key}`)}>
          <h3 className="nx-group-label">{t(`computer.section.${s.key}`)}</h3>
          <dl className="nx-computer__grid">
            {fullRows(s.facts).map((f) => (
              <div key={f.label} className="nx-computer__fact" data-wide={f.wide ? '' : undefined}>
                <dt>{f.label}</dt>
                <dd className={f.mono ? 'nx-mono' : undefined} data-quiet={f.quiet ? '' : undefined}>{f.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </>
  )
}
