/**
 * Users: search and filter by tier, 50 a page. A row opens in place with the
 * account's details, its workspaces, the tier, admin access and suspension.
 */
import { memo, useCallback, useEffect, useRef, useState } from 'react'
import { adminApi, type AdminStats, type AdminUser, type AdminUserDetail, type Tier } from '@/admin/api'
import { useLocale, useT, type MessageKey } from '@/lib/i18n'
import { useAuth } from '@/stores/auth'
import { marked } from '../auth/Card'
import { dateTime, relative } from '../format'
import { Badge, count, ErrorLine, errorText, PopUp, roleKey, Seg } from '../sections/me/parts'
import { Avatar } from '../ui/Avatar'
import { IBan, IChevronDown, IChevronRight } from '../ui/icons'
import { Spinner } from '../ui/primitives'
import { AskDialog, face, fmtInt, PAGE_SIZE, Pager, SearchField, shortDate, useDebounced } from './parts'

const TIERS: Tier[] = ['free', 'pro', 'max']
const TIER_KEY: Record<Tier, MessageKey> = { free: 'admin.tier.free', pro: 'admin.tier.pro', max: 'admin.tier.max' }

interface Page { items: AdminUser[]; total: number; offset: number }

export function UsersPage({ stats }: { stats: AdminStats | null }) {
  const t = useT()
  const locale = useLocale()
  const meId = useAuth((s) => s.user?.id ?? null)
  const [q, setQ] = useState('')
  const query = useDebounced(q.trim(), 250)
  const [tier, setTier] = useState<Tier | 'all'>('all')
  const [page, setPage] = useState<Page | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  // Only the newest list may land: a slow answer for an older search must not replace a newer one.
  const generation = useRef(0)
  const load = useCallback(async (offset: number) => {
    const g = ++generation.current
    setLoading(true)
    setError(null)
    try {
      const r = await adminApi.listUsers({ q: query, tier: tier === 'all' ? '' : tier, limit: PAGE_SIZE, offset })
      if (g === generation.current) setPage({ items: r.items, total: r.total, offset: r.offset })
    } catch (e) {
      if (g === generation.current) setError(errorText(e))
    } finally {
      if (g === generation.current) setLoading(false)
    }
  }, [query, tier])
  useEffect(() => { void load(0) }, [load])
  useEffect(() => () => { generation.current += 1 }, [])
  const put = useCallback((u: AdminUser) => setPage((p) => p && { ...p, items: p.items.map((x) => (x.id === u.id ? u : x)) }), [])
  const toggle = useCallback((id: string) => setOpen((cur) => (cur === id ? null : id)), [])
  const filtered = query !== '' || tier !== 'all'

  return (
    <>
      <header className="nx-adm-head">
        <SearchField value={q} onChange={setQ} label={t('admin.users.search')} />
        <Seg
          label={t('admin.tier.label')}
          value={tier}
          onChange={setTier}
          items={[{ key: 'all', label: t('admin.tier.all') }, ...TIERS.map((k) => ({ key: k, label: t(TIER_KEY[k]) }))]}
        />
        {loading && page && <Spinner />}
      </header>
      <div className="nx-adm-scroll nx-scroll">
        <div className="nx-adm-col">
          {stats && (
            <p className="nx-adm-sum">
              {marked(t('admin.users.summary', {
                total: fmtInt(stats.users.total, locale), admins: fmtInt(stats.users.admins, locale),
                free: fmtInt(stats.users.tiers.free, locale), pro: fmtInt(stats.users.tiers.pro, locale), max: fmtInt(stats.users.tiers.max, locale),
              }))}
            </p>
          )}
          {error && <ErrorLine message={error} onRetry={() => void load(page?.offset ?? 0)} />}
          {page === null ? (
            !error && <div className="nx-adm-list" aria-busy="true">{Array.from({ length: 6 }, (_, i) => <div key={i} className="nx-adm-tr"><span className="nx-skel nx-adm-skel" /></div>)}</div>
          ) : page.items.length === 0 ? (
            <div className="nx-adm-list">
              <div className="nx-adm-empty">
                <b>{t(filtered ? 'admin.users.none' : 'admin.users.empty')}</b>
                {filtered && <span>{t('admin.users.noneHint')}</span>}
                {filtered && <button type="button" className="nx-me-btn" onClick={() => { setQ(''); setTier('all') }}>{t('admin.users.clear')}</button>}
              </div>
            </div>
          ) : (
            <div className="nx-adm-list nx-adm-users" aria-busy={loading || undefined}>
              <div className="nx-adm-tr nx-adm-tr--head" aria-hidden>
                <span>{t('admin.users.col.user')}</span>
                <span>{t('admin.tier.label')}</span>
                <span>{t('admin.users.col.admin')}</span>
                <span>{t('admin.users.col.workspaces')}</span>
                <span>{t('admin.users.col.joined')}</span>
                <span>{t('admin.users.col.lastSeen')}</span>
                <span />
              </div>
              {page.items.map((u) => (
                <UserRow key={u.id} u={u} me={u.id === meId} open={open === u.id} onToggle={toggle} onChange={put} />
              ))}
            </div>
          )}
          {page && <Pager total={page.total} offset={page.offset} loading={loading} onPage={(o) => void load(o)} />}
        </div>
      </div>
    </>
  )
}

