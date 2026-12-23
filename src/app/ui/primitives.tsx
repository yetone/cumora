import {
  createContext, useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState,
  type ButtonHTMLAttributes, type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion, PresenceContext } from 'framer-motion'
import { isMac } from '@/lib/runtime'
import { claimHardwareBack } from '../hardwareBack'
import { useT } from '@/lib/i18n'
import { ICheck, IChevronDown, IChevronLeft, IChevronRight, IX } from './icons'
import { shortcutItem } from './menuKeys'

/* ── Motion presets (transitions-dev tokens in seconds) ─────────────── */
export const EASE_OUT = [0.22, 1, 0.36, 1] as const
export const T_QUICK = { duration: 0.15, ease: EASE_OUT }
export const T_FAST = { duration: 0.25, ease: EASE_OUT }
/** Spring for the sheets a finger can throw. */
export const SPRING_SHEET = { type: 'spring', stiffness: 420, damping: 40, mass: 0.9 } as const
/** How a sheet comes up from the bottom edge and goes. Written as `transform`,
 *  not as `y`, so the compositor moves it and it does not stop while what is
 *  in it renders. A sheet that a finger drags has this on a box around it. */
export const SHEET_SLIDE = {
  initial: { transform: 'translateY(100%)' },
  animate: { transform: 'translateY(0%)', transitionEnd: { transform: 'none' } },
  exit: { transform: 'translateY(100%)' },
  transition: SPRING_SHEET,
} as const

export const MOD = isMac ? '⌘' : 'Ctrl'
/** A dialog on screen keeps the keyboard: a global shortcut would take its
 *  focus, or act behind it, while the dialog waits on a request. */
export const dialogOpen = () => document.querySelector('.nx-dialog-layer') !== null
/** A menu or its phone sheet is on screen. Escape closes it alone. */
export const menuOpen = () => document.querySelector('.nx-menu, .nx-sheet') !== null
/** Spread onto an element to make it inert: React 18 drops an unknown boolean
 *  prop, while an empty string reaches the DOM. Inert keeps focus, clicks and
 *  screen readers out of something that is in the DOM but not shown, such as
 *  a faded-out chip or a collapsed group. */
export const INERT = { inert: '' } as Record<string, string>

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="nx-kbd" aria-hidden>{children}</kbd>
}

export function Spinner({ large = false, label }: { large?: boolean; label?: string }) {
  const cls = large ? 'nx-spinner nx-spinner--lg' : 'nx-spinner'
  return label ? <span className={cls} role="status" aria-label={label} /> : <span className={cls} aria-hidden />
}

/* ── Pointer kind ───────────────────────────────────────────────────── */
export function useMedia(query: string): boolean {
  const [match, setMatch] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const mq = window.matchMedia(query)
    const on = () => setMatch(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [query])
  return match
}

export const useCoarse = () => useMedia('(pointer: coarse)')

/* ── Layer root ─────────────────────────────────────────────────────── */
/** Floating layers portal into one node at the end of <body> so they stack
 *  above every region and keep `html.nx` token scope. */
function layerRoot(): HTMLElement {
  let el = document.getElementById('nx-layers')
  if (!el) {
    el = document.createElement('div')
    el.id = 'nx-layers'
    document.body.appendChild(el)
  }
  return el
}

export function Portal({ children }: { children: ReactNode }) {
  if (typeof document === 'undefined') return null
  return createPortal(children, layerRoot())
}

/* ── Tooltip ────────────────────────────────────────────────────────── */
interface TipState { text: string; x: number; y: number; below: boolean }
const TipContext = createContext<(s: TipState | null) => void>(() => {})
const TIP_WINDOW_MARGIN = 8

export function TooltipLayer({ children }: { children: ReactNode }) {
  const [tip, setTip] = useState<TipState | null>(null)
  const box = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = box.current
    if (!tip || !el) return
    const half = el.offsetWidth / 2
    el.style.left = `${Math.min(Math.max(tip.x, half + TIP_WINDOW_MARGIN), window.innerWidth - half - TIP_WINDOW_MARGIN)}px`
  }, [tip])
  return (
    <TipContext.Provider value={setTip}>
      {children}
      {tip && (
        <Portal>
          <div
            ref={box}
            className="nx-tooltip"
            role="tooltip"
            // translate, not transform: nx-pop animates transform and its last frame would replace the offset.
            style={{ top: tip.y, translate: `-50% ${tip.below ? '6px' : 'calc(-100% - 6px)'}` }}
          >{tip.text}</div>
        </Portal>
      )}
    </TipContext.Provider>
  )
}

