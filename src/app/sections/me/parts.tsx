/**
 * Building blocks shared by the settings pages: grouped rows, the Off/On
 * segmented control, pop-up buttons, the Advanced fold, disclosure rows,
 * copyable commands, and the URL helpers that keep dialogs and disclosures in
 * query params so Back closes them.
 *
 * Settings follow the macOS settings rules of magpie (yetone/magpie, MIT):
 * rows grouped in lists, changes that apply at once, Off before On, a pop-up
 * button for one value out of many, rarely used options under Advanced.
 */
import {
  createContext, Fragment, useCallback, useContext, useEffect, useId, useState, useSyncExternalStore, type ReactNode, type SVGProps,
} from 'react'
import { motion, PresenceContext } from 'framer-motion'
import { Virtuoso } from 'react-virtuoso'
import { api } from '@/api/client'
import { detectLocale, LOCALES, useLocaleStore, useT, type Locale, type MessageKey } from '@/lib/i18n'
import { useAuth } from '@/stores/auth'
import { usePrefs } from '@/stores/preferences'
import { useCopy } from '../../hooks'
import { getRoute, goBack, href, ME_SHEET, navigate, withRoute, type Route } from '../../router'
import { Menu, Spinner, T_QUICK, useMenu } from '../../ui/primitives'
import { IActivity, IBell, ICheck, IChevronRight, IComputer, ICopy, IFolder, IInfo, IUsers } from '../../ui/icons'

type T = ReturnType<typeof useT>

/* ── Icons the shared set lacks (same 24px grid) ────────────────────── */
type P = SVGProps<SVGSVGElement>
const base: P = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.5, strokeLinecap: 'round', strokeLinejoin: 'round', viewBox: '0 0 24 24', 'aria-hidden': true }
const IUserCircle = (p: P) => <svg {...base} {...p}><circle cx="12" cy="12" r="9" /><circle cx="12" cy="10" r="3" /><path d="M6.2 18.4a6.5 6.5 0 0 1 11.6 0" /></svg>
const IKey = (p: P) => <svg {...base} {...p}><circle cx="8" cy="15" r="4" /><path d="m11 12 9-9M17 6l3 3M14 9l2 2" /></svg>
const IContrast = (p: P) => <svg {...base} {...p}><circle cx="12" cy="12" r="9" /><path d="M12 3v18a9 9 0 0 0 0-18Z" fill="currentColor" /></svg>
const IShield = (p: P) => <svg {...base} {...p}><path d="M12 3 5 6v5c0 4.5 3 8.3 7 10 4-1.7 7-5.5 7-10V6Z" /><path d="m9 12 2 2 4-4" /></svg>
export const ICloud = (p: P) => <svg {...base} {...p}><path d="M7 18h10a4 4 0 0 0 .6-8A6 6 0 0 0 6.3 9.1 4.5 4.5 0 0 0 7 18Z" /></svg>
export const IServer = (p: P) => <svg {...base} {...p}><rect x="3" y="4" width="18" height="7" rx="2" /><rect x="3" y="13" width="18" height="7" rx="2" /><path d="M7 7.5h.01M7 16.5h.01" /></svg>
const IUpDown = (p: P) => <svg {...base} {...p}><path d="m7 15 5 5 5-5M7 9l5-5 5 5" /></svg>

/* ── Groups ─────────────────────────────────────────────────────────── */
export type GroupKey =
  | 'profile' | 'account' | 'general' | 'notifications'
  | 'workspace' | 'computers' | 'trust' | 'projects' | 'usage' | 'about'

export const CLUSTERS: Array<{ title: MessageKey; keys: GroupKey[] }> = [
  { title: 'me.cluster.you', keys: ['profile', 'account'] },
  { title: 'me.cluster.device', keys: ['general', 'notifications'] },
  { title: 'me.cluster.workspace', keys: ['workspace', 'computers', 'trust', 'projects', 'usage'] },
  { title: 'me.cluster.app', keys: ['about'] },
]

