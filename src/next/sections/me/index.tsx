/**
 * Settings, one group of settings at a time.
 *
 * On a desktop Settings is a dialog over the screen it opened from:
 * `?me=<group>` on that screen's URL names the open group, so Back and Escape
 * close it. The dialog shows the groups in a sidebar beside the open group, as
 * macOS System Settings does; a group click replaces the history entry, so
 * groups act like tabs. A phone has `/me/<group>`: the group list is its own
 * screen and a group is pushed over it, with a back button, an edge swipe and
 * Android's Back.
 *
 * The search field (⌘F) shows every group at once and keeps only the rows
 * that match, under their group names. Dialogs live in query params
 * (parts.tsx), so Back closes them.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode, type RefObject } from 'react'
import { AnimatePresence, motion, useTransform } from 'framer-motion'
import { useSwipeBackProps } from '@/mobile/useSwipeBack'
import { isMac } from '@/lib/runtime'
import { useT } from '@/lib/i18n'
import { useAuth } from '@/stores/auth'
import { useComputers } from '@/stores/computers'
import { getRoute, goBack, href, linkClick, ME_SHEET, navigate, useRoute, withRoute, type Route } from '../../router'
import { useMeParticipant } from '../../shellState'
import { Avatar } from '../../ui/Avatar'
import { Dialog, dialogOpen, IconButton, menuOpen, SPRING_SHEET } from '../../ui/primitives'
import { IChevronLeft, IChevronRight, IX } from '../../ui/icons'
import { CLUSTERS, Finding, GROUP_ICON, GROUP_TITLE, GROUPS, isGroup, roleKey, ScrollParentProvider, type GroupKey } from './parts'
import { AboutPage, AccountPage, Identity, ProfilePage, useAppVersion } from './you'
import { GeneralPage, useGeneralValue } from './general'
import { NotificationsPage } from './notifications'
import { WorkspacePage } from './workspace'
import { ComputersPage, useComputersValue } from './computers'
import { TrustPage, useAgentCount } from './trust'
import { ProjectsPage } from './projects'
import { UsagePage, useUsageValue } from './usage'
import './me.css'

interface PageProps { route: Route; stack: boolean }

const PAGES: Record<GroupKey, ComponentType<PageProps>> = {
  profile: ProfilePage,
  account: AccountPage,
  general: GeneralPage,
  notifications: NotificationsPage,
  workspace: WorkspacePage,
  computers: ComputersPage,
  trust: TrustPage,
  projects: ProjectsPage,
  usage: UsagePage,
  about: AboutPage,
}

/* ── Search ─────────────────────────────────────────────────────────── */
const UNFOUND = 'data-unfound'

/** Hide what does not match `q`. A group or a titled block whose name matches
 *  shows whole; otherwise only the setting rows that match stay, with the
 *  headings and Advanced folds around them. Returns how many matched. */
function applyFind(root: HTMLElement, q: string): number {
  for (const el of root.querySelectorAll(`[${UNFOUND}]`)) el.removeAttribute(UNFOUND)
  const has = (el: Element | null) => el !== null && (el.textContent ?? '').toLowerCase().includes(q)
  let hits = 0
  for (const part of root.querySelectorAll<HTMLElement>('[data-part]')) {
    if (has(part.querySelector(':scope > .nx-me-part__t'))) { hits += 1; continue }
    const keep: Element[] = []
    for (const block of part.querySelectorAll('.nx-me-block')) {
      if (has(block.querySelector(':scope > .nx-me-block__head > h2'))) keep.push(block)
    }
    for (const row of part.querySelectorAll('[data-find]')) {
      if (!has(row.querySelector(':scope > .nx-me-row__text')) || keep.some((k) => k.contains(row))) continue
      keep.push(row)
      // A setting inside a computer's fold shows under that computer's row.
      const owner = row.closest('.nx-me-disc__body')?.previousElementSibling
      if (owner && !keep.includes(owner)) keep.push(owner)
    }
    if (keep.length === 0) { part.setAttribute(UNFOUND, ''); continue }
    hits += keep.length
    hideRest(part, keep)
  }
  return hits
}

