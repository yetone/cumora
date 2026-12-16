import { memo, useEffect, useState, type ReactNode } from 'react'
import { api, type ApiAgentEvent, type ApiAgentRun } from '@/api/client'
import { useT } from '@/lib/i18n'
import type { Participant } from '@/types'
import { linkClick, useRoute, withRoute, type Route } from '../../router'
import { IChevronDown, IChevronRight } from '../../ui/icons'
import { PopButton, Segmented } from '../../ui/primitives'
import { isRecord, pretty, runStatus, traceText } from './model'
import { RUN_STATUS_FILTERS, type ObservabilityParams, type RunStatusFilter } from './params'
import {
  AgentFace, AgentPop, Dot, Empty, ErrorLine, Failed, Fold, go, Head, PhoneBar, PhoneStack, Split, useFormat, useLoad, Waiting, type Load,
} from './parts'

type Translate = ReturnType<typeof useT>

function RunStatus({ status }: { status: string }) {
  const t = useT()
  const known = runStatus(status)
  return <Dot tone={known?.tone ?? null}>{known ? t(known.key) : <span className="nx-mono">{status}</span>}</Dot>
}

const RunRow = memo(function RunRow({ run, to, active }: { run: ApiAgentRun; to: string; active: boolean }) {
  const t = useT()
  const f = useFormat()
  return (
    <a href={to} onClick={linkClick} className="nx-room nx-obs__run" aria-current={active ? 'page' : undefined} data-haptic>
      <span className="nx-room__main">
        <span className="nx-room__top">
          <AgentFace id={run.agentId} name={run.agentName} size={20} />
          <span className="nx-room__title">{run.agentName}</span>
          <RunStatus status={run.status} />
          <time className="nx-room__time nx-mono nx-obs__push" dateTime={run.startedAt}>{f.time(run.startedAt)}</time>
        </span>
        <span className="nx-obs__sub nx-mono">{f.dur(run.durationMs)}{run.stage && ` · ${run.stage}`}</span>
        <span className="nx-obs__two" data-bad={run.error ? '' : undefined}>{run.error || run.summary || t('obs.unreadInputs', { n: run.inboxCount })}</span>
        <span className="nx-obs__sub">{t('obs.runCounts', { inbox: f.n(run.inboxCount), tools: f.n(run.toolCallCount), tokens: f.n(run.tokenCount) })}</span>
      </span>
    </a>
  )
})

function RunList({ route, runs, selectedId, phone, filtered }: { route: Route; runs: Load<ApiAgentRun[]>; selectedId: string | null; phone: boolean; filtered: boolean }) {
  const t = useT()
  if (!runs.data) {
    return runs.error
      ? <Failed title={t('obs.runsFailed')} error={runs.error} onRetry={() => runs.reload()} />
      : <Waiting text={t('obs.runsLoading')} />
  }
  if (runs.data.length === 0) {
    return filtered ? <Empty title={t('obs.noMatch')} /> : <Empty title={t('obs.noTraces')} body={t('obs.noTracesBody')} />
  }
  return (
    <div className="nx-obs__scroll nx-scroll">
      <ErrorLine error={runs.error} />
      <div className="nx-rooms nx-obs__rows">
        {runs.data.map((run) => (
          <RunRow key={run.id} run={run} to={withRoute(route, { params: { run: run.id } })} active={!phone && run.id === selectedId} />
        ))}
      </div>
    </div>
  )
}

function Fields({ items }: { items: Array<[string, unknown]> }) {
  const f = useFormat()
  const shown = items.filter(([, v]) => v !== undefined && v !== null && v !== '')
  if (shown.length === 0) return null
  return (
    <dl className="nx-obs__fields">
      {shown.map(([label, v]) => (
        <div key={label}><dt>{label}</dt><dd className="nx-mono">{typeof v === 'number' ? f.n(v) : String(v)}</dd></div>
      ))}
    </dl>
  )
}