export const GROUPS: GroupKey[] = CLUSTERS.flatMap((c) => c.keys)

export function isGroup(id: string): id is GroupKey {
  return (GROUPS as string[]).includes(id)
}

export const GROUP_TITLE: Record<GroupKey, MessageKey> = {
  profile: 'me.group.profile',
  account: 'me.group.account',
  general: 'me.group.general',
  notifications: 'me.group.notifications',
  workspace: 'me.group.workspace',
  computers: 'me.group.computers',
  trust: 'me.group.trust',
  projects: 'me.group.projects',
  usage: 'me.group.usage',
  about: 'me.group.about',
}

export const GROUP_ICON: Record<GroupKey, ReactNode> = {
  profile: <IUserCircle />,
  account: <IKey />,
  general: <IContrast />,
  notifications: <IBell />,
  workspace: <IUsers />,
  computers: <IComputer />,
  trust: <IShield />,
  projects: <IFolder />,
  usage: <IActivity />,
  about: <IInfo />,
}

export function roleKey(role: string): MessageKey {
  return role === 'owner' ? 'me.role.owner' : role === 'admin' ? 'me.role.admin' : 'me.role.member'
}

/** English needs a singular form; the other locales reuse the plural text. */
export function count(t: T, n: number, one: MessageKey, other: MessageKey): string {
  return n === 1 ? t(one) : t(other, { n })
}

export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

/* ── URL state ──────────────────────────────────────────────────────── */
const SHEET_PARAMS = { sheet: null, of: null, engine: null, via: null }

/** Open a dialog. It is a history entry, so Back closes it. */
export function openSheet(route: Route, sheet: string, extra: Record<string, string> = {}): void {
  navigate(withRoute(route, { params: { sheet, ...extra } }))
}

/** Close dialog `sheet` if it is still the one in the URL: a slow request
 *  must not pop whatever the user opened in the meantime. */
export function closeSheet(sheet: string): void {
  const r = getRoute()
  if (r.search.get('sheet') !== sheet) return
  goBack(withRoute(r, { params: SHEET_PARAMS }))
}

/** Leave a dialog without a Back step, for actions that remount the app
 *  (switching workspace): the remounted screen must not reopen it. The
 *  desktop's Settings stays open, over the chat list, since the screen behind
 *  it belongs to the workspace being left. */
export function dropSheet(): void {
  const r = getRoute()
  const group = r.search.get(ME_SHEET)
  navigate(group ? href({ section: 'chats', params: { [ME_SHEET]: group } }) : withRoute(r, { params: SHEET_PARAMS }), { replace: true })
}

/* ── Locale: lib/i18n stores an explicit pick; no entry = follow the browser ── */
const LOCALE_KEY = 'cumora.locale'
const autoListeners = new Set<() => void>()

function readAuto(): boolean {
  try {
    return localStorage.getItem(LOCALE_KEY) === null
  } catch {
    return false
  }
}

function subscribeAuto(cb: () => void): () => void {
  autoListeners.add(cb)
  const off = useLocaleStore.subscribe(cb)
  return () => {
    autoListeners.delete(cb)
    off()
  }
}

export function useAutoLocale(): boolean {
  return useSyncExternalStore(subscribeAuto, readAuto, readAuto)
}

export function localeLabel(code: Locale): string {
  return LOCALES.find((l) => l.code === code)?.label ?? code
}

export function chooseLocale(choice: Locale | 'auto'): void {
  const { setLocale } = useLocaleStore.getState()
  if (choice !== 'auto') {
    setLocale(choice)
  } else {
    setLocale(detectLocale())
    // setLocale stored the pick; removing it is what makes the next start detect again.
    try { localStorage.removeItem(LOCALE_KEY) } catch (e) { console.warn('[me] could not clear the stored locale', e) }
  }
  for (const l of autoListeners) l()
}

/* ── Server preferences ─────────────────────────────────────────────── */
/** Change a server preference at once. A failed save puts the server's copy
 *  back (stores/preferences.ts) and rejects, so the row can say so. */
