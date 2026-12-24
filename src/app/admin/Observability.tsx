/**
 * Observability: every LLM call, cloud and BYOA, by the business purpose that
 * spent it. The filters stay on the page; Refresh and auto refresh read past
 * the server's short cache, and a filter change keeps the numbers on screen
 * until the new ones arrive.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  adminApi, type LlmObservabilityPayload, type LlmRollupRow, type LlmSummary, type LlmTopAgentRow, type LlmTrendBucket,
} from '@/admin/api'
import { useLocale, useT, type MessageKey } from '@/lib/i18n'
import { marked } from '../auth/Card'
import { clock, relative } from '../format'
import { ErrorLine, errorText, Pending, PopUp, Seg } from '../sections/me/parts'
import { Avatar } from '../ui/Avatar'
import { Combobox } from '../ui/Combobox'
import { IArrowDown, IArrowUp, IChevronRight, IListFilter, IRefresh } from '../ui/icons'
import { Dialog, IconButton, Spinner } from '../ui/primitives'
import { DrillPanel, type Drill } from './Drill'
import { amountOf, fmtInt, fmtPct, fmtTokens, fmtUsd, isByoa, purposeBlurb, purposeLabel, Table, tokensOf, type Unit } from './parts'

type Source = 'all' | 'cloud' | 'byoa'
const RANGES = [1, 7, 30, 90] as const
type Range = (typeof RANGES)[number]
const RANGE_KEY: Record<Range, MessageKey> = { 1: 'admin.obs.range.1', 7: 'admin.obs.range.7', 30: 'admin.obs.range.30', 90: 'admin.obs.range.90' }
const AUTO = ['0', '30000', '60000', '300000'] as const
type Auto = (typeof AUTO)[number]
const AUTO_KEY: Record<Exclude<Auto, '0'>, MessageKey> = { 30000: 'admin.obs.auto.30', 60000: 'admin.obs.auto.60', 300000: 'admin.obs.auto.300' }

const cacheTone = (rate: number | null): 'ok' | 'wait' | 'bad' | undefined =>
  rate === null ? undefined : rate >= 0.7 ? 'ok' : rate >= 0.3 ? 'wait' : 'bad'

export function ObservabilityPage({ fold }: { fold: boolean }) {
  const t = useT()
  const locale = useLocale()
  const [days, setDays] = useState<Range>(30)
  const [source, setSource] = useState<Source>('all')
  const [unit, setUnit] = useState<Unit>('tokens')
  const [model, setModel] = useState('')
  const [company, setCompany] = useState('')
  const [auto, setAuto] = useState<Auto>('0')
  const [data, setData] = useState<LlmObservabilityPayload | null>(null)
  const [models, setModels] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [tick, setTick] = useState(0)
  const [refreshing, setRefreshing] = useState(false)
  const [updated, setUpdated] = useState<Date | null>(null)
  const [drill, setDrill] = useState<Drill | null>(null)
  const [filters, setFilters] = useState(false)
  const fresh = useRef(false)

  useEffect(() => {
    let live = true
    const bypass = fresh.current
    fresh.current = false
    setError(null)
    adminApi.observabilityLlm({ sinceDays: days, ...(model ? { model } : {}), ...(company ? { companyId: company } : {}), ...(bypass ? { fresh: true } : {}) })
      .then((r) => {
        if (!live) return
        setData(r)
        setUpdated(new Date())
        // The model list comes from an unfiltered answer; a filtered one lists only its matches.
        if (!model) setModels([...new Set(r.rollup.map((x) => x.model))].sort())
      })
      .catch((e) => { if (live) setError(errorText(e)) })
      .finally(() => { if (live) setRefreshing(false) })
    return () => { live = false }
  }, [days, model, company, tick])
  const refresh = useCallback(() => {
    fresh.current = true
    setRefreshing(true)
    setTick((n) => n + 1)
  }, [])
  useEffect(() => {
    const ms = Number(auto)
    if (!ms) return
    const id = window.setInterval(refresh, ms)
    return () => window.clearInterval(id)
  }, [auto, refresh])

  // The source filter is the client's: switching it is instant. The summary stays global.
  const rollup = useMemo(() => (data?.rollup ?? []).filter((r) => source === 'all' || (source === 'byoa' ? isByoa(r.source) : r.source === source)), [data, source])

  const rangeSeg = <Seg wide={fold} label={t('admin.obs.rangeLabel')} value={String(days) as `${Range}`} onChange={(v) => setDays(Number(v) as Range)} items={RANGES.map((d) => ({ key: String(d) as `${Range}`, label: t(RANGE_KEY[d]) }))} />
  const controls: Array<[string, ReactNode]> = [
    [t('admin.obs.sourceLabel'), <Seg key="s" label={t('admin.obs.sourceLabel')} value={source} onChange={setSource} items={[{ key: 'all', label: t('admin.obs.source.all') }, { key: 'cloud', label: t('admin.obs.source.cloud') }, { key: 'byoa', label: t('admin.obs.source.byoa') }]} />],
    [t('admin.obs.unitLabel'), <Seg key="u" label={t('admin.obs.unitLabel')} value={unit} onChange={setUnit} items={[{ key: 'tokens', label: t('admin.obs.unit.tokens') }, { key: 'usd', label: t('admin.obs.unit.usd') }]} />],
    [t('admin.obs.model'), (
      <span key="m" className="nx-adm-combo">
        <Combobox
          label={t('admin.obs.model')}
          value={model}
          onChange={setModel}
          options={[{ value: '', label: t('admin.obs.modelAll') }, ...models.map((m) => ({ value: m, label: m }))]}
          searchPlaceholder={t('admin.obs.modelSearch')}
          allowCustom
          customLabel={(m) => t('admin.obs.modelCustom', { model: m })}
        />
      </span>
    )],
    [t('admin.obs.workspace'), (
      <span key="w" className="nx-adm-combo">
        <Combobox
          label={t('admin.obs.workspace')}
          value={company}
          onChange={setCompany}
          options={[
            { value: '', label: t('admin.obs.workspaceAll', { n: fmtInt(data?.tenants.length ?? 0, locale) }) },
            ...[...(data?.tenants ?? [])].sort((a, b) => (unit === 'usd' ? b.costUsd - a.costUsd : tokensOf(b) - tokensOf(a))).map((w) => ({
              value: w.companyId,
              label: w.name?.trim() || w.slug?.trim() || `${w.companyId.slice(0, 8)}…`,
              hint: amountOf(unit, w.costUsd, tokensOf(w)),
            })),
          ]}
          searchPlaceholder={t('admin.obs.workspaceSearch')}
        />
      </span>
    )],
  ]
  const autoPop = <PopUp label={t('admin.obs.auto')} value={auto} onChange={setAuto} items={AUTO.map((k) => ({ key: k, label: k === '0' ? t('admin.obs.autoOff') : t('admin.obs.autoEvery', { every: t(AUTO_KEY[k]) }) }))} />
  const refreshBtn = (
    <IconButton label={t('admin.obs.refresh')} disabled={refreshing} aria-busy={refreshing || undefined} onClick={refresh}>
      {refreshing ? <Spinner /> : <IRefresh />}
    </IconButton>
  )
  const stamp = updated && (
    <span className="nx-adm-stamp" aria-live="polite">
      {t('admin.obs.updated', { time: clock(updated, locale) })}
      {auto !== '0' && ` · ${t('admin.obs.autoEvery', { every: t(AUTO_KEY[auto]) })}`}
    </span>
  )

  return (
    <>
      <header className="nx-adm-head">
        {rangeSeg}
        {fold ? (
          <button type="button" className="nx-me-btn" onClick={() => setFilters(true)}><IListFilter />{t('admin.obs.filters')}</button>
        ) : controls.map(([, c]) => c)}
        <span className="nx-adm-tools">
          {!fold && stamp}
          {refreshBtn}
          {!fold && autoPop}
        </span>
      </header>
      <div className="nx-adm-scroll nx-scroll">
        <div className="nx-adm-col nx-adm-col--wide">
          {fold && stamp}
          {error && <ErrorLine message={t('admin.obs.loadFailed', { error })} onRetry={refresh} />}
          {!data ? !error && <Pending>{t('admin.obs.loading')}</Pending> : (
            <>
              <Summary summary={data.summary} rollup={rollup} unit={unit} days={days} />
              {unit === 'usd' && <p className="nx-me-note">{t('admin.obs.usdNote')}</p>}
              {data.summary.totalCalls === 0 && rollup.length === 0 ? (
                <div className="nx-adm-list"><div className="nx-adm-empty"><b>{t('admin.obs.empty')}</b><span>{t('admin.obs.emptyHint')}</span></div></div>
              ) : (
                <>
                  <div className="nx-adm-two">
                    <Daily buckets={data.trend} unit={unit} />
                    <Cache summary={data.summary} trend={data.trend} rollup={rollup} unit={unit} />
                  </div>
                  <Rollup rows={rollup} unit={unit} onDrill={(r) => setDrill({ kind: 'bucket', purpose: r.purpose, model: r.model, source: r.source })} />
                  <div className="nx-adm-two">
                    <Agents rows={data.topAgents} unit={unit} onDrill={(a) => a.agentId && setDrill({ kind: 'agent', agentId: a.agentId, name: a.agentName })} />
                    <Daemons rows={data.daemonVersions} unit={unit} />
                  </div>
                </>
              )}
            </>
          )}
        </div>
      </div>
      {drill && (
        <DrillPanel
          drill={drill}
          days={days}
          company={company}
          unit={unit}
          tick={tick}
          onDrill={setDrill}
          onClose={() => setDrill(null)}
        />
      )}
      {fold && (
        <Dialog open={filters} onClose={() => setFilters(false)} title={t('admin.obs.filters')}>
          <div className="nx-form">
            {controls.map(([label, c]) => (
              <div key={label} className="nx-field">
                <span className="nx-field__label">{label}</span>
                {c}
              </div>
            ))}
            <div className="nx-field">
              <span className="nx-field__label">{t('admin.obs.auto')}</span>
              {autoPop}
            </div>
            <div className="nx-form__actions">
              <button type="button" className="nx-btn nx-btn--primary" onClick={() => setFilters(false)}>{t('me.done')}</button>
            </div>
          </div>
        </Dialog>
      )}
    </>
  )
}

function Summary({ summary, rollup, unit, days }: { summary: LlmSummary; rollup: LlmRollupRow[]; unit: Unit; days: Range }) {
  const t = useT()
  const locale = useLocale()
  // The top purpose follows the unit: by cost from the server, by tokens from
  // the rows on screen, since a cheap model can burn the most tokens.
  const top = useMemo(() => {
    if (unit === 'usd') return summary.topPurpose?.purpose ?? null
    const by = new Map<string, number>()
    for (const r of rollup) by.set(r.purpose, (by.get(r.purpose) ?? 0) + tokensOf(r))
    return [...by.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null
  }, [unit, summary.topPurpose, rollup])
  const input = summary.totalInputTokens + summary.totalCachedInputTokens
  const parts = [
    t(days === 1 ? 'admin.obs.sumDay' : 'admin.obs.sumDays', { n: days }),
    unit === 'usd'
      ? t('admin.obs.sumUsd', { total: fmtUsd(summary.totalCostUsd), input: fmtTokens(input), output: fmtTokens(summary.totalOutputTokens) })
      : t('admin.obs.sumTokens', { total: fmtTokens(input + summary.totalOutputTokens), input: fmtTokens(input), cached: fmtTokens(summary.totalCachedInputTokens), output: fmtTokens(summary.totalOutputTokens) }),
    t('admin.obs.sumCalls', { calls: fmtInt(summary.totalCalls, locale), limited: fmtInt(summary.rateLimitedCalls, locale) }),
    top && t('admin.obs.sumTop', { purpose: purposeLabel(t, top) }),
  ].filter(Boolean) as string[]
  return (
    <p className="nx-adm-sum">
      {marked(parts.join(' · '))}
      {' · '}
      <span data-tone={summary.failureRate > 0.05 ? 'bad' : undefined}>{marked(t('admin.obs.sumFailed', { rate: fmtPct(summary.failureRate) }))}</span>
      {' · '}
      {marked(t('admin.obs.sumTenants', { n: fmtInt(summary.activeTenants, locale) }))}
    </p>
  )
}

/* ── Daily use, stacked by purpose ─────────────────────────────────── */
/** Four purposes and the rest; five tints of the primary color. */
const SERIES = 4