function Payload({ label, value, empty }: { label: string; value: unknown; empty?: string }) {
  const t = useT()
  const f = useFormat()
  const traced = traceText(value)
  const text = traced ? traced.text : value === undefined ? '' : pretty(value)
  const size = traced?.length !== undefined ? t('obs.payloadChars', { n: f.n(traced.length) }) : null
  return (
    <div className="nx-obs__pay">
      <div className="nx-obs__payh">
        <span>{label}</span>
        {(size || traced?.truncated) && <span className="nx-mono">{[size, traced?.truncated && t('obs.truncated')].filter(Boolean).join(' · ')}</span>}
      </div>
      <pre className="nx-mono">{text || (empty ?? t('obs.payloadEmpty'))}</pre>
    </div>
  )
}

function InputView({ value }: { value: unknown }) {
  const t = useT()
  if (!Array.isArray(value)) return <Payload label={t('obs.p.input')} value={value} />
  return (
    <div className="nx-obs__group">
      <span className="nx-obs__label">{t('obs.p.inputMessages')}</span>
      {value.map((item, i) => {
        const rec = isRecord(item) ? item : {}
        const content = Array.isArray(rec.content) ? rec.content : []
        return (
          <div key={i} className="nx-obs__msg">
            <Fields items={[['#', i + 1], [t('obs.f.role'), rec.role], [t('obs.f.type'), rec.type], [t('obs.f.call'), rec.callId]]} />
            {rec.output !== undefined && <Payload label={t('obs.p.functionOutput')} value={rec.output} />}
            {content.map((part, j) => {
              const p = isRecord(part) ? part : {}
              const type = typeof p.type === 'string' ? p.type : t('obs.part', { n: j + 1 })
              if (p.text !== undefined) return <Payload key={j} label={type} value={p.text} />
              if (type === 'input_image') {
                return <p key={j} className="nx-obs__image nx-mono">{t('obs.image', { detail: String(p.detail ?? t('obs.imageAuto')), url: String(p.imageUrl ?? '') })}</p>
              }
              return <Payload key={j} label={type} value={p} />
            })}
            {content.length === 0 && rec.content !== undefined && <Payload label={t('obs.p.content')} value={rec.content} />}
          </div>
        )
      })}
    </div>
  )
}

function RequestView({ data }: { data: Record<string, unknown> }) {
  const t = useT()
  const request = isRecord(data.request) ? data.request : {}
  return (
    <>
      <Fields items={[[t('obs.f.model'), data.model], [t('obs.f.hop'), data.hop], [t('obs.f.previous'), data.previousResponseId], [t('obs.f.maxTokens'), request.maxOutputTokens]]} />
      <Payload label={t('obs.p.instructions')} value={data.instructions} />
      <InputView value={data.input} />
    </>
  )
}

function ResponseView({ data }: { data: Record<string, unknown> }) {
  const t = useT()
  const usage = isRecord(data.usage) ? data.usage : {}
  const calls = Array.isArray(data.toolCalls) ? data.toolCalls : []
  return (
    <>
      <Fields
        items={[
          [t('obs.f.model'), data.model], [t('obs.f.hop'), data.hop], [t('obs.f.response'), data.responseId], [t('obs.f.status'), data.status],
          [t('obs.f.inputTokens'), usage.input_tokens], [t('obs.f.outputTokens'), usage.output_tokens],
        ]}
      />
      <Payload label={t('obs.p.outputText')} value={data.outputText} empty={t('obs.noAssistantText')} />
      {calls.length > 0 && (
        <div className="nx-obs__group">
          <span className="nx-obs__label">{t('obs.p.toolCalls')}</span>
          {calls.map((call, i) => {
            const rec = isRecord(call) ? call : {}
            return (
              <div key={i} className="nx-obs__msg">
                <span className="nx-obs__callname nx-mono">{String(rec.name ?? t('obs.toolDefault'))}{rec.callId !== undefined && <span> · {String(rec.callId)}</span>}</span>
                <Payload label={t('obs.p.arguments')} value={rec.arguments ?? rec.rawArguments} />
              </div>
            )
          })}
        </div>
      )}
      <Payload label={t('obs.p.outputItems')} value={data.output} />
    </>
  )
}

function ToolView({ data }: { data: Record<string, unknown> }) {
  const t = useT()
  const f = useFormat()
  return (
    <>
      <Fields
        items={[[t('obs.f.hop'), data.hop], [t('obs.f.call'), data.callId], [t('obs.fact.duration'), typeof data.durationMs === 'number' ? f.dur(data.durationMs) : undefined], [t('obs.f.ok'), data.ok]]}
      />
      {data.args !== undefined && <Payload label={t('obs.p.arguments')} value={data.args} />}
      {data.output !== undefined && <Payload label={t('obs.p.output')} value={data.output} />}
      {data.error !== undefined && data.error !== null && <Payload label={t('obs.p.error')} value={data.error} />}
    </>
  )
}

