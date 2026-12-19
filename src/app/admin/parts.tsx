/**
 * What the admin console's pages share: number formats, a person's face, the
 * search field, the pager, and the dialog that asks before an action.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { LlmCallPurpose } from '@/admin/api'
import { useT, type Locale, type MessageKey } from '@/lib/i18n'
import type { Participant } from '@/types'
import { dateFormatter } from '../format'
import { errorText } from '../sections/me/parts'
import { IChevronLeft, IChevronRight, ISearch } from '../ui/icons'
import { Dialog, IconButton, Spinner } from '../ui/primitives'

export const PAGE_SIZE = 50

export type Unit = 'tokens' | 'usd'

const PURPOSE: Record<LlmCallPurpose, [MessageKey, MessageKey]> = {
  'agent-turn': ['admin.obs.p.agent-turn', 'admin.obs.p.agent-turn.blurb'],
  'convene-speech': ['admin.obs.p.convene-speech', 'admin.obs.p.convene-speech.blurb'],
  'inbox-triage': ['admin.obs.p.inbox-triage', 'admin.obs.p.inbox-triage.blurb'],
  'synthetic-wake-gate': ['admin.obs.p.synthetic-wake-gate', 'admin.obs.p.synthetic-wake-gate.blurb'],
  agenda: ['admin.obs.p.agenda', 'admin.obs.p.agenda.blurb'],
  compaction: ['admin.obs.p.compaction', 'admin.obs.p.compaction.blurb'],
  'completion-verify': ['admin.obs.p.completion-verify', 'admin.obs.p.completion-verify.blurb'],
  'steer-summary': ['admin.obs.p.steer-summary', 'admin.obs.p.steer-summary.blurb'],
  'convene-decision': ['admin.obs.p.convene-decision', 'admin.obs.p.convene-decision.blurb'],
  palette: ['admin.obs.p.palette', 'admin.obs.p.palette.blurb'],
  gender: ['admin.obs.p.gender', 'admin.obs.p.gender.blurb'],
  'avatar-image': ['admin.obs.p.avatar-image', 'admin.obs.p.avatar-image.blurb'],
  'agent-image': ['admin.obs.p.agent-image', 'admin.obs.p.agent-image.blurb'],
}
type T = ReturnType<typeof useT>
/** A purpose this build does not know shows the server's value. */
export const purposeLabel = (t: T, p: string): string => (Object.hasOwn(PURPOSE, p) ? t(PURPOSE[p as LlmCallPurpose][0]) : p)
export const purposeBlurb = (t: T, p: string): string => (Object.hasOwn(PURPOSE, p) ? t(PURPOSE[p as LlmCallPurpose][1]) : '')

export const isByoa = (source: string): boolean => source.startsWith('byoa-')
export const tokensOf = (r: { inputTokens: number; cachedInputTokens: number; outputTokens: number; reasoningTokens?: number }): number =>
  r.inputTokens + r.cachedInputTokens + r.outputTokens + (r.reasoningTokens ?? 0)
export const amountOf = (unit: Unit, usd: number, tokens: number): string => (unit === 'usd' ? fmtUsd(usd) : fmtTokens(tokens))

/** A person the admin API names, drawn by the app's Avatar. */
export function face(id: string, name: string, avatarUrl: string | null): Participant {
  return {
    id,
    kind: 'human',
    name,
    initial: (name.trim().charAt(0) || '?').toUpperCase(),
    avatarBg: 'var(--primary)',
    avatarUrl,
    status: 'resting',
  }
}

export const fmtTokens = (n: number): string => {
  if (!Number.isFinite(n)) return '0'
  const a = Math.abs(n)
  if (a >= 1e9) return `${(n / 1e9).toFixed(2)}B`
  if (a >= 1e6) return `${(n / 1e6).toFixed(1)}M`
  if (a >= 1e3) return `${(n / 1e3).toFixed(1)}K`
  return String(Math.round(n))
}

export const fmtUsd = (n: number): string => {
  if (!Number.isFinite(n)) return '$0'
  const a = Math.abs(n)
  if (a >= 1e6) return `$${(n / 1e6).toFixed(2)}M`
  if (a >= 1e4) return `$${(n / 1e3).toFixed(1)}K`
  return `$${n.toFixed(a > 0 && a < 1 ? 4 : 2)}`
}

export const fmtInt = (n: number, locale: Locale): string => new Intl.NumberFormat(locale).format(n)

export const fmtPct = (r: number, places = 1): string => `${(r * 100).toFixed(places)}%`

