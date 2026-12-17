/**
 * The admin console, at admin.<host> or under /admin on any host. It reads
 * like Settings: the account and the pages in a sidebar beside the open page,
 * folding into a menu on a narrow window. Sign-in is the app's own; this
 * checks the account is an admin before it shows anything.
 *
 * It routes by path itself (the app's router owns every other path), so a
 * page is a link that opens in a new tab with a modifier key.
 */
import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react'
import { AdminHttpError, adminApi, type AdminStats } from '@/admin/api'
import { useLocale, useT, type MessageKey } from '@/lib/i18n'
import { useAuth } from '@/stores/auth'
import { EntryPage, fill, signOutHere, StateCard } from '../auth/Card'
import { useMeParticipant } from '../shellState'
import { Avatar } from '../ui/Avatar'
import { IAlert, IChevronDown, IClock, IExit, ILock, IObserve, ISettings, IUsers } from '../ui/icons'
import { Menu, TooltipLayer, useMedia, useMenu } from '../ui/primitives'
import { fmtInt } from './parts'
import { ObservabilityPage } from './Observability'
import { SettingsPage } from './Settings'
import { UsersPage } from './Users'
import { WaitlistPage } from './Waitlist'
import './admin.css'

type Page = 'users' | 'waitlist' | 'settings' | 'observability'
const PAGES: Page[] = ['users', 'waitlist', 'settings', 'observability']
const PAGE_KEY: Record<Page, MessageKey> = { users: 'admin.nav.users', waitlist: 'admin.nav.waitlist', settings: 'admin.nav.settings', observability: 'admin.nav.observability' }
const PAGE_ICON: Record<Page, JSX.Element> = { users: <IUsers />, waitlist: <IClock />, settings: <ISettings />, observability: <IObserve /> }

/** '' on admin.<host>, '/admin' where the console lives under that path. */
const base = (): string => (location.pathname.startsWith('/admin') ? '/admin' : '')
const hrefOf = (page: Page): string => `${base()}/${page}`
function pageOf(): Page {
  const rest = location.pathname.slice(base().length).replace(/^\/+/, '')
  return PAGES.find((p) => rest.startsWith(p)) ?? 'users'
}

export function AdminApp() {
  const t = useT()
  const user = useAuth((s) => s.user)
  const [access, setAccess] = useState<'checking' | 'admin' | 'denied' | { error: string }>('checking')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let live = true
    setAccess('checking')
    adminApi.me().then(
      () => { if (live) setAccess('admin') },
      (e) => { if (live) setAccess(e instanceof AdminHttpError && e.status === 403 ? 'denied' : { error: e instanceof Error ? e.message : String(e) }) },
    )
    return () => { live = false }
  }, [user?.id, attempt])

  if (access === 'admin') return <TooltipLayer><Console /></TooltipLayer>
  if (access === 'checking') return <EntryPage busy><StateCard icon="spin" title={t('admin.checking')} /></EntryPage>
  if (access === 'denied') {
    return (
      <EntryPage>
        <StateCard
          icon={<ILock />}
          title={t('admin.denied')}
          body={fill((m) => t('admin.signedInAs', { email: m }), <b className="nx-mono">{user?.email}</b>)}
          actions={<button type="button" className="nx-btn nx-btn--primary" onClick={signOutHere}>{t('admin.switchAccount')}</button>}
        />
      </EntryPage>
    )
  }
  return (
    <EntryPage>
      <StateCard
        icon={<IAlert />}
        tone="bad"
        title={t('admin.checkFailed')}
        body={access.error}
        actions={(
          <>
            <button type="button" className="nx-btn nx-btn--outline" onClick={signOutHere}>{t('common.signOut')}</button>
            <button type="button" className="nx-btn nx-btn--primary" onClick={() => setAttempt((n) => n + 1)}>{t('common.tryAgain')}</button>
          </>
        )}
      />
    </EntryPage>
  )
}

