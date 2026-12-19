import type { ReactNode } from 'react'
import { api, type ApiTriageEconomics, type ApiWakeEconomics } from '@/api/client'
import { useT } from '@/lib/i18n'
import type { Participant } from '@/types'
import { IAlert, IInfo } from '../../ui/icons'
import { isSmallModel, perMillion, signedUsd, usd, type Tone } from './model'
import type { ObservabilityParams } from './params'
import { AgentPop, Dot, Empty, ErrorLine, Failed, Fold, go, Head, Table, useFormat, useLoad, Waiting, WindowPop, windowLabel, type Load } from './parts'

type Translate = ReturnType<typeof useT>

function Note({ info, children }: { info?: boolean; children: ReactNode }) {
  return <div className="nx-obs__notebox" data-info={info ? '' : undefined}>{info ? <IInfo /> : <IAlert />}<span>{children}</span></div>
}

interface Row { label: string; sub: string; value: string; tone?: Tone; extra?: ReactNode }

function Rows({ rows }: { rows: Row[] }) {
  return (
    <div className="nx-obs__card">
      {rows.map((r) => (
        <div key={r.label} className="nx-obs__vrow">
          <span className="nx-obs__col">
            <span>{r.label}</span>
            <span className="nx-obs__sub">{r.sub}</span>
          </span>
          {r.extra}
          <span className="nx-obs__val nx-mono" data-tone={r.tone}>{r.value}</span>
        </div>
      ))}
    </div>
  )
}

function Section({ title, sub, children }: { title: string; sub?: string; children: ReactNode }) {
  return (
    <section className="nx-obs__sec">
      <h3 className="nx-obs__h">{title}{sub && <small>{sub}</small>}</h3>
      {children}
    </section>
  )
}

interface Price { tier: 'small' | 'big'; model: string; inPer1M: number; cachedInPer1M: number; outPer1M: number; estimated: boolean }

function Prices({ rows }: { rows: Price[] }) {
  const t = useT()
  if (rows.length === 0) return null
  return (
    <Section title={t('obs.prices')} sub={t('obs.pricesSub')}>
      <Table>
        <thead>
          <tr><th>{t('obs.col.tier')}</th><th className="nx-obs__l">{t('obs.col.model')}</th><th>{t('obs.col.input')}</th><th>{t('obs.col.cacheRead')}</th><th>{t('obs.col.output')}</th><th /></tr>
        </thead>
        <tbody>
          {rows.map((p) => (
            <tr key={`${p.tier}:${p.model}`}>
              <td>{t(p.tier === 'small' ? 'obs.tierSmall' : 'obs.tierBig')}</td>
              <td className="nx-mono nx-obs__l">{p.model}</td>
              <td className="nx-mono">{perMillion(p.inPer1M)}</td>
              <td className="nx-mono">{perMillion(p.cachedInPer1M)}</td>
              <td className="nx-mono">{perMillion(p.outPer1M)}</td>
              <td>{p.estimated && <span className="nx-chip nx-obs__est">{t('obs.estimated')}</span>}</td>
            </tr>
          ))}
        </tbody>
      </Table>
    </Section>
  )
}

function Report<T>({ res, children }: { res: Load<T>; children: (data: T) => ReactNode }) {
  const t = useT()
  if (!res.data) {
    return res.error
      ? <Failed title={t('obs.costFailed')} error={res.error} onRetry={() => res.reload()} />
      : <Waiting text={t('obs.costLoading')} />
  }
  return (
    <div className="nx-obs__scroll nx-scroll">
      <div className="nx-obs__pad nx-obs__report">
        <ErrorLine error={res.error} />
        {children(res.data)}
      </div>
    </div>
  )
}