function Daily({ buckets, unit }: { buckets: LlmTrendBucket[]; unit: Unit }) {
  const t = useT()
  const value = useCallback((b: LlmTrendBucket) => (unit === 'usd' ? b.costUsd : b.inputTokens + b.cachedInputTokens), [unit])
  const chart = useMemo(() => {
    const total = new Map<string, number>()
    const byDay = new Map<string, Map<string, number>>()
    for (const b of buckets) {
      total.set(b.purpose, (total.get(b.purpose) ?? 0) + value(b))
      const day = byDay.get(b.day) ?? new Map<string, number>()
      day.set(b.purpose, (day.get(b.purpose) ?? 0) + value(b))
      byDay.set(b.day, day)
    }
    const ranked = [...total.entries()].sort((a, b) => b[1] - a[1]).map(([p]) => p)
    const shown = ranked.slice(0, SERIES)
    const rest = ranked.slice(SERIES)
    const days = [...byDay.keys()].sort()
    const rows = days.map((d) => {
      const m = byDay.get(d) ?? new Map<string, number>()
      const own = shown.map((p) => m.get(p) ?? 0)
      return rest.length ? [...own, rest.reduce((s, p) => s + (m.get(p) ?? 0), 0)] : own
    })
    const legend = shown.map((p) => ({ label: purposeLabel(t, p), title: purposeBlurb(t, p), total: total.get(p) ?? 0 }))
    if (rest.length) legend.push({ label: t('admin.obs.other'), title: rest.map((p) => purposeLabel(t, p)).join(', '), total: rest.reduce((s, p) => s + (total.get(p) ?? 0), 0) })
    const max = Math.max(0, ...rows.map((r) => r.reduce((s, v) => s + v, 0)))
    return { days, rows, legend, max }
  }, [buckets, value, t])
  const fmt = (n: number) => (unit === 'usd' ? fmtUsd(n) : fmtTokens(n))
  const W = 600
  const H = 150
  const bw = W / Math.max(1, chart.days.length)
  const mid = Math.floor((chart.days.length - 1) / 2)
  return (
    <section className="nx-adm-box">
      <h2 className="nx-adm-h">{t('admin.obs.daily')}<small>{t(unit === 'usd' ? 'admin.obs.dailyUsd' : 'admin.obs.dailyTokens')}</small></h2>
      {chart.days.length === 0 || chart.max === 0 ? <p className="nx-adm-muted">{t('admin.obs.noDaily')}</p> : (
        <>
          <span className="nx-adm-axis nx-mono">{fmt(chart.max)}</span>
          <svg className="nx-adm-chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={t('admin.obs.daily')}>
            <line className="nx-adm-grid" x1="0" x2={W} y1={H / 2} y2={H / 2} />
            <line className="nx-adm-grid" x1="0" x2={W} y1={H - 0.5} y2={H - 0.5} />
            {chart.rows.map((row, i) => {
              let y = H
              const sum = row.reduce((s, v) => s + v, 0)
              return (
                <g key={chart.days[i]}>
                  <title>{`${chart.days[i]}: ${fmt(sum)}`}</title>
                  {row.map((v, k) => {
                    const h = (v / chart.max) * (H - 4)
                    y -= h
                    return <rect key={k} data-s={k} x={i * bw + bw * 0.15} y={y} width={bw * 0.7} height={h} />
                  })}
                </g>
              )
            })}
          </svg>
          <div className="nx-adm-axis nx-adm-axis--x nx-mono">
            <span>{chart.days[0].slice(5)}</span>
            {chart.days.length > 2 && <span>{chart.days[mid].slice(5)}</span>}
            {chart.days.length > 1 && <span>{chart.days[chart.days.length - 1].slice(5)}</span>}
          </div>
          <div className="nx-adm-legend">
            {chart.legend.map((l, k) => (
              <span key={l.label} title={l.title}><i data-s={k} />{l.label} <span className="nx-mono">{fmt(l.total)}</span></span>
            ))}
          </div>
        </>
      )}
    </section>
  )
}

