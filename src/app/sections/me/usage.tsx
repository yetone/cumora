/**
 * Usage: what agents spent on this account in the gateway's rolling windows.
 * Deployments without a quota gateway, or accounts not provisioned on it yet,
 * say so instead of showing an error.
 */
import { useEffect } from 'react'
import { create } from 'zustand'
import { api, type ApiQuotaResponse, type ApiQuotaWindow } from '@/api/client'
import { useLocale, useT, type Locale, type MessageKey } from '@/lib/i18n'
import { Spinner } from '../../ui/primitives'
import { Badge, ErrorLine, errorText, List, Row, SkeletonRows } from './parts'

type Period = 'daily' | 'weekly' | 'monthly'
type T = ReturnType<typeof useT>

const PERIODS: Array<{ key: Period; label: MessageKey; roll: MessageKey; ms: number }> = [
  { key: 'daily', label: 'me.usage.daily', roll: 'me.usage.rollDaily', ms: 86_400_000 },
  { key: 'weekly', label: 'me.usage.weekly', roll: 'me.usage.rollWeekly', ms: 7 * 86_400_000 },
  // The gateway's month is a rolling 30 days, not the calendar month.
  { key: 'monthly', label: 'me.usage.monthly', roll: 'me.usage.rollMonthly', ms: 30 * 86_400_000 },
]

/** The page and the sidebar's percentage read the same answer. */
const useQuota = create<{ data: ApiQuotaResponse | null; error: string | null; busy: boolean; load: () => Promise<void> }>((set) => ({
  data: null,
  error: null,
  busy: false,
  async load() {
    set({ busy: true, error: null })
    try {
      set({ data: await api.getQuota(), busy: false })
    } catch (e) {
      set({ error: errorText(e), busy: false })
    }
  },
}))

function percent(w: ApiQuotaWindow): number | null {
  return w.limitUsd != null && w.limitUsd > 0 ? Math.min(100, (w.usedUsd / w.limitUsd) * 100) : null
}

/** The fullest window, for the Usage row of the group list and the status bar. */
export function useUsageValue(): number | null {
  const snapshot = useQuota((s) => s.data?.snapshot ?? null)
  useEffect(() => { if (!useQuota.getState().data && !useQuota.getState().busy) void useQuota.getState().load() }, [])
  if (!snapshot) return null
  const all = PERIODS.map((p) => percent(snapshot[p.key])).filter((n): n is number => n !== null)
  return all.length ? Math.round(Math.max(...all)) : null
}

const RELOAD_GAP = 60_000

/** Agents spend all day, so a value that stays on screen is read again when
 *  the app comes back to the foreground, at most once a minute. */
export function useUsageReload(): void {
  useEffect(() => {
    let last = Date.now()
    const reload = () => {
      const quota = useQuota.getState()
      if (document.visibilityState !== 'visible' || quota.busy || Date.now() - last < RELOAD_GAP) return
      last = Date.now()
      void quota.load()
    }
    document.addEventListener('visibilitychange', reload)
    window.addEventListener('focus', reload)
    return () => {
      document.removeEventListener('visibilitychange', reload)
      window.removeEventListener('focus', reload)
    }
  }, [])
}

function usd(n: number, locale: Locale): string {
  const fmt = (v: number) => new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: v >= 1000 ? 0 : 2,
    maximumFractionDigits: v >= 1000 ? 0 : 2,
  }).format(v)
  return n > 0 && n < 0.01 ? `< ${fmt(0.01)}` : fmt(n)
}

/** Windows roll from their start, so the reset is start + length. */
function resetsIn(t: T, start: string | null, length: number): string | null {
  const at = start ? new Date(start).getTime() : Number.NaN
  if (Number.isNaN(at)) return null
  const left = at + length - Date.now()
  if (left <= 0) return t('me.usage.resetsSoon')
  const hours = Math.floor(left / 3_600_000)
  if (hours < 1) return t('me.usage.resetsMinutes', { n: Math.max(1, Math.floor(left / 60_000)) })
  if (hours < 48) return t('me.usage.resetsHours', { n: hours })
  return t('me.usage.resetsDays', { n: Math.floor(hours / 24) })
}

function QuotaRow({ period, quota }: { period: (typeof PERIODS)[number]; quota: ApiQuotaWindow }) {
  const t = useT()
  const locale = useLocale()
  const limit = quota.limitUsd
  const pct = percent(quota)
  // Calm until 75%, a warning past it, red from 95%.
  const tone = pct === null || pct < 75 ? undefined : pct < 95 ? 'wait' : 'bad'
  const sub = [t(period.roll), resetsIn(t, quota.windowStart, period.ms)].filter(Boolean).join(' · ')
  return (
    <Row
      find={false}
      label={<>{t(period.label)}{pct !== null && tone && <Badge tone={tone}>{t('me.usage.used', { n: Math.round(pct) })}</Badge>}</>}
      hint={(
        <>
          {sub}
          {pct !== null && (
            <span
              className="nx-me-meter"
              data-tone={tone}
              role="progressbar"
              aria-label={t(period.label)}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round(pct)}
            >
              <i style={{ transform: `scaleX(${pct / 100})` }} />
            </span>
          )}
        </>
      )}
    >
      <span className="nx-me-value nx-me-quota nx-mono">
        {limit != null ? t('me.usage.of', { used: usd(quota.usedUsd, locale), limit: usd(limit, locale) }) : usd(quota.usedUsd, locale)}
      </span>
      {pct === null && <Badge>{t('me.usage.unlimited')}</Badge>}
    </Row>
  )
}

export function UsagePage() {
  const t = useT()
  const data = useQuota((s) => s.data)
  const error = useQuota((s) => s.error)
  const busy = useQuota((s) => s.busy)
  const load = useQuota((s) => s.load)
  useEffect(() => { void load() }, [load])

  // First load: a skeleton, or the failure in its place. Later refreshes keep
  // the numbers and spin at the button.
  if (!data) {
    if (busy || !error) return <SkeletonRows n={3} />
    return <ErrorLine message={t('me.usage.failed', { error })} onRetry={() => void load()} />
  }

  const { configured, snapshot } = data
  // With numbers on screen, a gateway hiccup is reported next to the button;
  // without them, the row above already says the gateway is unreachable.
  const failure = error ?? (snapshot ? data.error : null)
  const refresh = (
    <div className="nx-me-acts nx-me-acts--start">
      <button type="button" className="nx-me-btn" disabled={busy} onClick={() => void load()}>
        {busy && <Spinner />}
        {t('me.usage.refresh')}
      </button>
      {failure && <span className="nx-me-error" role="alert">{t('me.usage.refreshFailed', { error: failure })}</span>}
    </div>
  )

  if (!configured) {
    return (
      <List>
        <Row find={false} label={t('me.usage.noGateway')} hint={t('me.usage.noGatewayHint')} />
      </List>
    )
  }
  if (!snapshot) {
    return (
      <>
        <List>
          <Row
            find={false}
            label={t(data.error ? 'me.usage.unreachable' : 'me.usage.noSubscription')}
            hint={t(data.error ? 'me.usage.unreachableHint' : 'me.usage.noSubscriptionHint')}
          />
        </List>
        {refresh}
      </>
    )
  }
  return (
    <>
      <p className="nx-me-intro">
        {t('me.usage.intro')}
        {snapshot.groupName && <> {t('me.usage.plan', { plan: snapshot.groupName })}</>}
      </p>
      <List>
        {PERIODS.map((p) => <QuotaRow key={p.key} period={p} quota={snapshot[p.key]} />)}
      </List>
      {refresh}
    </>
  )
}