function TriageReport({ data, agentPicked, hours }: { data: ApiTriageEconomics; agentPicked: boolean; hours: number }) {
  const t = useT()
  const f = useFormat()
  const net = data.estimatedNetSavingsUsd
  const head = (
    <>
      <p className="nx-obs__intro">{t('obs.triageIntro')}</p>
      <Note>{t('obs.estimateNote')}</Note>
      <Fold label={t('obs.whyEstimate')}><p className="nx-obs__para">{t('obs.triageEstimateBody')}</p></Fold>
    </>
  )
  if (data.triageCount === 0) {
    return (
      <>
        {head}
        <Empty title={t('obs.triageNone')} body={t('obs.triageNoneBody')} />
        <Prices rows={data.priceTable.map((p) => ({ ...p, tier: isSmallModel(p.model) ? 'small' : 'big' }))} />
      </>
    )
  }
  const recentEstimate = (row: ApiTriageEconomics['recent'][number]): ReactNode => {
    if (row.actionable || row.estSavingUsd == null) return row.reason ?? ''
    const saved = row.estSavingUsd >= 0
    return <Dot tone={saved ? 'ok' : 'bad'}>{t(saved ? 'obs.estSaved' : 'obs.estLost', { amount: usd(Math.abs(row.estSavingUsd)) })}</Dot>
  }
  return (
    <>
      {head}
      <p className="nx-obs__lead">
        {t(net >= 0 ? 'obs.leadSaved' : 'obs.leadLost', { window: windowLabel(t, hours), amount: net >= 0 ? signedUsd(net) : usd(-net) })}
      </p>
      <Rows
        rows={[
          { label: t('obs.netSavings'), sub: t(net >= 0 ? 'obs.netPos' : 'obs.netNeg'), value: signedUsd(net), tone: net >= 0 ? 'ok' : 'bad' },
          { label: t('obs.avoided'), sub: t('obs.avoidedSub', { skips: f.n(data.triageSkipCount), cost: usd(data.avgTurnCostUsd) }), value: usd(data.estimatedAvoidedUsd), tone: 'ok' },
          { label: t('obs.triageSpend'), sub: t('obs.triageSpendSub', { n: f.n(data.triageCount), measured: f.n(data.triageMeasuredCount) }), value: usd(data.triageCostUsd) },
          { label: t('obs.overhead'), sub: t('obs.overheadSub', { n: f.n(data.triageWakeCount) }), value: usd(data.triageOverheadUsd), tone: data.triageOverheadUsd > 0 ? 'warn' : undefined },
          { label: t('obs.cacheHit'), sub: t('obs.cacheHitSub', { turns: f.n(data.turnCount), cost: usd(data.avgTurnCostUsd) }), value: f.pct(data.turnCacheHitRate) },
          { label: t('obs.skipRate'), sub: t('obs.skipRateSub', { tokens: f.n(data.triageInputTokens) }), value: f.pct(data.triageSkipCount / data.triageCount) },
        ]}
      />
      {data.byoaShare > 0 && <Note info>{t('obs.byoaNote', { share: f.pct(data.byoaShare) })}</Note>}
      <Fold label={t('obs.savedMeans')}>
        <p className="nx-obs__para">{t('obs.savedMeansBody')}{data.costEstimated && ` ${t('obs.listPriceNote')}`}</p>
      </Fold>
      {!agentPicked && data.perAgent.length > 0 && (
        <Section title={t('obs.perAgent')}>
          <Table>
            <thead>
              <tr>
                <th>{t('obs.col.agent')}</th><th>{t('obs.col.triages')}</th><th>{t('obs.col.skipPct')}</th><th>{t('obs.col.triageUsd')}</th>
                <th>{t('obs.col.avgTurn')}</th><th>{t('obs.col.cacheHit')}</th><th>{t('obs.col.estNet')}</th>
              </tr>
            </thead>
            <tbody>
              {data.perAgent.map((a) => (
                <tr key={a.agentId}>
                  <td>{a.agentName}</td>
                  <td className="nx-mono">{f.n(a.triageCount)}</td>
                  <td className="nx-mono">{a.triageCount > 0 ? f.pct(a.skipCount / a.triageCount) : '—'}</td>
                  <td className="nx-mono">{usd(a.triageCostUsd)}</td>
                  <td className="nx-mono">{usd(a.avgTurnCostUsd)}</td>
                  <td className="nx-mono">{f.pct(a.turnCacheHitRate)}</td>
                  <td className="nx-mono" data-tone={a.estimatedNetSavingsUsd >= 0 ? 'ok' : 'bad'}>{signedUsd(a.estimatedNetSavingsUsd)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Section>
      )}
      <Prices rows={data.unitPrices.map((p) => ({ ...p, tier: p.role === 'triage' ? 'small' : 'big' }))} />
      {data.recent.length > 0 && (
        <Section title={t('obs.recent')}>
          <Table>
            <thead>
              <tr>
                <th>{t('obs.col.time')}</th><th className="nx-obs__l">{t('obs.col.agent')}</th><th className="nx-obs__l">{t('obs.col.result')}</th><th className="nx-obs__l">{t('obs.col.engine')}</th>
                <th>{t('obs.col.cost')}</th><th>{t('obs.col.tokens')}</th><th className="nx-obs__l">{t('obs.col.estimate')}</th>
              </tr>
            </thead>
            <tbody>
              {data.recent.map((row) => (
                <tr key={row.id}>
                  <td className="nx-mono">{f.time(row.createdAt)}</td>
                  <td className="nx-obs__l">{row.agentName}</td>
                  <td className="nx-obs__l"><Dot tone={row.actionable ? 'run' : 'mute'}>{t(row.actionable ? 'obs.woke' : 'obs.status.skipped')}</Dot></td>
                  <td className="nx-mono nx-obs__l">{row.source}</td>
                  <td className="nx-mono">{row.measured ? usd(row.costUsd) : '—'}</td>
                  <td className="nx-mono">{row.measured ? t('obs.tokenDetail', { input: f.n(row.inputTokens), cache: f.n(row.cachedInputTokens) }) : t('obs.unmeasured')}</td>
                  <td className="nx-obs__wrap">{recentEstimate(row)}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        </Section>
      )}
    </>
  )
}

function kindLabel(t: Translate, kind: string): string {
  return t(kind === 'group' ? 'obs.kindGroup' : 'obs.kindDirect')
}

function Spread({ hist, label }: { hist: ApiWakeEconomics['turnsPerMessage'][number]['hist']; label: string }) {
  const f = useFormat()
  const max = Math.max(1, ...hist.map((h) => h.messages))
  return (
    <div className="nx-obs__dist" role="img" aria-label={`${label}: ${hist.map((h) => `${h.turns} → ${h.messages}`).join(', ')}`}>
      {hist.map((h) => (
        <div key={h.turns}>
          <span className="nx-mono">{f.n(h.messages)}</span>
          <b style={{ height: `${Math.round((h.messages / max) * 56)}px` }} />
          <span className="nx-mono">{h.turns}</span>
        </div>
      ))}
    </div>
  )
}

function WakesReport({ data, agentPicked, hours }: { data: ApiWakeEconomics; agentPicked: boolean; hours: number }) {
  const t = useT()
  const f = useFormat()
  const totals = data.buckets.reduce((s, b) => ({ runs: s.runs + b.runs, silent: s.silent + b.silentRuns, spend: s.spend + b.silentSpendUsd }), { runs: 0, silent: 0, spend: 0 })
  const intro = <p className="nx-obs__intro">{t('obs.wakesIntro')}</p>
  if (totals.runs === 0) return <>{intro}<Empty title={t('obs.wakesNone')} body={t('obs.wakesNoneBody')} /></>
  const rate = totals.silent / totals.runs
  const group = data.buckets.find((b) => b.conversationKind === 'group')
  return (
    <>
      {intro}
      {data.costEstimated && (
        <>
          <Note>{t('obs.wakesEstimateNote')}</Note>
          <Fold label={t('obs.whyEstimate')}><p className="nx-obs__para">{t('obs.wakesEstimateBody')}</p></Fold>
        </>
      )}
      <p className="nx-obs__lead">{t('obs.wakesLead', { window: windowLabel(t, hours), silent: f.n(totals.silent), runs: f.n(totals.runs) })}</p>
      <Rows
        rows={[
          {
            label: t('obs.silentRate'),
            sub: t('obs.silentRateSub', { silent: f.n(totals.silent), runs: f.n(totals.runs) }),
            value: f.pct(rate),
            tone: rate > 0.3 ? 'warn' : undefined,
            extra: rate > 0.3 ? <Dot tone="warn">{t('obs.over30')}</Dot> : undefined,
          },
          {
            label: t('obs.silentGroup'),
            sub: t('obs.silentGroupSub', { runs: f.n(group?.runs ?? 0) }),
            value: group && group.runs > 0 ? f.pct(group.silentRate) : '—',
            tone: group && group.silentRate > 0.3 ? 'warn' : undefined,
          },
          { label: t('obs.silentSpend'), sub: t('obs.silentSpendSub'), value: usd(totals.spend), tone: totals.spend > 0 ? 'bad' : undefined },
          { label: t('obs.wakesMeasured'), sub: t('obs.wakesMeasuredSub', { window: windowLabel(t, data.sinceHours) }), value: f.n(totals.runs) },
        ]}
      />
      <Section title={t('obs.byKind')}>
        <Table>
          <thead>
            <tr><th>{t('obs.col.kind')}</th><th>{t('obs.col.wakes')}</th><th>{t('obs.col.silent')}</th><th>{t('obs.col.silentPct')}</th><th>{t('obs.col.silentUsd')}</th></tr>
          </thead>
          <tbody>
            {data.buckets.map((b) => (
              <tr key={b.conversationKind}>
                <td>{kindLabel(t, b.conversationKind)}</td>
                <td className="nx-mono">{f.n(b.runs)}</td>
                <td className="nx-mono">{f.n(b.silentRuns)}</td>
                <td className="nx-mono">{f.pct(b.silentRate)}</td>
                <td className="nx-mono">{usd(b.silentSpendUsd)}</td>
              </tr>
            ))}
          </tbody>
        </Table>
        <p className="nx-obs__para">{t('obs.wakesFootnote')}</p>
      </Section>
      {data.turnsPerMessage.length > 0 && (
        <Section title={t('obs.fanout')} sub={agentPicked ? t('obs.roomWide') : undefined}>
          {data.turnsPerMessage.map((b) => (
            <div key={b.conversationKind} className="nx-obs__card nx-obs__fan">
              <div className="nx-obs__fanhead">
                <b>{kindLabel(t, b.conversationKind)}</b>
                <span className="nx-obs__sub">
                  {t('obs.fanoutLine', { messages: f.n(b.messages), turns: f.n(b.turns), avg: f.one(b.avgTurns), median: f.one(b.medianTurns) })}
                </span>
              </div>
              <Spread hist={b.hist} label={kindLabel(t, b.conversationKind)} />
            </div>
          ))}
          <p className="nx-obs__para">{t('obs.fanoutFootnote')}</p>
        </Section>
      )}
    </>
  )
}

export function Costs({ tab, params, phone, agents }: { tab: 'triage' | 'wakes'; params: ObservabilityParams; phone: boolean; agents: Participant[] }) {
  const t = useT()
  const key = `${params.agent ?? ''}|${params.hours}`
  const filters = { agentId: params.agent, sinceHours: params.hours }
  const triage = useLoad(tab === 'triage' ? key : null, () => api.getTriageEconomics(filters))
  const wakes = useLoad(tab === 'wakes' ? key : null, () => api.getWakeEconomics(filters))
  const res = tab === 'triage' ? triage : wakes
  const tools = (
    <>
      <AgentPop agents={agents} value={params.agent} onChange={(agent) => go({ agent })} />
      <WindowPop hours={params.hours} />
    </>
  )
  const agentPicked = params.agent !== null
  const body = (
    <>
      <Head tab={tab} phone={phone} tools={tools} busy={res.busy && res.data !== undefined} onRefresh={() => res.reload()} />
      {tab === 'triage'
        ? <Report res={triage}>{(data) => <TriageReport data={data} agentPicked={agentPicked} hours={params.hours} />}</Report>
        : <Report res={wakes}>{(data) => <WakesReport data={data} agentPicked={agentPicked} hours={params.hours} />}</Report>}
    </>
  )
  return phone ? <section className="nx-obs__phone" aria-label={t('nav.observe')}>{body}</section> : body
}