function EventBody({ event }: { event: ApiAgentEvent }) {
  const t = useT()
  const data = event.data ?? {}
  let view: ReactNode = null
  if (event.kind === 'model.request') view = <RequestView data={data} />
  else if (event.kind === 'model.response') view = <ResponseView data={data} />
  else if (event.kind.startsWith('tool.')) view = <ToolView data={data} />
  return (
    <div className="nx-obs__evb">
      {view}
      <Fold label={t('obs.rawData')}><pre className="nx-obs__raw nx-mono">{pretty(data)}</pre></Fold>
    </div>
  )
}

const EventRow = memo(function EventRow({ event }: { event: ApiAgentEvent }) {
  const f = useFormat()
  const [open, setOpen] = useState(false)
  const has = Object.keys(event.data ?? {}).length > 0
  const head = (
    <>
      <time className="nx-obs__evt nx-mono" dateTime={event.createdAt}>{f.stamp(event.createdAt)}</time>
      <span className="nx-chip nx-obs__lv nx-mono" data-level={event.level}>{event.level}</span>
      <span className="nx-obs__evk nx-mono">{event.kind}</span>
      <span className="nx-obs__evtitle">{event.title}</span>
      <span className="nx-obs__evago">{f.ago(event.createdAt)}</span>
    </>
  )
  return (
    <div className="nx-obs__ev" data-level={event.level}>
      {has ? (
        <button type="button" className="nx-obs__evh" aria-expanded={open} onClick={() => setOpen(!open)}>
          {head}{open ? <IChevronDown className="nx-obs__chev" /> : <IChevronRight className="nx-obs__chev" />}
        </button>
      ) : (
        <div className="nx-obs__evh">{head}<span className="nx-obs__chev" /></div>
      )}
      {open && <EventBody event={event} />}
    </div>
  )
})

function Events({ events }: { events: Load<ApiAgentEvent[]> }) {
  const t = useT()
  if (!events.data) {
    return events.error
      ? <Failed title={t('obs.eventsFailed')} error={events.error} onRetry={() => events.reload()} />
      : <Waiting text={t('obs.eventsLoading')} />
  }
  if (events.data.length === 0) return <Empty body={t('obs.noEvents')} />
  return (
    <>
      <ErrorLine error={events.error} />
      <div className="nx-obs__card">{events.data.map((e) => <EventRow key={e.id} event={e} />)}</div>
    </>
  )
}

function eventCount(t: Translate, n: number): string {
  return t(n === 1 ? 'obs.eventOne' : 'obs.eventCount', { n })
}

function RunDetail({ run, events }: { run: ApiAgentRun; events: Load<ApiAgentEvent[]> }) {
  const t = useT()
  const f = useFormat()
  const known = runStatus(run.status)
  const facts: Array<[string, string]> = [
    [t('obs.fact.started'), f.time(run.startedAt)],
    [t('obs.fact.duration'), f.dur(run.durationMs)],
    [t('obs.fact.stage'), run.stage ?? t('obs.idle')],
    [t('obs.fact.inbox'), f.n(run.inboxCount)],
    [t('obs.fact.tools'), f.n(run.toolCallCount)],
    [t('obs.fact.tokens'), f.n(run.tokenCount)],
  ]
  return (
    <div className="nx-obs__scroll nx-scroll">
      <div className="nx-obs__pad">
        <div className="nx-obs__rdh">
          <AgentFace id={run.agentId} name={run.agentName} size={32} />
          <span className="nx-obs__col">
            <b className="nx-obs__name">{run.agentName}</b>
            <span className="nx-obs__sub nx-mono">{run.id} · {f.time(run.startedAt)}</span>
          </span>
          <RunStatus status={run.status} />
        </div>
        {!known && <p className="nx-obs__note">{t('obs.statusUnknown')}</p>}
        {(run.error || run.summary) && <p className="nx-obs__summary" data-bad={run.error ? '' : undefined}>{run.error || run.summary}</p>}
        <dl className="nx-obs__card nx-obs__facts">
          {facts.map(([k, v]) => <div key={k}><dt>{k}</dt><dd className="nx-mono">{v}</dd></div>)}
        </dl>
        <section className="nx-obs__sec">
          <h3 className="nx-obs__h">{t('obs.events')}{events.data && events.data.length > 0 && <small>{eventCount(t, events.data.length)}</small>}</h3>
          <Events events={events} />
        </section>
      </div>
    </div>
  )
}