export async function savePref(key: string, change: (current: unknown) => unknown): Promise<void> {
  usePrefs.setState((s) => ({ prefs: { ...s.prefs, [key]: change(s.prefs[key]) } }))
  await usePrefs.getState().updatePref(key, change)
}

/** Restore the previous threshold if saving fails. */
export async function saveAutonomy(agentId: string, threshold: number): Promise<void> {
  const before = usePrefs.getState().autonomy[agentId]
  const userId = useAuth.getState().user?.id ?? ''
  usePrefs.setState((s) => ({
    autonomy: { ...s.autonomy, [agentId]: { ...(before ?? { userId, agentId, pulled: 0, led: 0, dissolved: 0 }), threshold } },
  }))
  try {
    await api.putAutonomy(agentId, threshold)
  } catch (e) {
    usePrefs.setState((s) => {
      const autonomy = { ...s.autonomy }
      if (before) autonomy[agentId] = before
      else delete autonomy[agentId]
      return { autonomy }
    })
    throw e
  }
}

/** App.tsx reads the preferences at boot. Until that lands nothing may be
 *  written (it would replace the server's copy), so a page waits for it and
 *  offers a retry when it failed. */
export function PrefsGate() {
  const t = useT()
  const loaded = usePrefs((s) => s.loaded)
  const [failed, setFailed] = useState(false)
  const retry = useCallback(() => {
    setFailed(false)
    void usePrefs.getState().reload().catch(() => setFailed(true))
  }, [])
  useEffect(() => { if (!loaded) retry() }, [loaded, retry])
  if (loaded) return null
  return failed ? <ErrorLine message={t('me.prefsFailed')} onRetry={retry} /> : null
}

/* ── Rows ───────────────────────────────────────────────────────────── */
/** A titled group of lists. The title is what search matches the whole block by. */
export function Block({ title, hint, children }: { title?: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="nx-me-block">
      {(title || hint) && (
        <header className="nx-me-block__head">
          {title && <h2>{title}</h2>}
          {hint && <p>{hint}</p>}
        </header>
      )}
      {children}
    </section>
  )
}

export function List({ children, dim }: { children: ReactNode; dim?: boolean }) {
  return <div className="nx-me-list" data-dim={dim || undefined}>{children}</div>
}

/** One setting. `find` marks it as something the settings search can match;
 *  rows that list data (members, projects) leave it off. */
export function Row({ label, hint, lead, children, find = true, dim }: {
  label: ReactNode
  hint?: ReactNode
  lead?: ReactNode
  children?: ReactNode
  find?: boolean
  /** Something no longer in use: an archived project. */
  dim?: boolean
}) {
  return (
    <div className="nx-me-row" data-find={find || undefined} data-dim={dim || undefined}>
      {lead}
      <span className="nx-me-row__text">
        <span className="nx-me-row__label">{label}</span>
        {hint && <span className="nx-me-row__hint">{hint}</span>}
      </span>
      {children}
    </div>
  )
}

/** Two to four exclusive options. A thumb slides under the chosen one. */
export function Seg<K extends string>({ items, value, onChange, label, disabled, wide }: {
  items: Array<{ key: K; label: string }>
  value: K
  onChange: (k: K) => void
  label: string
  disabled?: boolean
  wide?: boolean
}) {
  const id = useId()
  return (
    <div className="nx-me-seg" role="radiogroup" aria-label={label} data-wide={wide || undefined}>
      {items.map((it) => {
        const on = it.key === value
        return (
          <button
            key={it.key}
            type="button"
            role="radio"
            aria-checked={on}
            disabled={disabled}
            className="nx-me-seg__opt"
            onClick={() => { if (!on) onChange(it.key) }}
          >
            {on && (
              // A removed layoutId element never leaves an AnimatePresence in
              // framer-motion 11 (see Segmented in ui/primitives.tsx).
              <PresenceContext.Provider value={null}>
                <motion.span layoutId={`me-seg-${id}`} className="nx-me-seg__thumb" transition={T_QUICK} />
              </PresenceContext.Provider>
            )}
            <span className="nx-me-seg__label">{it.label}</span>
          </button>
        )
      })}
    </div>
  )
}