/* ── Cache health ──────────────────────────────────────────────────── */
function Cache({ summary, trend, rollup, unit }: { summary: LlmSummary; trend: LlmTrendBucket[]; rollup: LlmRollupRow[]; unit: Unit }) {
  const t = useT()
  const bars = useMemo(() => {
    const m = new Map<string, { uncached: number; cached: number; savable: number; cost: number }>()
    for (const r of rollup) {
      const cur = m.get(r.purpose) ?? { uncached: 0, cached: 0, savable: 0, cost: 0 }
      cur.uncached += r.inputTokens
      cur.cached += r.cachedInputTokens
      cur.savable += r.savableUsd
      cur.cost += r.costUsd
      m.set(r.purpose, cur)
    }
    // The biggest thing to fix first: savable dollars, or uncached tokens.
    return [...m.entries()].map(([purpose, v]) => ({ purpose, ...v, rate: v.uncached + v.cached > 0 ? v.cached / (v.uncached + v.cached) : null }))
      .sort((a, b) => (unit === 'usd' ? b.savable - a.savable : b.uncached - a.uncached))
  }, [rollup, unit])
  const daily = useMemo(() => {
    const m = new Map<string, { uncached: number; cached: number }>()
    for (const b of trend) {
      const cur = m.get(b.day) ?? { uncached: 0, cached: 0 }
      cur.uncached += b.inputTokens
      cur.cached += b.cachedInputTokens
      m.set(b.day, cur)
    }
    return [...m.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([day, v]) => ({ day, rate: v.uncached + v.cached > 0 ? v.cached / (v.uncached + v.cached) : null }))
  }, [trend])
  const hit = summary.cacheHitRate
  const W = 600
  const H = 60
  const x = (i: number) => (daily.length === 1 ? W / 2 : (i / (daily.length - 1)) * W)
  const points = daily.map((d, i) => (d.rate === null ? null : { day: d.day, x: x(i), y: H - d.rate * H, rate: d.rate })).filter((p) => p !== null)
  return (
    <section className="nx-adm-box">
      <h2 className="nx-adm-h">{t('admin.obs.cache')}</h2>
      <p className="nx-adm-line">
        {hit === null ? t('admin.obs.noInput') : <span data-tone={cacheTone(hit)}>{marked(t('admin.obs.cacheHit', { rate: fmtPct(hit) }))}</span>}
        {hit !== null && ' · '}
        {hit !== null && marked(unit === 'usd'
          ? t('admin.obs.cacheMoney', { amount: fmtUsd(summary.savableUsd) })
          : t('admin.obs.cacheTokens', { n: fmtTokens(summary.totalInputTokens) }))}
      </p>
      {points.length > 0 && (
        <svg className="nx-adm-chart nx-adm-chart--line" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={t('admin.obs.cacheDaily')}>
          <line className="nx-adm-grid nx-adm-grid--dash" x1="0" x2={W} y1={H / 2} y2={H / 2} />
          <polyline className="nx-adm-line-path" points={points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ')} />
          {points.map((p) => <circle key={p.day} className="nx-adm-dot" cx={p.x} cy={p.y} r={2.5}><title>{`${p.day}: ${fmtPct(p.rate)}`}</title></circle>)}
        </svg>
      )}
      <div className="nx-adm-meters">
        {bars.length === 0 ? <p className="nx-adm-muted">{t('admin.obs.noInput')}</p> : bars.map((b) => (
          <div key={b.purpose} className="nx-adm-meter">
            <span className="nx-adm-meter__label">{purposeLabel(t, b.purpose)}</span>
            <span className="nx-adm-meter__track" role="progressbar" aria-label={purposeLabel(t, b.purpose)} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((b.rate ?? 0) * 100)}>
              <i data-tone={cacheTone(b.rate)} style={{ transform: `scaleX(${b.rate ?? 0})` }} />
            </span>
            <span className="nx-adm-meter__pct nx-mono">{b.rate === null ? '—' : fmtPct(b.rate, 0)}</span>
            <span className="nx-adm-meter__save nx-mono">
              {unit === 'usd'
                ? t('admin.obs.ofUsd', { amount: b.savable > 0 ? fmtUsd(b.savable) : '—', total: fmtUsd(b.cost) })
                : t('admin.obs.ofTokens', { amount: b.uncached > 0 ? fmtTokens(b.uncached) : '—', total: fmtTokens(b.uncached + b.cached) })}
            </span>
          </div>
        ))}
      </div>
    </section>
  )
}