function Console() {
  const t = useT()
  const locale = useLocale()
  const fold = useMedia('(max-width: 900px)')
  const [page, setPage] = useState<Page>(pageOf)
  const [stats, setStats] = useState<AdminStats | null>(null)
  const menu = useMenu()
  const me = useMeParticipant()
  const email = useAuth((s) => s.user?.email ?? '')

  useEffect(() => {
    const onPop = () => setPage(pageOf())
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const loadStats = useCallback(() => {
    adminApi.stats().then((s) => { if (alive.current) setStats(s) }, (e) => console.warn('[admin] stats failed', e))
  }, [])
  useEffect(loadStats, [page, loadStats])

  const go = (to: Page) => {
    if (to === page) return
    history.pushState(null, '', hrefOf(to))
    setPage(to)
  }
  const onLink = (to: Page) => (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
    e.preventDefault()
    go(to)
  }
  const count = (p: Page) => (p === 'users' && stats ? fmtInt(stats.users.total, locale) : p === 'waitlist' && stats?.waitlist.pending ? fmtInt(stats.waitlist.pending, locale) : null)
  const who = (
    <>
      <Avatar p={me} size={fold ? 28 : 32} />
      <span className="nx-adm-acct__text"><b>{me.name}</b><small className="nx-mono">{email} · {t('admin.role')}</small></span>
    </>
  )
  const menuEntries = [
    { label: `${me.name} · ${email}` },
    ...(fold ? PAGES.map((p) => ({
      key: p,
      label: t(PAGE_KEY[p]),
      icon: PAGE_ICON[p],
      detail: count(p) ?? undefined,
      onSelect: () => go(p),
    })) : []),
    ...(fold ? ['sep' as const] : []),
    { key: 'signout', label: t('common.signOut'), icon: <IExit />, danger: true, onSelect: signOutHere },
  ]
  const body = page === 'users' ? <UsersPage stats={stats} />
    : page === 'waitlist' ? <WaitlistPage pending={stats?.waitlist.pending ?? null} onChanged={loadStats} />
      : page === 'settings' ? <SettingsPage />
        : <ObservabilityPage fold={fold} />

  return (
    <div className="nx-adm" data-fold={fold || undefined}>
      {fold ? (
        <header className="nx-adm-bar">
          <button type="button" className="nx-self" aria-label={me.name} aria-haspopup="menu" onClick={(e) => menu.toggleFrom(e.currentTarget)}>
            <Avatar p={me} size={32} />
          </button>
          <button type="button" className="nx-adm-pagebtn" aria-haspopup="menu" aria-expanded={menu.open} onClick={(e) => menu.toggleFrom(e.currentTarget)}>
            {t(PAGE_KEY[page])}
            {page !== 'waitlist' || !stats?.waitlist.pending ? null : <span className="nx-badge">{fmtInt(stats.waitlist.pending, locale)}</span>}
            <IChevronDown />
          </button>
        </header>
      ) : (
        <nav className="nx-adm-side" aria-label={t('admin.nav.label')}>
          <button type="button" className="nx-adm-acct" aria-haspopup="menu" aria-expanded={menu.open} onClick={(e) => menu.toggleFrom(e.currentTarget)}>{who}</button>
          {PAGES.map((p) => (
            <a key={p} href={hrefOf(p)} className="nx-adm-nav" aria-current={p === page ? 'page' : undefined} onClick={onLink(p)}>
              {PAGE_ICON[p]}
              <span>{t(PAGE_KEY[p])}</span>
              {count(p) && (p === 'waitlist' ? <span className="nx-badge">{count(p)}</span> : <span className="nx-adm-nav__n nx-mono">{count(p)}</span>)}
            </a>
          ))}
          <span className="nx-adm-grow" />
          <button type="button" className="nx-adm-nav" onClick={signOutHere}><IExit /><span>{t('common.signOut')}</span></button>
        </nav>
      )}
      <Menu open={menu.open} anchor={menu.anchor} onClose={menu.close} entries={menuEntries} />
      <main className="nx-adm-main" aria-label={t(PAGE_KEY[page])}>{body}</main>
    </div>
  )
}