/** A setting with an off state: Off first, On last, as a macOS switch reads. */
function OffOn({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  const t = useT()
  return (
    <Seg
      label={label}
      value={on ? 'on' : 'off'}
      onChange={(k) => onChange(k === 'on')}
      disabled={disabled}
      items={[{ key: 'off', label: t('me.off') }, { key: 'on', label: t('me.on') }]}
    />
  )
}

export function OffOnRow({ label, hint, on, onChange, disabled, busy, error }: {
  label: string
  hint?: string
  on: boolean
  onChange: (v: boolean) => void
  disabled?: boolean
  busy?: boolean
  error?: string | null
}) {
  return (
    <>
      <Row label={label} hint={hint}>
        {busy && <Spinner />}
        <OffOn label={label} on={on} onChange={onChange} disabled={disabled || busy} />
      </Row>
      {error && <p className="nx-me-error" role="alert">{error}</p>}
    </>
  )
}

/** A boolean server preference: flips at once, rolls back if the save fails. */
export function PrefRow({ k, def, label, hint }: { k: string; def: boolean; label: string; hint?: string }) {
  const t = useT()
  const loaded = usePrefs((s) => s.loaded)
  const stored = usePrefs((s) => s.prefs[k])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const on = typeof stored === 'boolean' ? stored : def
  return (
    <OffOnRow
      label={label}
      hint={hint}
      on={on}
      disabled={!loaded}
      busy={busy}
      error={error}
      onChange={async (v) => {
        setBusy(true)
        setError(null)
        try {
          await savePref(k, () => v)
        } catch (e) {
          setError(t('me.saveFailed', { error: errorText(e) }))
        } finally {
          setBusy(false)
        }
      }}
    />
  )
}

/** One value out of many: the current value and a chevron, opening a menu. */
export function PopUp<K extends string>({ value, items, onChange, label, disabled }: {
  value: K
  items: Array<{ key: K; label: string; detail?: string; lang?: string }>
  onChange: (k: K) => void
  label: string
  disabled?: boolean
}) {
  const menu = useMenu()
  const current = items.find((it) => it.key === value)
  return (
    <>
      <button
        type="button"
        className="nx-me-pop"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={menu.open}
        disabled={disabled}
        onClick={(e) => menu.toggleFrom(e.currentTarget, 'end')}
      >
        <span className="nx-me-pop__value" lang={current?.lang}>{current?.label ?? ''}</span>
        <IUpDown />
      </button>
      <Menu
        open={menu.open}
        anchor={menu.anchor}
        onClose={menu.close}
        entries={items.map((it) => ({
          key: it.key,
          label: it.label,
          detail: it.detail || it.key === value
            ? <span className="nx-me-pop__detail">{it.detail}{it.key === value && <ICheck className="nx-me-pop__check" />}</span>
            : undefined,
          onSelect: () => { if (it.key !== value) onChange(it.key) },
        }))}
      />
    </>
  )
}

/** Rarely used options. Opens by itself while a value inside is not the
 *  default; otherwise it stays as the person left it. */
export function Advanced({ changed = false, label, children }: { changed?: boolean; label?: string; children: ReactNode }) {
  const t = useT()
  const [open, setOpen] = useState(changed)
  useEffect(() => { if (changed) setOpen(true) }, [changed])
  return (
    <details className="nx-me-adv" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary><IChevronRight />{label ?? t('me.advanced')}</summary>
      {children}
    </details>
  )
}

/** A row that opens what is under it. A click anywhere on the row outside its
 *  own controls toggles it, except one that ends a text selection; the
 *  chevron button is the one real control for the keyboard. */
export function DisclosureRow({ open, onToggle, label, children, controls }: {
  open: boolean
  onToggle: () => void
  label: string
  /** The row's content: icon, text, status. */
  children: ReactNode
  /** Buttons at the end of the row, which do not toggle it. */
  controls?: ReactNode
}) {
  return (
    <div
      className="nx-me-row nx-me-disc"
      data-open={open || undefined}
      onClick={(e) => {
        if ((e.target as Element).closest('button, a, input, .nx-me-seg')) return
        if (window.getSelection()?.toString()) return
        onToggle()
      }}
    >
      {children}
      {controls}
      <button type="button" className="nx-me-disc__toggle" aria-expanded={open} aria-label={label} onClick={onToggle}>
        <IChevronRight />
      </button>
    </div>
  )
}

/* ── Status ─────────────────────────────────────────────────────────── */
export type Tone = 'ok' | 'wait' | 'bad' | 'idle'

/** A round dot, or an ✕ for a failure, always beside its word. */
export function Status({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className="nx-me-status"><i className="nx-me-dot" data-s={tone} aria-hidden />{children}</span>
}

export function Badge({ tone, children }: { tone?: 'wait' | 'bad' | 'ok'; children: ReactNode }) {
  return <span className="nx-me-badge" data-tone={tone}>{children}</span>
}

/* ── Feedback ───────────────────────────────────────────────────────── */
export function ErrorLine({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const t = useT()
  return (
    <div className="nx-me-error" role="alert">
      <span>{message}</span>
      {onRetry && <button type="button" className="nx-me-btn nx-me-btn--text" onClick={onRetry}>{t('common.tryAgain')}</button>}
    </div>
  )
}

export function Pending({ children }: { children: ReactNode }) {
  return <p className="nx-me-pending" aria-live="polite"><Spinner />{children}</p>
}

export function SkeletonRow() {
  return (
    <div className="nx-me-row" aria-busy="true">
      <span className="nx-me-row__text">
        <span className="nx-skel nx-me-skel" style={{ width: '40%' }} />
        <span className="nx-skel nx-me-skel nx-me-skel--sub" style={{ width: '70%' }} />
      </span>
    </div>
  )
}

export function SkeletonRows({ n = 3 }: { n?: number }) {
  return (
    <div className="nx-me-list" aria-busy="true">
      {Array.from({ length: n }, (_, i) => <SkeletonRow key={i} />)}
    </div>
  )
}

/* ── Long lists ─────────────────────────────────────────────────────── */
const ScrollParent = createContext<HTMLElement | null>(null)
export const ScrollParentProvider = ScrollParent.Provider

/** True inside the search results, where folded settings render open so the
 *  search can match them. */
export const Finding = createContext(false)

/** Virtualized against the page's own scroller, so a long list (members,
 *  invitations, projects, agents) scrolls with the page as one surface. */
export function LongList<I>({ items, itemKey, children }: {
  items: I[]
  itemKey: (item: I) => string
  children: (item: I) => ReactNode
}) {
  const parent = useContext(ScrollParent)
  const finding = useContext(Finding)
  // The search hides and shows rows around the list; a virtualized list
  // answers that by moving the shared scroller.
  if (finding) return <>{items.map((item) => <Fragment key={itemKey(item)}>{children(item)}</Fragment>)}</>
  if (!parent) return null
  return (
    <Virtuoso
      customScrollParent={parent}
      data={items}
      computeItemKey={(_, item) => itemKey(item)}
      itemContent={(_, item) => children(item)}
    />
  )
}

/** A command or link to copy. Copying can fail (no focus, no permission), so
 *  the text stays selectable and the failure is said out loud. */
export function CopyCode({ value }: { value: string }) {
  const t = useT()
  const copy = useCopy()
  return (
    <>
      <div className="nx-me-copy">
        <pre className="nx-me-code">{value}</pre>
        <button type="button" className="nx-me-btn" aria-live="polite" onClick={() => copy.copy(value)}>
          {copy.done === 'copied' ? <ICheck /> : <ICopy />}
          {t(copy.done === 'copied' ? 'msg.copied' : 'me.copy')}
        </button>
      </div>
      {copy.done === 'failed' && <p className="nx-me-error" role="alert">{t('msg.copyFailed')}</p>}
    </>
  )
}