function hideRest(el: Element, keep: Element[]): void {
  for (const child of el.children) {
    if (keep.includes(child) || child.classList.contains('nx-me-part__t')) continue
    if (keep.some((k) => child.contains(k))) {
      if (child instanceof HTMLDetailsElement) child.open = true
      hideRest(child, keep)
    } else if (!child.classList.contains('nx-me-block__head') && child.tagName !== 'SUMMARY') {
      child.setAttribute(UNFOUND, '')
    }
  }
}

function Results({ q, route, stack }: { q: string; route: Route; stack: boolean }) {
  const t = useT()
  const root = useRef<HTMLDivElement>(null)
  const [hits, setHits] = useState(1)
  useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const run = () => setHits(applyFind(el, q))
    run()
    // Lists that load after the search started (members, computers) get the
    // same filter as they arrive.
    let frame = 0
    const observer = new MutationObserver(() => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(run)
    })
    observer.observe(el, { childList: true, subtree: true, characterData: true })
    return () => { observer.disconnect(); cancelAnimationFrame(frame) }
  }, [q])
  return (
    <div ref={root} className="nx-me-results">
      <Finding.Provider value>
        {GROUPS.map((k) => {
          const Page = PAGES[k]
          return (
            <div key={k} className="nx-me-part" data-part>
              <p className="nx-me-part__t">{t(GROUP_TITLE[k])}</p>
              <Page route={route} stack={stack} />
            </div>
          )
        })}
      </Finding.Provider>
      {hits === 0 && <p className="nx-me-none">{t('me.find.none', { q })}</p>}
    </div>
  )
}

function FindField({ value, onChange, inputRef }: { value: string; onChange: (q: string) => void; inputRef: RefObject<HTMLInputElement> }) {
  const t = useT()
  return (
    <input
      ref={inputRef}
      type="search"
      className="nx-me-find"
      value={value}
      placeholder={t('me.find')}
      aria-label={t('me.find')}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => { if (e.key === 'Escape' && value) { e.preventDefault(); e.stopPropagation(); onChange('') } }}
    />
  )
}

/** ⌘F (Ctrl+F elsewhere) goes to the settings search field, unless a dialog
 *  or a pushed group covers it (they make it inert). */
function useFindKey(input: RefObject<HTMLInputElement>): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(isMac ? e.metaKey : e.ctrlKey) || e.shiftKey || e.altKey) return
      // KeyF too, for input sources whose F key types another letter (ㄹ).
      if (e.key.toLowerCase() !== 'f' && e.code !== 'KeyF') return
      if (!input.current || input.current.closest('[inert]')) return
      e.preventDefault()
      input.current.focus({ preventScroll: true })
      input.current.select()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [input])
}

/** ⌘[ (Alt+← elsewhere) and Escape run the screen's back button, unless a
 *  field, a menu or a dialog takes the key. */
function useBackKeys(onBack: () => void): void {
  const back = useRef(onBack)
  back.current = onBack
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || dialogOpen() || menuOpen()) return
      const field = e.target instanceof HTMLElement && e.target.closest('input, textarea, select, [contenteditable="true"]')
      const combo = isMac ? e.metaKey && e.key === '[' : e.altKey && e.key === 'ArrowLeft'
      if (!combo && !(e.key === 'Escape' && !field)) return
      e.preventDefault()
      back.current()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
}

/* ── Group list ─────────────────────────────────────────────────────── */
function useCompany() {
  return useAuth((s) => s.companies.find((c) => c.id === s.activeCompanyId) ?? null)
}

/** What each group's row says about it: a value, a dot for something to fix. */
function useGroupFacts(phone: boolean): Partial<Record<GroupKey, { value?: string | null; attention?: boolean }>> {
  const t = useT()
  const general = useGeneralValue()
  const company = useCompany()
  const computers = useComputersValue()
  const agents = useAgentCount()
  const usage = useUsageValue()
  const version = useAppVersion()
  const usageValue = usage === null ? null : `${usage}%`
  if (!phone) return { computers: { attention: computers.outdated }, usage: { value: usageValue } }
  return {
    general: { value: general },
    workspace: { value: company?.name },
    computers: { value: computers.online === null ? null : t('me.computers.online', { n: computers.online }), attention: computers.outdated },
    trust: { value: agents ? String(agents) : null },
    usage: { value: usageValue },
    about: { value: version },
  }
}

