/**
 * The calls behind a row of Observability: one purpose, model and source; one
 * run's trail; or one agent. Up to 100 raw calls, sorted on the server, with
 * the fields the daemon and engine record. It follows the page's refresh.
 */
import { useEffect, useRef, useState } from 'react'
import { adminApi, type LlmCallPurpose, type LlmCallRow, type LlmCallSource } from '@/admin/api'
import { useLocale, useT, type MessageKey } from '@/lib/i18n'
import { dateTime } from '../format'
import { claimHardwareBack } from '../hardwareBack'
import { ErrorLine, errorText, Pending, Seg } from '../sections/me/parts'
import { IX } from '../ui/icons'
import { dialogOpen, IconButton, menuOpen } from '../ui/primitives'
import { amountOf, fmtInt, fmtPct, fmtTokens, isByoa, purposeLabel, tokensOf, type Unit } from './parts'

export type Drill =
  | { kind: 'bucket'; purpose: LlmCallPurpose; model: string; source: LlmCallSource }
  | { kind: 'run'; runId: string }
  | { kind: 'agent'; agentId: string; name: string | null }

type Sort = 'cost' | 'latency' | 'hop' | 'created'
const SORT_KEY: Record<Sort, MessageKey> = { cost: 'admin.obs.sort.cost', latency: 'admin.obs.sort.latency', hop: 'admin.obs.sort.hop', created: 'admin.obs.sort.created' }
const STATUS_KEY: Record<string, MessageKey> = { rate_limited: 'admin.obs.status.rate_limited', timeout: 'admin.obs.status.timeout', failed: 'admin.obs.status.failed' }
const LIMIT = 100

export function DrillPanel({ drill, days, company, unit, tick, onDrill, onClose }: {
  drill: Drill
  days: number
  company: string
  unit: Unit
  /** The page's refresh count: a refresh reloads these calls too. */
  tick: number
  onDrill: (d: Drill) => void
  onClose: () => void
}) {
  const t = useT()
  const [sort, setSort] = useState<Sort>('cost')
  const [rows, setRows] = useState<LlmCallRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const close = useRef(onClose)
  close.current = onClose
  const panel = useRef<HTMLElement>(null)
  // Another target's calls are not this one's: the list waits for its own.
  useEffect(() => { setRows(null) }, [drill])

  useEffect(() => {
    let live = true
    setError(null)
    adminApi.observabilityLlmCalls({
      sinceDays: days,
      limit: LIMIT,
      sortBy: sort,
      ...(company ? { companyId: company } : {}),
      ...(drill.kind === 'bucket' ? { purpose: drill.purpose, model: drill.model, source: drill.source } : drill.kind === 'run' ? { runId: drill.runId } : { agentId: drill.agentId }),
    }).then((r) => { if (live) setRows(r) }, (e) => { if (live) setError(errorText(e)) })
    return () => { live = false }
  }, [drill, days, sort, company, tick, attempt])

  // Escape and Android's Back close the panel unless a menu or dialog over it takes them.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
    panel.current?.querySelector('button')?.focus({ preventScroll: true })
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || dialogOpen() || menuOpen()) return
      e.preventDefault()
      close.current()
    }
    window.addEventListener('keydown', onKey)
    const release = claimHardwareBack(() => { close.current(); return true })
    return () => {
      window.removeEventListener('keydown', onKey)
      release()
      if (opener?.isConnected) opener.focus({ preventScroll: true })
    }
  }, [])

  const title = drill.kind === 'bucket' ? purposeLabel(t, drill.purpose) : drill.kind === 'run' ? t('admin.obs.drillRun') : drill.name ?? t('admin.obs.drillAgent')
  const sub = drill.kind === 'bucket' ? `${drill.model} · ${drill.source}` : drill.kind === 'run' ? drill.runId : drill.agentId
  return (
    <aside ref={panel} className="nx-adm-drill" role="dialog" aria-label={title}>
      <header className="nx-adm-drill__head">
        <span className="nx-adm-cell2">
          <b>{title}</b>
          <small><span className="nx-mono">{sub}</span> · {t('admin.obs.drillLimit', { n: LIMIT })}</small>
        </span>
        <IconButton label={t('common.close')} onClick={onClose}><IX /></IconButton>
      </header>
      <div className="nx-adm-drill__sort">
        <Seg
          label={t('admin.obs.sort')}
          value={sort}
          onChange={setSort}
          items={(Object.keys(SORT_KEY) as Sort[]).map((k) => ({ key: k, label: t(SORT_KEY[k]) }))}
        />
      </div>
      <div className="nx-adm-drill__body nx-scroll">
        {error && <ErrorLine message={error} onRetry={() => setAttempt((n) => n + 1)} />}
        {rows === null ? !error && <Pending>{t('admin.obs.loading')}</Pending>
          : rows.length === 0 ? <p className="nx-adm-muted">{t('admin.obs.noSpend')}</p>
            : <div className="nx-adm-list">{rows.map((c) => <Call key={c.id} c={c} unit={unit} onDrill={onDrill} />)}</div>}
      </div>
    </aside>
  )
}

/** The extras the engine and daemon write that get their own chip; the rest
 *  stay in the fold. */