/** Hover/focus tooltip for icon-only controls on fine pointers. Touch users
 *  get the aria-label through the accessibility tree and the menu label. */
export function useTooltip(text: string, place: 'above' | 'below' = 'above') {
  const set = useContext(TipContext)
  const timer = useRef<number | null>(null)
  const hide = useCallback(() => {
    if (timer.current) window.clearTimeout(timer.current)
    timer.current = null
    set(null)
  }, [set])
  useEffect(() => hide, [hide])
  const show = useCallback((el: HTMLElement, delay: number) => {
    if (window.matchMedia('(pointer: coarse)').matches) return
    if (timer.current) window.clearTimeout(timer.current)
    timer.current = window.setTimeout(() => {
      const r = el.getBoundingClientRect()
      const below = place === 'below' || r.top < 40
      set({ text, x: r.left + r.width / 2, y: below ? r.bottom : r.top, below })
    }, delay)
  }, [place, set, text])
  return {
    onMouseEnter: (e: React.MouseEvent<HTMLElement>) => show(e.currentTarget, 450),
    onMouseLeave: hide,
    onFocus: (e: React.FocusEvent<HTMLElement>) => { if (e.currentTarget.matches(':focus-visible')) show(e.currentTarget, 0) },
    onBlur: hide,
    onPointerDown: hide,
  }
}

interface IconButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  label: string
  shortcut?: string
  tipPlace?: 'above' | 'below'
  ring?: boolean
  small?: boolean
  active?: boolean
}

export function IconButton({ label, shortcut, tipPlace, ring, small, active, className, children, ...rest }: IconButtonProps) {
  const tip = useTooltip(shortcut ? `${label}  ${shortcut}` : label, tipPlace)
  const cls = ['nx-icon-btn', ring && 'nx-icon-btn--ring', small && 'nx-icon-btn--sm', className].filter(Boolean).join(' ')
  return (
    <button type="button" aria-label={label} data-active={active || undefined} className={cls} {...tip} {...rest}>
      {children}
    </button>
  )
}

/* ── Segmented tabs (sliding pill via shared layout) ───────────────── */
export interface SegItem<K extends string> { key: K; label: string; badge?: ReactNode }

export function Segmented<K extends string>({ items, value, onChange, label }: {
  items: Array<SegItem<K>>
  value: K
  onChange: (k: K) => void
  label: string
}) {
  const id = useId()
  return (
    <div className="nx-seg" role="tablist" aria-label={label}>
      {items.map((it) => {
        const on = it.key === value
        return (
          <button
            key={it.key}
            type="button"
            role="tab"
            aria-selected={on}
            className="nx-seg__tab"
            onClick={() => onChange(it.key)}
          >
            {on && (
              // framer-motion 11 never releases a removed layoutId element from
              // the AnimatePresence around it (fixed in 12.4.7), so a dialog or
              // sheet holding a switched control would leave its invisible layer
              // over the page. The pill has no exit, so it stays out of presence.
              <PresenceContext.Provider value={null}>
                <motion.span layoutId={`seg-${id}`} className="nx-seg__pill" transition={T_FAST} />
              </PresenceContext.Provider>
            )}
            {it.label}
            {it.badge}
          </button>
        )
      })}
    </div>
  )
}

/* ── Switch ─────────────────────────────────────────────────────────── */
export function Switch({ checked, onChange, label, disabled }: {
  checked: boolean
  onChange: (v: boolean) => void
  label: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className="nx-switch"
      onClick={() => onChange(!checked)}
    />
  )
}

/* ── Menu: anchored popover on fine pointers, bottom sheet on touch ── */
export interface MenuItem {
  key: string
  label: string
  lang?: string
  icon?: ReactNode
  /** Quiet text or a badge at the end of the row (a count, a time, a live tag). */
  detail?: ReactNode
  /** Shown as a key hint; a single character also picks the item while the menu is open. */
  shortcut?: string
  danger?: boolean
  disabled?: boolean
  /** Picking the item opens these entries in place of the menu's own, with a
   *  row on top that goes back; `onSelect` is then not called. */
  submenu?: MenuEntry[]
  onSelect?: () => void
}
export type MenuEntry = MenuItem | 'sep' | { label: string }

/** The key of the row that leaves a submenu. */
const BACK = '__back'