function Me() {
  const t = useT()
  const me = useMeParticipant()
  const company = useCompany()
  return (
    <div className="nx-me-who">
      <Avatar p={me} size={28} />
      <span className="nx-me-who__text">
        <b>{me.name}</b>
        {company && <span>{company.name} · {t(roleKey(company.role))}</span>}
      </span>
    </div>
  )
}

function Sidebar({ route, active, onPick }: { route: Route; active: GroupKey | null; onPick: () => void }) {
  const t = useT()
  const facts = useGroupFacts(false)
  return (
    <nav className="nx-me-side" aria-label={t('me.title')}>
      <h1 className="nx-me-side__title">{t('me.title')}</h1>
      <div className="nx-me-side__scroll nx-scroll">
        <Me />
        {CLUSTERS.map((c) => (
          <div key={c.title} className="nx-me-side__group">
            <p className="nx-me-side__label">{t(c.title)}</p>
            {c.keys.map((k) => (
              <a
                key={k}
                href={withRoute(route, { params: { [ME_SHEET]: k } })}
                className="nx-me-item"
                aria-current={active === k ? 'page' : undefined}
                onClick={(e) => { onPick(); linkClick(e, { replace: true }) }}
              >
                {GROUP_ICON[k]}
                <span className="nx-me-item__label">{t(GROUP_TITLE[k])}</span>
                {facts[k]?.attention && <i className="nx-me-dot" data-s="wait" role="img" aria-label={t('me.computers.needsUpdate')} />}
                {facts[k]?.value && <span className="nx-me-item__value">{facts[k]?.value}</span>}
              </a>
            ))}
          </div>
        ))}
      </div>
    </nav>
  )
}

function GroupNav() {
  const t = useT()
  const facts = useGroupFacts(true)
  return (
    <>
      {CLUSTERS.map((c) => (
        <nav key={c.title} className="nx-me-list nx-me-nav" aria-label={t(c.title)}>
          {c.keys.map((k) => (
            <a key={k} href={href({ section: 'me', id: k })} className="nx-me-row nx-me-nav__row" onClick={linkClick}>
              <span className="nx-me-tile">{GROUP_ICON[k]}</span>
              <span className="nx-me-row__text"><span className="nx-me-row__label">{t(GROUP_TITLE[k])}</span></span>
              {facts[k]?.attention && <i className="nx-me-dot" data-s="wait" role="img" aria-label={t('me.computers.needsUpdate')} />}
              {facts[k]?.value && <span className="nx-me-value">{facts[k]?.value}</span>}
              <IChevronRight className="nx-me-nav__chev" />
            </a>
          ))}
        </nav>
      ))}
    </>
  )
}

/* ── Desktop dialog ─────────────────────────────────────────────────── */
function Split({ route, group, onClose }: { route: Route; group: GroupKey; onClose: () => void }) {
  const t = useT()
  const [q, setQ] = useState('')
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  const find = useRef<HTMLInputElement>(null)
  useFindKey(find)
  const Page = PAGES[group]
  const query = q.trim().toLowerCase()
  const searching = query !== ''
  // Another group, or the search results, is another page: it starts at its top.
  useLayoutEffect(() => { if (scroller) scroller.scrollTop = 0 }, [scroller, group, searching])
  return (
    <div className="nx-me" data-layout="split">
      <Sidebar route={route} active={searching ? null : group} onPick={() => setQ('')} />
      <section className="nx-me-page" aria-label={searching ? t('me.find') : t(GROUP_TITLE[group])}>
        <header className="nx-me-page__head">
          <h2 className="nx-me-page__title">{searching ? t('me.find.results') : t(GROUP_TITLE[group])}</h2>
          <FindField value={q} onChange={setQ} inputRef={find} />
          <IconButton label={t('common.close')} small onClick={onClose}><IX /></IconButton>
        </header>
        <div ref={setScroller} className="nx-me-page__scroll nx-scroll">
          <div key={searching ? 'find' : group} className="nx-me-col">
            <ScrollParentProvider value={scroller}>
              {searching ? <Results q={query} route={route} stack={false} /> : <Page route={route} stack={false} />}
            </ScrollParentProvider>
          </div>
        </div>
      </section>
    </div>
  )
}

