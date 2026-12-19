import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useShallow } from 'zustand/react/shallow'
import { ResizeHandle } from '@/components/ResizeHandle'
import { useLocale, useT, type Locale, type MessageKey } from '@/lib/i18n'
import { useResizableWidth } from '@/lib/useResizableWidth'
import { useSwipeBackProps } from '@/mobile/useSwipeBack'
import { useParticipants } from '@/stores/participants'
import type { Participant } from '@/types'
import { dateFormatter, relative } from '../../format'
import { claimHardwareBack } from '../../hardwareBack'
import { useParallax } from '../../hooks'
import { MeAvatar } from '../../MeAvatar'
import { getRoute, goBack, navigate, useRoute, withRoute } from '../../router'
import { Avatar } from '../../ui/Avatar'
import { IChevronDown, IChevronLeft, IChevronRight, IRepeat } from '../../ui/icons'
import { dialogOpen, IconButton, INERT, menuOpen, PopButton, Segmented, Spinner, SPRING_PUSH, useMedia } from '../../ui/primitives'
import type { Tone } from './model'
import { ECONOMICS_HOURS, OBSERVABILITY_TABS, observabilityQuery, type ObservabilityParams, type ObservabilityTab } from './params'

export type Go = (patch: Partial<ObservabilityParams>, push?: boolean) => void

export const go: Go = (patch, push = false) => navigate(withRoute(getRoute(), { params: observabilityQuery(patch) }), { replace: !push })

const TAB_LABEL: Record<ObservabilityTab, MessageKey> = { traces: 'obs.tabTraces', workspace: 'obs.tabWorkspace', triage: 'obs.tabTriage', wakes: 'obs.tabWakes' }
export const WINDOW_LABEL: Record<(typeof ECONOMICS_HOURS)[number], MessageKey> = { 6: 'obs.window6h', 24: 'obs.window24h', 72: 'obs.window3d', 168: 'obs.window7d' }

export function windowLabel(t: ReturnType<typeof useT>, hours: number): string {
  return t(WINDOW_LABEL[hours as (typeof ECONOMICS_HOURS)[number]] ?? 'obs.window24h')
}

export interface Load<T> {
  data: T | undefined
  error: string | null
  busy: boolean
  reload: (quiet?: boolean) => void
}

interface LoadState<T> { key: string | null; data?: T; error: string | null; busy: boolean }

export function useLoad<T>(key: string | null, fetch: () => Promise<T>): Load<T> {
  const [state, setState] = useState<LoadState<T>>({ key: null, error: null, busy: false })
  const seq = useRef(0)
  const inflight = useRef<string | null>(null)
  const fetchRef = useRef(fetch)
  fetchRef.current = fetch
  const run = useCallback((k: string | null, keep: boolean, quiet: boolean) => {
    if (quiet && k !== null && inflight.current === k) return
    const n = ++seq.current
    inflight.current = k
    if (k === null) {
      setState({ key: null, error: null, busy: false })
      return
    }
    setState((s) => (keep && s.key === k ? { ...s, busy: s.busy || !quiet } : { key: k, error: null, busy: true }))
    const settle = (next: (s: LoadState<T>) => LoadState<T>) => {
      if (seq.current !== n) return
      inflight.current = null
      setState(next)
    }
    fetchRef.current().then(
      (data) => settle(() => ({ key: k, data, error: null, busy: false })),
      (e: unknown) => settle((s) => ({ ...s, key: k, error: e instanceof Error ? e.message : String(e), busy: false })),
    )
  }, [])
  useEffect(() => run(key, false, false), [key, run])
  const reload = useCallback((quiet = false) => run(key, true, quiet), [key, run])
  const fresh = state.key === key
  return { data: fresh ? state.data : undefined, error: fresh ? state.error : null, busy: fresh ? state.busy : key !== null, reload }
}