const UserRow = memo(function UserRow({ u, me, open, onToggle, onChange }: {
  u: AdminUser
  me: boolean
  open: boolean
  onToggle: (id: string) => void
  onChange: (u: AdminUser) => void
}) {
  const t = useT()
  const locale = useLocale()
  const last = u.lastLoginAt ? relative(new Date(u.lastLoginAt), locale) : t('admin.users.never')
  return (
    <div className="nx-adm-urow" data-open={open || undefined}>
      <button type="button" className="nx-adm-tr nx-adm-tr--btn" aria-expanded={open} onClick={() => onToggle(u.id)}>
        <span className="nx-adm-who">
          <Avatar p={face(u.id, u.name, u.avatarUrl)} size={32} />
          <span className="nx-adm-who__text">
            <b>
              {u.name}
              {me && <Badge tone="ok">{t('admin.users.you')}</Badge>}
              {u.suspended && <Badge tone="bad">{t('admin.users.suspended')}</Badge>}
            </b>
            <small className="nx-mono">{u.email}</small>
            <small className="nx-adm-urow__sub">{[t(TIER_KEY[u.tier]), count(t, u.companyCount, 'admin.users.wsOne', 'admin.users.ws'), last].join(' · ')}</small>
          </span>
        </span>
        <span data-col>{t(TIER_KEY[u.tier])}</span>
        <span data-col>{u.isAdmin ? t('admin.role') : '—'}</span>
        <span data-col className="nx-mono">{fmtInt(u.companyCount, locale)}</span>
        <span data-col>{shortDate(u.createdAt, locale)}</span>
        <span data-col>{last}</span>
        {open ? <IChevronDown className="nx-adm-chev" /> : <IChevronRight className="nx-adm-chev" />}
      </button>
      {open && <UserDetail u={u} me={me} onChange={onChange} />}
    </div>
  )
})