/** The desktop's Settings, open while the URL names a group in `?me=`. */
export function SettingsDialog() {
  const t = useT()
  const route = useRoute()
  const param = route.search.get(ME_SHEET)
  const group = param !== null && isGroup(param) ? param : null
  useEffect(() => {
    // An unknown group opens the first one.
    if (param !== null && !group) navigate(withRoute(getRoute(), { params: { [ME_SHEET]: 'profile' } }), { replace: true })
  }, [param, group])
  const open = group !== null
  // The Computers row's dot reads the store; statuses change while nobody looks.
  useEffect(() => { if (open) void useComputers.getState().refresh() }, [open])
  const close = () => goBack(withRoute(getRoute(), { params: { [ME_SHEET]: null } }))
  return (
    <Dialog open={open} onClose={close} title={t('me.title')} bare className="nx-me-dialog">
      {group && <Split route={route} group={group} onClose={close} />}
    </Dialog>
  )
}

/* ── Phone ──────────────────────────────────────────────────────────── */
function Screen({ back, title, onBack, children }: { back: string; title: string; onBack: () => void; children: ReactNode }) {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null)
  return (
    <section className="nx-me-screen" aria-label={title}>
      <header className="nx-me-screen__head">
        <button type="button" className="nx-me-back" onClick={onBack}>
          <span className="nx-me-back__in"><IChevronLeft /><span>{back}</span></span>
        </button>
        <h1>{title}</h1>
      </header>
      <div ref={setScroller} className="nx-me-screen__body nx-scroll">
        <ScrollParentProvider value={scroller}>{children}</ScrollParentProvider>
      </div>
    </section>
  )
}

function useWidth(): number {
  const [w, setW] = useState(() => window.innerWidth)
  useEffect(() => {
    const on = () => setW(window.innerWidth)
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return w
}

function Stack({ route, group }: { route: Route; group: GroupKey | null }) {
  const t = useT()
  const w = useWidth()
  const [q, setQ] = useState('')
  const find = useRef<HTMLInputElement>(null)
  useFindKey(find)
  const toList = () => goBack(href({ section: 'me' }))
  const toChats = () => goBack(href({ section: 'chats' }))
  useBackKeys(group ? toList : toChats)
  const swipe = useSwipeBackProps(toList)
  const baseX = useTransform(swipe.x, (v) => -w * 0.3 + (Math.min(v, w) / w) * w * 0.3)
  const query = q.trim().toLowerCase()
  const Page = group ? PAGES[group] : null
  return (
    <div className="nx-me" data-layout="stack">
      <motion.div className="nx-me-stack__base" style={{ x: group ? baseX : 0 }} {...(group ? { inert: '' } : {})}>
        <Screen back={t('nav.chats')} title={t('me.title')} onBack={toChats}>
          <div className="nx-me-col">
            <FindField value={q} onChange={setQ} inputRef={find} />
            {query ? <Results q={query} route={route} stack /> : (
              <>
                <Identity />
                <GroupNav />
              </>
            )}
          </div>
        </Screen>
      </motion.div>
      <AnimatePresence initial={false}>
        {group && Page && (
          <motion.div
            key="group"
            className="nx-me-stack__pushed"
            initial={{ x: w }}
            animate={{ x: 0 }}
            exit={{ x: w }}
            transition={SPRING_SHEET}
            {...swipe.props}
            style={{ ...swipe.props.style, zIndex: 1 }}
          >
            <Screen back={t('me.title')} title={t(GROUP_TITLE[group])} onBack={toList}>
              <div className="nx-me-col"><Page route={route} stack /></div>
            </Screen>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/** The phone's Settings: `/me` is the group list, `/me/<group>` a pushed group. */
export function MeSection() {
  const route = useRoute()
  const id = route.id
  const group = id !== null && isGroup(id) ? id : null

  const here = route.section === 'me'
  useEffect(() => {
    // A link out of Settings renders this section once more with the new route.
    if (!here || group || id === null) return
    // Unknown groups fall back to the list.
    navigate(href({ section: 'me' }), { replace: true })
  }, [here, group, id])

  // The Computers row's dot and value read the store; statuses change while nobody looks.
  useEffect(() => { void useComputers.getState().refresh() }, [])

  return <Stack route={route} group={group} />
}