export function useAgents(): Participant[] {
  const loaded = useParticipants((s) => s.loaded)
  useEffect(() => {
    if (!loaded) void useParticipants.getState().load()
  }, [loaded])
  const agents = useParticipants(useShallow((s) => Object.values(s.byId).filter((p) => p.kind === 'agent' && !p.departedAt)))
  return useMemo(() => [...agents].sort((a, b) => a.name.localeCompare(b.name)), [agents])
}

export function useFormat() {
  const locale = useLocale()
  return useMemo(() => formatters(locale), [locale])
}

function formatters(locale: Locale) {
  const unit = (u: string, digits = 0) => new Intl.NumberFormat(locale, { style: 'unit', unit: u, unitDisplay: 'narrow', maximumFractionDigits: digits })
  const ms = unit('millisecond')
  const sec = unit('second', 1)
  const wholeSec = unit('second')
  const min = unit('minute')
  const count = new Intl.NumberFormat(locale)
  const pct = new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 0 })
  const one = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' })
  return {
    n: (v: number) => count.format(v),
    pct: (v: number) => pct.format(v),
    one: (v: number) => one.format(v),
    dur: (v: number) => {
      if (v < 1000) return ms.format(v)
      if (v < 60_000) return sec.format(v / 1000)
      const s = Math.round(v / 1000)
      return `${min.format(Math.floor(s / 60))} ${wholeSec.format(s % 60)}`
    },
    ago: (iso: string) => {
      const s = Math.round((Date.parse(iso) - Date.now()) / 1000)
      return Math.abs(s) < 60 ? rtf.format(s, 'second') : relative(new Date(iso), locale)
    },
    time: (iso: string) => dateFormatter(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(iso)),
    stamp: (iso: string) => dateFormatter(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 }).format(new Date(iso)),
  }
}

export function Dot({ tone, children }: { tone: Tone | null; children: ReactNode }) {
  return <span className="nx-obs__st" data-tone={tone ?? undefined}><i aria-hidden />{children}</span>
}

export function Waiting({ text }: { text?: string }) {
  return <div className="nx-empty nx-obs__fill" aria-busy="true"><Spinner large />{text}</div>
}

export function Failed({ title, error, onRetry }: { title: string; error: string; onRetry: () => void }) {
  const t = useT()
  return (
    <div className="nx-empty nx-obs__fill" role="alert">
      <b>{title}</b>
      <span className="nx-obs__err-text">{error}</span>
      <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={onRetry}>{t('common.tryAgain')}</button>
    </div>
  )
}

export function Empty({ title, body }: { title?: string; body?: string }) {
  return <div className="nx-empty nx-obs__fill">{title && <b>{title}</b>}{body}</div>
}

export function ErrorLine({ error }: { error: string | null }) {
  return error ? <p className="nx-obs__error" role="alert">{error}</p> : null
}

export function AgentFace({ id, name, size }: { id: string; name: string; size: number }) {
  const p = useParticipants((s) => s.byId[id])
  if (p) return <Avatar p={p} size={size} />
  return <span className="nx-obs__face" style={{ width: size, height: size }} aria-hidden>{name.slice(0, 1).toUpperCase()}</span>
}

export function Fold({ label, children }: { label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <div className="nx-obs__foldwrap">
      <button type="button" className="nx-obs__fold" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? <IChevronDown /> : <IChevronRight />}{label}
      </button>
      {open && children}
    </div>
  )
}

export function Table({ children }: { children: ReactNode }) {
  return <div className="nx-obs__tw"><table className="nx-obs__tbl">{children}</table></div>
}

export function AgentPop({ agents, value, onChange }: { agents: Participant[]; value: string | null; onChange: (id: string | null) => void }) {
  const t = useT()
  return (
    <PopButton
      label={t('obs.agentFilter')}
      value={value ?? 'all'}
      onChange={(k) => onChange(k === 'all' ? null : k)}
      items={[{ key: 'all', label: t('obs.allAgents') }, ...agents.map((a) => ({ key: a.id, label: a.name }))]}
    />
  )
}