const CHIPPED = new Set(['hopIndex', 'hop', 'toolUses', 'textChars', 'itemsDropped', 'inputTokensBefore'])
const num = (v: unknown): number | null => (typeof v === 'number' ? v : null)

function Call({ c, unit, onDrill }: { c: LlmCallRow; unit: Unit; onDrill: (d: Drill) => void }) {
  const t = useT()
  const locale = useLocale()
  const ex = c.extras ?? {}
  const hop = num(ex.hopIndex) ?? num(ex.hop)
  const tools = num(ex.toolUses)
  const text = num(ex.textChars)
  const dropped = num(ex.itemsDropped)
  const before = num(ex.inputTokensBefore)
  // Compaction's ratio is its diagnostic: tokens in against the summary out.
  const ratio = c.purpose === 'compaction' && before && c.outputTokens > 0 ? Math.round(before / c.outputTokens) : null
  const rest = Object.entries(ex).filter(([k]) => !CHIPPED.has(k))
  const input = c.inputTokens + c.cachedInputTokens
  const status = c.status === 'ok' ? null : Object.hasOwn(STATUS_KEY, c.status) ? t(STATUS_KEY[c.status]) : c.status
  return (
    <article className="nx-adm-call">
      <div className="nx-adm-call__row">
        <b className="nx-mono">{dateTime(c.createdAt, locale)}</b>
        <span>{purposeLabel(t, c.purpose)}</span>
        {status && <span className="nx-adm-call__bad">{status}</span>}
        <span className="nx-adm-grow" />
        <b className="nx-mono">{amountOf(unit, c.costUsd, tokensOf(c))}</b>
      </div>
      <div className="nx-adm-call__row nx-adm-muted">
        <span className="nx-mono">{c.model}</span>
        <span className="nx-mono">{c.source}</span>
        {unit === 'usd' && c.costEstimated && <span className="nx-chip" title={t('admin.obs.estHint')}>{t('admin.obs.est')}</span>}
        {unit === 'usd' && isByoa(c.source) && <span className="nx-chip" title={t('admin.obs.meterHint')}>{t('admin.obs.meter')}</span>}
        {c.daemonVersion && <span className="nx-mono">v{c.daemonVersion}</span>}
      </div>
      {(hop !== null || tools !== null || text !== null || ratio !== null || dropped !== null || (c.latencyMs ?? 0) > 0) && (
        <div className="nx-adm-call__row">
          {hop !== null && <span className="nx-chip">{t('admin.obs.chip.hop')} <span className="nx-mono">#{hop}</span></span>}
          {tools !== null && <span className="nx-chip">{t('admin.obs.chip.tools')} <span className="nx-mono">{fmtInt(tools, locale)}</span></span>}
          {text !== null && <span className="nx-chip">{t('admin.obs.chip.text')} <span className="nx-mono">{fmtInt(text, locale)}</span></span>}
          {ratio !== null && <span className="nx-chip">{t('admin.obs.chip.compress')} <span className="nx-mono">{ratio}×</span></span>}
          {dropped !== null && <span className="nx-chip">{t('admin.obs.chip.dropped')} <span className="nx-mono">{fmtInt(dropped, locale)}</span></span>}
          {(c.latencyMs ?? 0) > 0 && <span className="nx-chip">{t('admin.obs.chip.latency')} <span className="nx-mono">{((c.latencyMs ?? 0) / 1000).toFixed(1)}s</span></span>}
        </div>
      )}
      <div className="nx-adm-call__row nx-adm-muted nx-mono">
        {t('admin.obs.n.input')} {fmtInt(c.inputTokens, locale)} · {t('admin.obs.n.cached')} {fmtInt(c.cachedInputTokens, locale)}{input > 0 && ` (${fmtPct(c.cachedInputTokens / input, 0)})`}
        {' · '}{t('admin.obs.n.output')} {fmtInt(c.outputTokens, locale)}
        {c.reasoningTokens > 0 && ` · ${t('admin.obs.n.reasoning')} ${fmtTokens(c.reasoningTokens)}`}
      </div>
      {c.error && <p className="nx-adm-call__bad nx-mono">{c.error}</p>}
      {rest.length > 0 && (
        <details className="nx-adm-call__more">
          <summary>{t('admin.obs.extras', { n: rest.length })}</summary>
          <dl className="nx-adm-kv">
            {rest.map(([k, v]) => <div key={k} className="nx-adm-kv__row"><dt className="nx-mono">{k}</dt><dd className="nx-mono">{typeof v === 'object' ? JSON.stringify(v) : String(v)}</dd></div>)}
          </dl>
        </details>
      )}
      {(c.runId || c.agentId) && (
        <div className="nx-adm-call__row">
          {c.runId && <button type="button" className="nx-me-btn nx-me-btn--text" onClick={() => onDrill({ kind: 'run', runId: c.runId as string })}>{t('admin.obs.drillRun')} <span className="nx-mono">{c.runId.slice(0, 8)}</span></button>}
          {c.agentId && <button type="button" className="nx-me-btn nx-me-btn--text" onClick={() => onDrill({ kind: 'agent', agentId: c.agentId as string, name: c.agentName })}>{c.agentName ?? <span className="nx-mono">{c.agentId.slice(0, 8)}</span>}</button>}
        </div>
      )}
    </article>
  )
}