/* ── Tables ────────────────────────────────────────────────────────── */
type SortKey = 'amount' | 'calls' | 'input' | 'output' | 'cache' | 'failed'

function Rollup({ rows, unit, onDrill }: { rows: LlmRollupRow[]; unit: Unit; onDrill: (r: LlmRollupRow) => void }) {
  const t = useT()
  const locale = useLocale()
  const [sort, setSort] = useState<{ key: SortKey; desc: boolean }>({ key: 'amount', desc: true })
  const sorted = useMemo(() => {
    const val = (r: LlmRollupRow): number => {
      const input = r.inputTokens + r.cachedInputTokens
      switch (sort.key) {
        case 'amount': return unit === 'usd' ? r.costUsd : tokensOf(r)
        case 'calls': return r.calls
        case 'input': return input
        case 'output': return r.outputTokens
        case 'cache': return input > 0 ? r.cachedInputTokens / input : 0
        case 'failed': return r.calls > 0 ? (r.calls - r.okCalls) / r.calls : 0
      }
    }
    return [...rows].sort((a, b) => (sort.desc ? val(b) - val(a) : val(a) - val(b)))
  }, [rows, sort, unit])
  const head = (key: SortKey, label: string) => (
    <button
      type="button"
      className="nx-adm-th"
      data-sort={sort.key === key ? (sort.desc ? 'desc' : 'asc') : undefined}
      onClick={() => setSort((s) => (s.key === key ? { key, desc: !s.desc } : { key, desc: true }))}
    >
      {label}
      {sort.key === key && (sort.desc ? <IArrowDown /> : <IArrowUp />)}
    </button>
  )
  return (
    <section className="nx-adm-sec">
      <h2 className="nx-adm-h">{t('admin.obs.rollup')}<small>{t('admin.obs.rollupSub')}</small></h2>
      {rows.length === 0 ? <div className="nx-adm-list"><p className="nx-adm-empty">{t('admin.obs.noSpend')}</p></div> : (
        <Table
          cols="minmax(160px, 1.6fr) minmax(170px, 1.5fr) 0.8fr 0.6fr 0.9fr 0.7fr 0.6fr 0.9fr 16px"
          head={(
            <>
              <span>{t('admin.obs.col.purpose')}</span>
              <span>{t('admin.obs.col.model')}</span>
              {head('amount', t(unit === 'usd' ? 'admin.obs.col.cost' : 'admin.obs.col.tokens'))}
              {head('calls', t('admin.obs.col.calls'))}
              {head('input', t('admin.obs.col.input'))}
              {head('output', t('admin.obs.col.output'))}
              {head('cache', t('admin.obs.col.cache'))}
              {head('failed', t('admin.obs.col.failed'))}
              <span />
            </>
          )}
        >
          {sorted.map((r) => {
            const input = r.inputTokens + r.cachedInputTokens
            const failed = r.calls > 0 ? (r.calls - r.okCalls) / r.calls : 0
            return (
              <button key={`${r.purpose}|${r.model}|${r.source}`} type="button" className="nx-adm-tr nx-adm-tr--btn" onClick={() => onDrill(r)}>
                <span className="nx-adm-cell2"><b>{purposeLabel(t, r.purpose)}</b><small>{purposeBlurb(t, r.purpose)}</small></span>
                <span className="nx-adm-cell2">
                  <b className="nx-mono">{r.model}</b>
                  <small>
                    <span className="nx-mono">{r.source}</span>
                    {unit === 'usd' && isByoa(r.source) && <span className="nx-chip" title={t('admin.obs.meterHint')}>{t('admin.obs.meter')}</span>}
                    {unit === 'usd' && r.costEstimated && <span className="nx-chip" title={t('admin.obs.estHint')}>{t('admin.obs.est')}</span>}
                  </small>
                </span>
                <span className="nx-mono nx-adm-num">{amountOf(unit, r.costUsd, tokensOf(r))}</span>
                <span className="nx-mono nx-adm-num">{fmtInt(r.calls, locale)}</span>
                <span className="nx-adm-cell2 nx-adm-num"><b className="nx-mono">{fmtTokens(input)}</b>{r.cachedInputTokens > 0 && <small>{t('admin.obs.cached', { n: fmtTokens(r.cachedInputTokens) })}</small>}</span>
                <span className="nx-mono nx-adm-num">{fmtTokens(r.outputTokens)}</span>
                <span className="nx-mono nx-adm-num">{input > 0 && r.cachedInputTokens > 0 ? fmtPct(r.cachedInputTokens / input, 0) : '—'}</span>
                <span className="nx-adm-cell2 nx-adm-num">
                  <b className="nx-mono" data-tone={failed > 0.1 ? 'bad' : undefined}>{failed > 0 ? fmtPct(failed) : '—'}</b>
                  {r.rateLimitedCalls > 0 && <small>{t('admin.obs.rl', { n: fmtInt(r.rateLimitedCalls, locale) })}</small>}
                </span>
                <IChevronRight className="nx-adm-chev" />
              </button>
            )
          })}
        </Table>
      )}
    </section>
  )
}