export function WindowPop({ hours }: { hours: number }) {
  const t = useT()
  return (
    <PopButton
      label={t('obs.window')}
      value={String(hours)}
      onChange={(k) => go({ hours: Number(k) })}
      items={ECONOMICS_HOURS.map((h) => ({ key: String(h), label: t(WINDOW_LABEL[h]) }))}
    />
  )
}

export function Head({ tab, phone, tools, busy, onRefresh }: { tab: ObservabilityTab; phone: boolean; tools: ReactNode; busy: boolean; onRefresh: () => void }) {
  const t = useT()
  const tabs = (
    <Segmented
      label={t('nav.observe')}
      value={tab}
      onChange={(next) => go({ tab: next }, true)}
      items={OBSERVABILITY_TABS.map((k) => ({ key: k, label: t(TAB_LABEL[k]) }))}
    />
  )
  if (phone) {
    return (
      <header className="nx-obs__phead">
        <div className="nx-obs__prow">
          <MeAvatar phone />
          <IconButton className="nx-obs__refresh" ring label={t('obs.refresh')} onClick={onRefresh} aria-busy={busy || undefined}>
            {busy ? <Spinner /> : <IRepeat />}
          </IconButton>
        </div>
        <div className="nx-obs__ptabs">{tabs}</div>
        <div className="nx-obs__tools">{tools}</div>
      </header>
    )
  }
  return (
    <header className="nx-obs__head">
      <MeAvatar phone={false} />
      {tabs}
      <span className="nx-obs__grow" />
      <div className="nx-obs__tools">{tools}</div>
      <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={onRefresh} aria-busy={busy || undefined}>
        {busy ? <Spinner /> : <IRepeat />}{t('obs.refresh')}
      </button>
    </header>
  )
}

export function PhoneBar({ back, to, children }: { back: string; to: string; children: ReactNode }) {
  return (
    <header className="nx-obs__bar">
      <IconButton label={back} onClick={() => goBack(to)}><IChevronLeft /></IconButton>
      <span className="nx-obs__bartitle">{children}</span>
    </header>
  )
}

export function Split({ label, list, children }: { label: string; list: ReactNode; children: ReactNode }) {
  const { width, onResizeStart } = useResizableWidth('sidebar:observability', 380, { min: 280, max: 600 })
  const panel = useRoute().stack.length > 0
  const docked = useMedia('(min-width: 1280px)')
  const folded = panel && !docked
  return (
    <div className="nx-obs__split" style={{ gridTemplateColumns: folded ? 'minmax(0, 1fr)' : `${width}px minmax(0, 1fr)` }}>
      {!folded && (
        <aside className="nx-obs__list" aria-label={label}>
          <ResizeHandle onMouseDown={onResizeStart} />
          {list}
        </aside>
      )}
      <section className="nx-obs__detail">{children}</section>
    </div>
  )
}

function useBack(open: boolean, to: string): void {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !dialogOpen() && !menuOpen() && getRoute().stack.length === 0) goBack(to)
    }
    window.addEventListener('keydown', onKey)
    const release = claimHardwareBack(() => {
      if (getRoute().stack.length > 0) return false
      goBack(to)
      return true
    })
    return () => {
      window.removeEventListener('keydown', onKey)
      release()
    }
  }, [open, to])
}

export function PhoneStack({ base, detail, back }: { base: ReactNode; detail: ReactNode | null; back: string }) {
  const open = detail !== null
  useBack(open, back)
  const swipe = useSwipeBackProps(() => goBack(back))
  const listX = useParallax(swipe.x)
  return (
    <>
      <motion.div className="nx-phone__base" style={{ x: open ? listX : 0 }} {...(open ? INERT : {})}>{base}</motion.div>
      <AnimatePresence>
        {open && (
          <motion.div
            key="detail"
            className="nx-phone__pushed"
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={SPRING_PUSH}
            {...swipe.props}
          >
            {detail}
          </motion.div>
        )}
      </AnimatePresence>
    </>
  )
}