export interface MenuAnchor {
  x: number
  y: number
  align?: 'start' | 'end'
  /** Where a menu that has no room below its trigger ends, above the trigger. */
  above?: number
}

export function anchorFrom(el: Element, align: 'start' | 'end' = 'start'): MenuAnchor {
  const r = el.getBoundingClientRect()
  return { x: align === 'end' ? r.right : r.left, y: r.bottom + 4, above: r.top - 4, align }
}

/** A right-click while a menu is open never brings up the browser's own menu
 *  on top of it. Outside the menu, pointerdown has already closed it, and the
 *  right-click goes on to whatever lies under the layer, so another row's menu
 *  opens with that same click, as in a desktop app. */
function rightClickThrough(ev: React.MouseEvent<HTMLDivElement>): void {
  ev.preventDefault()
  if (ev.target !== ev.currentTarget) return
  const layer = ev.currentTarget
  // Another layer itself (a menu still fading out) would hand the click straight
  // back; what it holds, like a dialog's content, may take it.
  const under = document.elementsFromPoint(ev.clientX, ev.clientY)
    .find((el) => !layer.contains(el) && !el.classList.contains('nx-layer'))
  under?.dispatchEvent(new MouseEvent('contextmenu', {
    bubbles: true, cancelable: true, clientX: ev.clientX, clientY: ev.clientY, button: 2, buttons: 2,
  }))
}

export function Menu({ open, anchor, entries, onClose, header }: {
  open: boolean
  anchor: MenuAnchor | null
  entries: MenuEntry[]
  onClose: () => void
  /** Extra content above the items (quick reactions on messages). */
  header?: ReactNode
}) {
  const coarse = useCoarse()
  const ref = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number; origin: string } | null>(null)
  const [hi, setHi] = useState(-1)
  /** The item whose submenu is showing. */
  const [page, setPage] = useState<MenuItem | null>(null)
  const shown: MenuEntry[] = page
    ? [{ key: BACK, label: page.label, icon: <IChevronLeft /> }, 'sep', ...(page.submenu ?? [])]
    : entries
  const items = shown.filter((e): e is MenuItem => typeof e === 'object' && 'key' in e && !e.disabled)
  const activate = (it: MenuItem) => {
    if (it.submenu || it.key === BACK) {
      setPage(it.submenu ? it : null)
      setHi(-1)
      return
    }
    it.onSelect?.()
    onClose()
  }

  useLayoutEffect(() => {
    if (!open || coarse || !anchor || !ref.current) return
    // Clamp into the viewport and flip above the anchor when there is no room.
    // The offset sizes leave out the entrance's 0.96 scale, which
    // getBoundingClientRect includes.
    const { offsetWidth: width, offsetHeight: height } = ref.current
    let left = anchor.align === 'end' ? anchor.x - width : anchor.x
    left = Math.max(8, Math.min(left, window.innerWidth - width - 8))
    let top = anchor.y
    let origin = anchor.align === 'end' ? 'top right' : 'top left'
    if (top + height > window.innerHeight - 8) {
      top = Math.max(8, (anchor.above ?? anchor.y - 12) - height)
      origin = anchor.align === 'end' ? 'bottom right' : 'bottom left'
    }
    setPos({ left, top, origin })
  }, [open, coarse, anchor, page, shown.length])

  useEffect(() => {
    if (!open) { setPos(null); setHi(-1); setPage(null); return }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        if (page) { setPage(null); setHi(-1) } else onClose()
      }
      if (e.key === 'ArrowDown' && items.length > 0) { e.preventDefault(); setHi((i) => (i + 1) % items.length) }
      if (e.key === 'ArrowUp' && items.length > 0) { e.preventDefault(); setHi((i) => (i - 1 + items.length) % items.length) }
      const at = document.activeElement
      const focusedHeaderButton = at instanceof HTMLButtonElement && at.getAttribute('role') !== 'menuitem' && at.closest('.nx-menu, .nx-sheet') !== null
      if (e.key === 'Enter' && !focusedHeaderButton && hi >= 0 && items[hi]) { e.preventDefault(); activate(items[hi]) }
      const hit = shortcutItem(items, e)
      if (hit) { e.preventDefault(); activate(hit) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, onClose, items, hi, page])

  const back = useRef(onClose)
  back.current = () => { if (page) { setPage(null); setHi(-1) } else onClose() }
  useEffect(() => (open ? claimHardwareBack(() => { back.current(); return true }) : undefined), [open])

  const body = shown.map((e, i) => {
    if (e === 'sep') return <div key={`sep-${i}`} className="nx-menu__sep" aria-hidden />
    if (!('key' in e)) return <div key={`label-${i}`} className="nx-menu__label">{e.label}</div>
    return (
      <button
        key={e.key}
        type="button"
        role="menuitem"
        disabled={e.disabled}
        data-highlighted={items[hi]?.key === e.key || undefined}
        className={e.danger ? 'nx-menu__item nx-menu__item--danger' : 'nx-menu__item'}
        onMouseEnter={() => setHi(items.findIndex((x) => x.key === e.key))}
        onClick={() => activate(e)}
      >
        {e.icon}
        <span className="nx-menu__text" lang={e.lang}>{e.label}</span>
        {e.detail && <span className="nx-menu__detail">{e.detail}</span>}
        {e.shortcut && !coarse && <Kbd>{e.shortcut}</Kbd>}
        {e.submenu && <IChevronRight className="nx-menu__more" />}
      </button>
    )
  })

  return (
    <Portal>
      <AnimatePresence>
        {open && (
          <div
            className="nx-layer"
            onPointerDown={(ev) => { if (ev.target === ev.currentTarget) onClose() }}
            onContextMenu={rightClickThrough}
          >
            {coarse ? (
              <>
                <motion.div className="nx-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={T_FAST} onClick={onClose} />
                <motion.div className="nx-sheet-slide" {...SHEET_SLIDE}>
                  <motion.div
                    className="nx-sheet"
                    role="menu"
                    drag="y"
                    dragConstraints={{ top: 0, bottom: 0 }}
                    dragElastic={{ top: 0, bottom: 0.6 }}
                    onDragEnd={(_, info) => { if (info.offset.y > 80 || info.velocity.y > 500) onClose() }}
                  >
                    <span className="nx-sheet__grip" aria-hidden />
                    {header}
                    <div
                      className="nx-sheet__body nx-scroll"
                      // A list taller than the sheet scrolls; the sheet's own drag would take the finger.
                      onPointerDown={(ev) => { if (ev.currentTarget.scrollHeight > ev.currentTarget.clientHeight) ev.stopPropagation() }}
                    >
                      {body}
                    </div>
                  </motion.div>
                </motion.div>
              </>
            ) : (
              <motion.div
                ref={ref}
                className="nx-menu"
                role="menu"
                style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, ['--nx-origin' as string]: pos?.origin }}
                initial={{ opacity: 0, scale: 0.96 }}
                animate={{ opacity: pos ? 1 : 0, scale: pos ? 1 : 0.96 }}
                exit={{ opacity: 0, scale: 0.96 }}
                transition={T_QUICK}
              >
                {header}
                {body}
              </motion.div>
            )}
          </div>
        )}
      </AnimatePresence>
    </Portal>
  )
}