function useAutoRefresh(on: boolean, a: Load<unknown>['reload'], b: Load<unknown>['reload']): void {
  useEffect(() => {
    if (!on) return
    const id = window.setInterval(() => {
      if (document.visibilityState === 'hidden') return
      a(true)
      b(true)
    }, 3000)
    return () => window.clearInterval(id)
  }, [on, a, b])
}

export function Traces({ route, params, phone, agents }: { route: Route; params: ObservabilityParams; phone: boolean; agents: Participant[] }) {
  const t = useT()
  const runs = useLoad(`${params.agent ?? ''}|${params.status}`, () => api.getAgentRuns({ agentId: params.agent, status: params.status, limit: 80 }))
  const list = runs.data ?? []
  const listed = list.some((r) => r.id === params.run)
  const first = list[0]?.id ?? null
  const selectedId = phone || listed ? params.run : first
  const events = useLoad(selectedId, () => api.getAgentRunEvents(selectedId as string))
  useAutoRefresh(params.autoRefresh, runs.reload, events.reload)
  const selected = list.find((r) => r.id === selectedId) ?? null
  const here = useRoute().section === 'observability'
  useEffect(() => {
    if (!phone && here && first && !listed) go({ run: first })
  }, [phone, here, first, listed])

  const tools = (
    <>
      <AgentPop agents={agents} value={params.agent} onChange={(agent) => go({ agent })} />
      <PopButton<RunStatusFilter>
        label={t('obs.statusFilter')}
        value={params.status}
        onChange={(status) => go({ status })}
        items={RUN_STATUS_FILTERS.map((s) => ({ key: s, label: s === 'all' ? t('obs.allStatuses') : t(runStatus(s)?.key ?? 'obs.allStatuses') }))}
      />
      <span className="nx-obs__auto">
        <span>{t('obs.autoRefresh')}</span>
        <Segmented
          label={t('obs.autoRefresh')}
          value={params.autoRefresh ? 'on' : 'off'}
          onChange={(k) => go({ autoRefresh: k === 'on' })}
          items={[{ key: 'off', label: t('me.off') }, { key: 'on', label: t('me.on') }]}
        />
      </span>
    </>
  )
  const head = <Head tab="traces" phone={phone} tools={tools} busy={runs.busy && runs.data !== undefined} onRefresh={() => { runs.reload(); events.reload() }} />
  const runList = <RunList route={route} runs={runs} selectedId={selectedId} phone={phone} filtered={params.agent !== null || params.status !== 'all'} />

  let detail: ReactNode = null
  if (selected) detail = <RunDetail key={selected.id} run={selected} events={events} />
  else if (selectedId && !runs.data) detail = runs.error ? <Failed title={t('obs.runsFailed')} error={runs.error} onRetry={() => runs.reload()} /> : <Waiting />
  else if (selectedId) detail = <Empty title={t('obs.runGone')} body={t('obs.runGoneBody')} />
  else if (list.length > 0) detail = <Empty title={t('obs.pickRun')} body={t('obs.pickRunBody')} />

  if (phone) {
    const back = withRoute(route, { params: { run: null } })
    return (
      <PhoneStack
        back={back}
        base={<section className="nx-obs__phone" aria-label={t('nav.observe')}>{head}{runList}</section>}
        detail={params.run === null ? null : (
          <div className="nx-obs__pushed">
            <PhoneBar back={t('obs.backToRuns')} to={back}>{selected ? t('obs.runTitle', { agent: selected.agentName }) : t('obs.tabTraces')}</PhoneBar>
            {detail}
          </div>
        )}
      />
    )
  }
  return (
    <>
      {head}
      <Split label={t('obs.tabTraces')} list={runList}>{detail}</Split>
    </>
  )
}