/** "Nov 2", with the year when it is not this one. */
export function shortDate(iso: string, locale: Locale): string {
  const d = new Date(iso)
  return dateFormatter(locale, d.getFullYear() === new Date().getFullYear() ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' }).format(d)
}

export function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => {
    const id = window.setTimeout(() => setV(value), ms)
    return () => window.clearTimeout(id)
  }, [value, ms])
  return v
}

export function SearchField({ value, onChange, label }: { value: string; onChange: (q: string) => void; label: string }) {
  return (
    <label className="nx-adm-search">
      <ISearch />
      <input
        type="search"
        className="nx-input"
        value={value}
        placeholder={label}
        aria-label={label}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  )
}

/** "1–50 of 128", back and forward, and the page numbers: the first two, the
 *  pages around this one and the last two, with gaps. */
export function Pager({ total, offset, loading, onPage }: { total: number; offset: number; loading: boolean; onPage: (offset: number) => void }) {
  const t = useT()
  const pages = Math.ceil(total / PAGE_SIZE)
  if (pages <= 1) return null
  const current = Math.floor(offset / PAGE_SIZE)
  const shown = [...new Set([0, 1, current - 1, current, current + 1, pages - 2, pages - 1])].filter((p) => p >= 0 && p < pages).sort((a, b) => a - b)
  const go = (p: number) => { if (!loading && p !== current) onPage(p * PAGE_SIZE) }
  return (
    <nav className="nx-adm-pager" aria-label={t('admin.pages')} aria-busy={loading || undefined}>
      <span className="nx-mono">{t('admin.range', { from: offset + 1, to: Math.min(offset + PAGE_SIZE, total), total })}</span>
      <IconButton small label={t('admin.prev')} disabled={loading || current === 0} onClick={() => go(current - 1)}><IChevronLeft /></IconButton>
      {shown.map((p, i) => (
        <span key={p} className="nx-adm-pager__group">
          {i > 0 && p - shown[i - 1] > 1 && <span className="nx-adm-pager__gap" aria-hidden>…</span>}
          <button type="button" className="nx-adm-pager__n nx-mono" disabled={loading} aria-current={p === current ? 'page' : undefined} onClick={() => go(p)}>{p + 1}</button>
        </span>
      ))}
      <IconButton small label={t('admin.next')} disabled={loading || current >= pages - 1} onClick={() => go(current + 1)}><IChevronRight /></IconButton>
    </nav>
  )
}

/** Asks before an action, with an optional note the action takes. A failure
 *  stays in the dialog with the server's reason and keeps the note. */
export function AskDialog({ open, title, body, action, danger, note, onClose, onConfirm }: {
  open: boolean
  title: string
  body?: string
  action: string
  danger?: boolean
  note?: { label: string; placeholder: string }
  onClose: () => void
  onConfirm: (note: string) => Promise<void>
}) {
  const t = useT()
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    if (!open) return
    setText('')
    setError(null)
  }, [open])
  const close = () => { if (!busy) onClose() }
  const go = async () => {
    setBusy(true)
    setError(null)
    try {
      await onConfirm(text.trim())
      if (alive.current) onClose()
    } catch (e) {
      if (alive.current) setError(errorText(e))
    } finally {
      if (alive.current) setBusy(false)
    }
  }
  return (
    <Dialog open={open} onClose={close} title={title}>
      <form className="nx-form" onSubmit={(e) => { e.preventDefault(); void go() }}>
        {body && <p className="nx-confirm__text">{body}</p>}
        {note && (
          <label className="nx-field">
            <span className="nx-field__label">{note.label}</span>
            <textarea className="nx-input nx-adm-note" rows={3} value={text} disabled={busy} placeholder={note.placeholder} onChange={(e) => setText(e.target.value)} />
          </label>
        )}
        {error && <p className="nx-form__error" role="alert">{error}</p>}
        <div className="nx-form__actions">
          <button type="button" className="nx-btn nx-btn--outline" disabled={busy} onClick={close}>{t('common.cancel')}</button>
          <button type="submit" className={danger ? 'nx-btn nx-confirm__go' : 'nx-btn nx-btn--primary'} disabled={busy} aria-busy={busy || undefined}>
            {busy && <Spinner />}{action}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

/** A dense table in Settings' grouped-row frame: a header row over its rows,
 *  on the grid `cols`. It scrolls sideways when the window is narrower. */
export function Table({ cols, head, children }: { cols: string; head: ReactNode; children: ReactNode }) {
  return (
    <div className="nx-adm-table nx-scroll">
      <div className="nx-adm-table__grid" style={{ ['--cols' as string]: cols }}>
        <div className="nx-adm-tr nx-adm-tr--head">{head}</div>
        {children}
      </div>
    </div>
  )
}