/** Open/close state + anchor for a Menu bound to a trigger element. */
export function useMenu() {
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null)
  const close = useCallback(() => setAnchor(null), [])
  return {
    open: anchor !== null,
    anchor,
    close,
    openAt: setAnchor,
    toggleFrom: (el: Element, align: 'start' | 'end' = 'start') => setAnchor((a) => (a ? null : anchorFrom(el, align))),
  }
}

/* ── Pop-up button: one value out of a list ─────────────────────────── */
export function PopButton<K extends string>({ value, items, onChange, label, disabled, busy }: {
  value: K
  items: Array<{ key: K; label: string; detail?: string }>
  onChange: (k: K) => void
  label: string
  disabled?: boolean
  busy?: boolean
}) {
  const menu = useMenu()
  const current = items.find((it) => it.key === value)
  return (
    <>
      <button
        type="button"
        className="nx-popbtn"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={menu.open}
        aria-busy={busy || undefined}
        disabled={disabled}
        onClick={(e) => menu.toggleFrom(e.currentTarget)}
      >
        <span className="nx-popbtn__value">{current?.label ?? ''}</span>
        {busy ? <Spinner /> : <IChevronDown />}
      </button>
      <Menu
        open={menu.open}
        anchor={menu.anchor}
        onClose={menu.close}
        entries={items.map((it) => ({
          key: it.key,
          label: it.label,
          detail: it.detail,
          icon: it.key === value ? <ICheck /> : <span className="nx-popbtn__blank" />,
          onSelect: () => { if (it.key !== value) onChange(it.key) },
        }))}
      />
    </>
  )
}

