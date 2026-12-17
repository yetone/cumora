/**
 * Waitlist: pending, approved and rejected requests, searchable, 50 a page.
 * Approving creates the account and its workspace, so it asks first;
 * rejecting takes an optional note that only admins see.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { adminApi, type AdminWaitlistEntry } from '@/admin/api'
import { useLocale, useT, type MessageKey } from '@/lib/i18n'
import { relative } from '../format'
import { useLastPresent } from '../hooks'
import { ErrorLine, errorText, Seg } from '../sections/me/parts'
import { Avatar } from '../ui/Avatar'
import { Spinner } from '../ui/primitives'
import { AskDialog, face, fmtInt, PAGE_SIZE, Pager, SearchField, shortDate, useDebounced } from './parts'

type Tab = AdminWaitlistEntry['status']
const TABS: Tab[] = ['pending', 'approved', 'rejected']
const TAB_KEY: Record<Tab, MessageKey> = { pending: 'admin.wl.pending', approved: 'admin.wl.approved', rejected: 'admin.wl.rejected' }
const EMPTY_KEY: Record<Tab, MessageKey> = { pending: 'admin.wl.nonePending', approved: 'admin.wl.noneApproved', rejected: 'admin.wl.noneRejected' }
const PROVIDERS: Record<string, string> = { google: 'Google', github: 'GitHub', gitlab: 'GitLab', apple: 'Apple' }

interface Page { items: AdminWaitlistEntry[]; total: number; offset: number }

export function WaitlistPage({ pending, onChanged }: { pending: number | null; onChanged: () => void }) {
  const t = useT()
  const locale = useLocale()
  const [tab, setTab] = useState<Tab>('pending')
  const [q, setQ] = useState('')
  const query = useDebounced(q.trim(), 250)
  const [page, setPage] = useState<Page | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [ask, setAsk] = useState<{ kind: 'approve' | 'reject'; entry: AdminWaitlistEntry } | null>(null)
  const asked = useLastPresent(ask)
  const generation = useRef(0)
  const load = useCallback(async (offset: number) => {
    const g = ++generation.current
    setLoading(true)
    setError(null)
    try {
      const r = await adminApi.listWaitlist({ status: tab, q: query, limit: PAGE_SIZE, offset })
      if (g === generation.current) setPage({ items: r.items, total: r.total, offset: r.offset })
    } catch (e) {
      if (g === generation.current) setError(errorText(e))
    } finally {
      if (g === generation.current) setLoading(false)
    }
  }, [tab, query])
  useEffect(() => { void load(0) }, [load])
  useEffect(() => () => { generation.current += 1 }, [])
  const decided = async () => {
    const offset = page?.offset ?? 0
    await load(page?.items.length === 1 && offset > 0 ? offset - PAGE_SIZE : offset)
    onChanged()
  }

  return (
    <>
      <header className="nx-adm-head">
        <Seg
          label={t('admin.nav.waitlist')}
          value={tab}
          onChange={(k) => { setTab(k); setPage(null) }}
          items={TABS.map((k) => ({ key: k, label: k === 'pending' && pending !== null ? `${t(TAB_KEY[k])} ${fmtInt(pending, locale)}` : t(TAB_KEY[k]) }))}
        />
        <SearchField value={q} onChange={setQ} label={t('admin.wl.search')} />
        {loading && page && <Spinner />}
      </header>
      <div className="nx-adm-scroll nx-scroll">
        <div className="nx-adm-col">
          {error && <ErrorLine message={error} onRetry={() => void load(page?.offset ?? 0)} />}
          {page === null ? (
            !error && <div className="nx-adm-list" aria-busy="true">{Array.from({ length: 4 }, (_, i) => <div key={i} className="nx-adm-tr"><span className="nx-skel nx-adm-skel" /></div>)}</div>
          ) : page.items.length === 0 ? (
            <div className="nx-adm-list">
              <div className="nx-adm-empty">
                <b>{query ? t('admin.wl.noMatch', { q: query }) : t(EMPTY_KEY[tab])}</b>
                {!query && tab === 'pending' && <span>{t('admin.wl.nonePendingHint')}</span>}
              </div>
            </div>
          ) : (
            <div className="nx-adm-list nx-adm-wl" aria-busy={loading || undefined}>
              <div className="nx-adm-tr nx-adm-tr--head" aria-hidden>
                <span>{t('admin.wl.col.who')}</span>
                <span>{t('admin.wl.col.note')}</span>
                <span>{t('admin.wl.col.provider')}</span>
                <span>{t('admin.wl.col.requested')}</span>
                <span>{t('admin.wl.col.decided')}</span>
                <span />
              </div>
              {page.items.map((w) => {
                const provider = PROVIDERS[w.provider] ?? w.provider
                const requested = relative(new Date(w.requestedAt), locale)
                return (
                  <div key={w.id} className="nx-adm-tr">
                    <span className="nx-adm-who">
                      <Avatar p={face(w.id, w.displayName, w.avatarUrl)} size={32} />
                      <span className="nx-adm-who__text">
                        <b>{w.displayName}</b>
                        <small className="nx-mono">{w.email}</small>
                        <small className="nx-adm-urow__sub">{[provider, requested, w.decidedAt && shortDate(w.decidedAt, locale)].filter(Boolean).join(' · ')}</small>
                        {w.note && <small className="nx-adm-urow__sub">{w.note}</small>}
                      </span>
                    </span>
                    <span data-col className="nx-adm-muted">{w.note ?? '—'}</span>
                    <span data-col>{provider}</span>
                    <span data-col>{requested}</span>
                    <span data-col>{w.decidedAt ? shortDate(w.decidedAt, locale) : '—'}</span>
                    <span className="nx-adm-row-acts">
                      {w.status === 'pending' ? (
                        <>
                          <button type="button" className="nx-me-btn" onClick={() => setAsk({ kind: 'reject', entry: w })}>{t('admin.wl.reject')}</button>
                          <button type="button" className="nx-me-btn nx-me-btn--primary" onClick={() => setAsk({ kind: 'approve', entry: w })}>{t('admin.wl.approve')}</button>
                        </>
                      ) : (
                        <span className="nx-adm-muted">{t(TAB_KEY[w.status])}</span>
                      )}
                    </span>
                  </div>
                )
              })}
            </div>
          )}
          {page && <Pager total={page.total} offset={page.offset} loading={loading} onPage={(o) => void load(o)} />}
        </div>
      </div>
      <AskDialog
        open={ask?.kind === 'approve'}
        title={t('admin.wl.approveTitle', { name: asked?.entry.displayName ?? '' })}
        body={t('admin.wl.approveBody', { email: asked?.entry.email ?? '' })}
        action={t('admin.wl.approve')}
        onClose={() => setAsk(null)}
        onConfirm={async () => {
          if (!ask) return
          await adminApi.approveWaitlist(ask.entry.id)
          await decided()
        }}
      />
      <AskDialog
        open={ask?.kind === 'reject'}
        title={t('admin.wl.rejectTitle', { name: asked?.entry.displayName ?? '' })}
        action={t('admin.wl.reject')}
        danger
        note={{ label: t('admin.wl.noteLabel'), placeholder: t('admin.wl.notePh') }}
        onClose={() => setAsk(null)}
        onConfirm={async (note) => {
          if (!ask) return
          await adminApi.rejectWaitlist(ask.entry.id, note || undefined)
          await decided()
        }}
      />
    </>
  )
}