function UserDetail({ u, me, onChange }: { u: AdminUser; me: boolean; onChange: (u: AdminUser) => void }) {
  const t = useT()
  const locale = useLocale()
  const [detail, setDetail] = useState<AdminUserDetail | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [busy, setBusy] = useState<'tier' | 'admin' | 'unsuspend' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  useEffect(() => {
    let live = true
    setLoadError(null)
    adminApi.getUser(u.id).then((d) => { if (live) setDetail(d) }, (e) => { if (live) setLoadError(errorText(e)) })
    return () => { live = false }
  }, [u.id, attempt])

  const apply = (next: AdminUser) => {
    onChange(next)
    if (alive.current) setDetail((d) => d && { ...d, ...next })
  }
  const run = async (what: 'tier' | 'admin' | 'unsuspend', call: () => Promise<AdminUser>) => {
    setBusy(what)
    setError(null)
    try {
      apply(await call())
    } catch (e) {
      if (alive.current) setError(errorText(e))
    } finally {
      if (alive.current) setBusy(null)
    }
  }
  return (
    <div className="nx-adm-detail">
      {u.suspended && (
        <div className="nx-adm-susp">
          <IBan />
          <span>
            <b>{u.suspendedAt ? t('admin.users.suspendedAt', { when: dateTime(u.suspendedAt, locale) }) : t('admin.users.suspended')}</b>
            {u.suspendedBy && <> · {t('admin.users.by')} <span className="nx-mono">{u.suspendedBy}</span></>}
            {u.suspensionReason && <span className="nx-adm-susp__reason">{t('admin.users.reason')} {u.suspensionReason}</span>}
          </span>
          <button type="button" className="nx-me-btn" disabled={busy !== null} onClick={() => void run('unsuspend', () => adminApi.unsuspendUser(u.id))}>
            {busy === 'unsuspend' && <Spinner />}{t('admin.users.unsuspend')}
          </button>
        </div>
      )}
      <dl className="nx-adm-kv">
        <dt>{t('admin.users.id')}</dt><dd className="nx-mono">{u.id}</dd>
        <dt>{t('admin.users.sub2api')}</dt><dd className="nx-mono">{u.sub2apiUserId ?? '—'}</dd>
        <dt>{t('admin.users.created')}</dt><dd>{dateTime(u.createdAt, locale)}</dd>
        <dt>{t('admin.users.col.lastSeen')}</dt><dd>{u.lastLoginAt ? dateTime(u.lastLoginAt, locale) : t('admin.users.never')}</dd>
      </dl>
      <div className="nx-adm-ws">
        <span className="nx-adm-ws__t">{t('admin.users.col.workspaces')} <span className="nx-mono">{detail ? detail.companies.length : ''}</span></span>
        {loadError ? <ErrorLine message={loadError} onRetry={() => setAttempt((n) => n + 1)} />
          : !detail ? <Spinner />
            : detail.companies.length === 0 ? <span>{t('admin.users.noWorkspaces')}</span>
              : detail.companies.map((c) => (
                <span key={c.id}>
                  {c.name} · <span className="nx-mono">{c.slug}</span> · {t(roleKey(c.role))} · {count(t, c.agentCount, 'admin.users.agentOne', 'admin.users.agents')}
                </span>
              ))}
      </div>
      <div className="nx-adm-acts">
        <span className="nx-adm-acts__item">
          {t('admin.tier.label')}
          <PopUp
            label={t('admin.tier.label')}
            value={u.tier}
            disabled={busy !== null}
            onChange={(tier) => void run('tier', () => adminApi.patchUser(u.id, { tier }))}
            items={TIERS.map((k) => ({ key: k, label: t(TIER_KEY[k]) }))}
          />
          {busy === 'tier' && <Spinner />}
        </span>
        <span className="nx-adm-acts__item">
          {t('admin.role')}
          <Seg
            label={t('admin.role')}
            value={u.isAdmin ? 'on' : 'off'}
            disabled={me || busy !== null}
            onChange={(v) => void run('admin', () => adminApi.patchUser(u.id, { isAdmin: v === 'on' }))}
            items={[{ key: 'off', label: t('me.off') }, { key: 'on', label: t('me.on') }]}
          />
          {busy === 'admin' && <Spinner />}
        </span>
        {me ? <span className="nx-adm-acts__note">{t('admin.users.self')}</span> : !u.suspended && (
          <button type="button" className="nx-me-btn nx-adm-danger nx-adm-acts__end" disabled={busy !== null} onClick={() => setAsking(true)}>
            {t('admin.users.suspend')}
          </button>
        )}
      </div>
      {error && <ErrorLine message={error} />}
      <AskDialog
        open={asking}
        title={t('admin.users.suspendTitle', { name: u.name })}
        body={t('admin.users.suspendBody')}
        action={t('admin.users.suspendAction')}
        danger
        note={{ label: t('admin.users.reasonLabel'), placeholder: t('admin.users.reasonPh') }}
        onClose={() => setAsking(false)}
        onConfirm={async (reason) => apply(await adminApi.suspendUser(u.id, reason || null))}
      />
    </div>
  )
}