function Agents({ rows, unit, onDrill }: { rows: LlmTopAgentRow[]; unit: Unit; onDrill: (r: LlmTopAgentRow) => void }) {
  const t = useT()
  const locale = useLocale()
  // The server ranks by cost; by tokens the biggest consumer goes first.
  const sorted = useMemo(() => (unit === 'usd' ? rows : [...rows].sort((a, b) => tokensOf(b) - tokensOf(a))), [rows, unit])
  return (
    <section className="nx-adm-sec">
      <h2 className="nx-adm-h">{t('admin.obs.agents')}<small>{t('admin.obs.agentsSub')}</small></h2>
      {rows.length === 0 ? <div className="nx-adm-list"><p className="nx-adm-empty">{t('admin.obs.noAgents')}</p></div> : (
        <Table
          cols="minmax(150px, 2fr) minmax(100px, 1.2fr) 1fr 0.7fr 16px"
          head={<><span>{t('admin.obs.col.agent')}</span><span>{t('admin.obs.col.workspace')}</span><span className="nx-adm-num">{t(unit === 'usd' ? 'admin.obs.col.cost' : 'admin.obs.col.tokens')}</span><span className="nx-adm-num">{t('admin.obs.col.calls')}</span><span /></>}
        >
          {sorted.map((a, i) => {
            const cells = (
              <>
                <span className="nx-adm-who">
                  {a.agentId && <Avatar p={{ id: a.agentId, kind: 'agent', name: a.agentName ?? a.agentId, initial: a.agentInitial ?? '?', avatarBg: a.agentAvatarBg ?? 'var(--muted)', avatarUrl: a.agentAvatarUrl, avatarKind: a.agentAvatarKind, mascot: a.agentMascot, status: 'resting' }} size={24} />}
                  <span className="nx-adm-who__text">
                    <b>{a.agentName ?? (a.agentId ? <span className="nx-mono">{a.agentId.slice(0, 12)}</span> : t('admin.obs.anon'))}</b>
                    {a.agentId && <small className="nx-mono">{a.agentId}</small>}
                  </span>
                </span>
                <span className="nx-adm-muted">{a.companyName ?? (a.companyId ? <span className="nx-mono">{a.companyId}</span> : '—')}</span>
                <span className="nx-adm-cell2 nx-adm-num">
                  <b className="nx-mono">{amountOf(unit, a.costUsd, tokensOf(a))}</b>
                  {unit !== 'usd' && a.cachedInputTokens > 0 && <small>{t('admin.obs.cached', { n: fmtTokens(a.cachedInputTokens) })}</small>}
                </span>
                <span className="nx-mono nx-adm-num">{fmtInt(a.calls, locale)}</span>
              </>
            )
            return a.agentId ? (
              <button key={a.agentId} type="button" className="nx-adm-tr nx-adm-tr--btn" onClick={() => onDrill(a)}>{cells}<IChevronRight className="nx-adm-chev" /></button>
            ) : (
              <div key={`anon-${i}`} className="nx-adm-tr" title={t('admin.obs.anonHint')}>{cells}<span /></div>
            )
          })}
        </Table>
      )}
    </section>
  )
}