/* ── Modal sheet (dialogs: forms, editors) ─────────────────────────── */
// The open dialogs, the newest last. Escape closes only the newest, so a
// dialog opened over another (the cookie field over the large Computer
// screen) closes alone, and one that refuses to close keeps the one under it.
const openDialogs: object[] = []
const DIALOG_POP = {
  initial: { opacity: 0, scale: 0.97, y: 8 },
  animate: { opacity: 1, scale: 1, y: 0 },
  exit: { opacity: 0, scale: 0.97, y: 8 },
  transition: T_FAST,
} as const

export function Dialog({ open, onClose, title, children, wide = false, full = false, bare = false, className }: {
  open: boolean
  onClose: () => void
  title: string
  children: ReactNode
  wide?: boolean
  /** A sheet that rises from the bottom and fills the screen, on every device. */
  full?: boolean
  /** The content draws its own title bar, close button and scrolling. */
  bare?: boolean
  className?: string
}) {
  const sheet = useCoarse() || full
  const t = useT()
  const box = useRef<HTMLElement>(null)
  // What had focus when the dialog opened, read while rendering: by the time
  // an effect runs, a field inside may have taken focus with autoFocus.
  const opener = useRef<HTMLElement | null>(null)
  const wasOpen = useRef(false)
  if (open && !wasOpen.current) opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
  wasOpen.current = open
  // Read through a ref: callers pass a new onClose on every render, and an
  // effect that ran again for it would move this dialog to the top of the stack.
  const close = useRef(onClose)
  close.current = onClose
  useEffect(() => {
    if (!open) return
    const me = {}
    openDialogs.push(me)
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && openDialogs[openDialogs.length - 1] === me && !menuOpen()) close.current() }
    window.addEventListener('keydown', onKey)
    // Android's Back closes it too, before the screen under it answers: the
    // newest claim answers first (hardwareBack.ts). A dialog that refuses to
    // close (busy) still takes the press, so the screen stays.
    const releaseBack = claimHardwareBack(() => { close.current(); return true })
    return () => {
      window.removeEventListener('keydown', onKey)
      releaseBack()
      openDialogs.splice(openDialogs.indexOf(me), 1)
    }
  }, [open])
  // Modal for the keyboard too. While it is open, the app and any layer opened
  // before it are inert, so Tab, clicks and screen readers stay in the dialog
  // even when focus falls to the page; layers opened after it (a menu inside)
  // stay live. Focus moves in unless a field inside took it, and goes back to
  // the opener on close unless something else took it meanwhile.
  useEffect(() => {
    if (!open) return
    const el = box.current
    const under: Element[] = []
    const app = document.getElementById('root')
    if (app) under.push(app)
    for (let x = el?.closest('.nx-dialog-layer')?.previousElementSibling; x; x = x.previousElementSibling) under.push(x)
    // Only what this dialog made inert is released: a layer that was already
    // inert (a dialog under this one) keeps it.
    const marked = under.filter((x) => !x.hasAttribute('inert'))
    for (const x of marked) x.setAttribute('inert', '')
    if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true })
    return () => {
      for (const x of marked) x.removeAttribute('inert')
      const at = document.activeElement
      const back = opener.current
      if (back?.isConnected && (at === null || at === document.body || el?.contains(at))) back.focus({ preventScroll: true })
    }
  }, [open])
  return (
    <Portal>
      <AnimatePresence>
        {open && (
          <div className={full ? 'nx-layer nx-dialog-layer nx-dialog-layer--full' : 'nx-layer nx-dialog-layer'}>
            <motion.div className="nx-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={T_FAST} onClick={onClose} />
            <motion.section
              ref={box}
              tabIndex={-1}
              role="dialog"
              aria-modal="true"
              aria-label={title}
              className={['nx-dialog', wide && 'nx-dialog--wide', full && 'nx-dialog--full', className].filter(Boolean).join(' ')}
              {...(sheet ? SHEET_SLIDE : DIALOG_POP)}
            >
              {bare ? children : (
                <>
                  <header className="nx-dialog__head">
                    <h2>{title}</h2>
                    <IconButton label={t('common.close')} small onClick={onClose}><IX /></IconButton>
                  </header>
                  <div className="nx-dialog__body nx-scroll">{children}</div>
                </>
              )}
            </motion.section>
          </div>
        )}
      </AnimatePresence>
    </Portal>
  )
}