function Daemons({ rows, unit }: { rows: LlmObservabilityPayload['daemonVersions']; unit: Unit }) {
  const t = useT()
  const locale = useLocale()
  return (
    <section className="nx-adm-sec">
      <h2 className="nx-adm-h">{t('admin.obs.daemons')}<small>{t('admin.obs.daemonsSub')}</small></h2>
      {rows.length === 0 ? <div className="nx-adm-list"><p className="nx-adm-empty">{t('admin.obs.noDaemons')}</p></div> : (
        <Table
          cols="0.9fr minmax(110px, 1.1fr) 0.7fr 0.9fr 0.7fr 0.8fr 0.7fr 1fr"
          head={(
            <>
              <span>{t('admin.obs.col.version')}</span><span>{t('admin.obs.col.source')}</span>
              <span className="nx-adm-num">{t('admin.obs.col.calls')}</span><span className="nx-adm-num">{t(unit === 'usd' ? 'admin.obs.col.cost' : 'admin.obs.col.tokens')}</span>
              <span className="nx-adm-num">{t('admin.obs.col.cache')}</span><span className="nx-adm-num">{t('admin.obs.col.avg')}</span>
              <span className="nx-adm-num">{t('admin.obs.col.failed')}</span><span className="nx-adm-num">{t('admin.obs.col.lastSeen')}</span>
            </>
          )}
        >
          {rows.map((r) => {
            const input = r.inputTokens + r.cachedInputTokens
            const tokens = input + r.outputTokens
            const hit = input > 0 ? r.cachedInputTokens / input : null
            return (
              <div key={`${r.daemonVersion}|${r.source}`} className="nx-adm-tr">
                <span className="nx-mono">v{r.daemonVersion}</span>
                <span className="nx-adm-muted">
                  <span className="nx-mono">{r.source}</span>
                  {unit === 'usd' && isByoa(r.source) && <span className="nx-chip" title={t('admin.obs.meterHint')}>{t('admin.obs.meter')}</span>}
                </span>
                <span className="nx-mono nx-adm-num">{fmtInt(r.calls, locale)}</span>
                <span className="nx-mono nx-adm-num">{amountOf(unit, r.costUsd, tokens)}</span>
                <span className="nx-mono nx-adm-num" data-tone={cacheTone(hit)}>{hit === null ? '—' : fmtPct(hit)}</span>
                <span className="nx-mono nx-adm-num">{r.calls > 0 ? (unit === 'usd' ? `$${(r.costUsd / r.calls).toFixed(6)}` : fmtTokens(tokens / r.calls)) : '—'}</span>
                <span className="nx-mono nx-adm-num" data-tone={r.failureRate > 0.1 ? 'bad' : undefined}>{r.failureRate > 0 ? fmtPct(r.failureRate) : '—'}</span>
                <span className="nx-adm-num" title={new Date(r.lastSeen).toLocaleString(locale)}>{relative(new Date(r.lastSeen), locale)}</span>
              </div>
            )
          })}
        </Table>
      )}
    </section>
  )
}
