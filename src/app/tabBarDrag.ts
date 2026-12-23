/**
 * Dragging a section between the More sheet and the tab bar (TabBarSheet.tsx),
 * with a finger or a mouse. The bar is measured once, when the section lifts.
 * A move then sets the carried copy's transform and, only when the place it
 * would drop changes, the attributes that mark that place: nothing renders
 * while a section is carried.
 */
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { useMotionValue, type MotionValue } from 'framer-motion'
import { haptic } from './haptics'
import { HOLD_MS, SLOP } from './hooks'
import type { RailSection } from './railLayout'
import { barDrop, splitTabBar, type TabBarLayout, type TabBarView, type TabDrop, type TabSpan } from './tabBarLayout'

/** A mouse carries a section once it has moved this far. */
const MOUSE_SLOP = 4
/** How far above the bar a drop still lands on it. */
const BAR_REACH = 24

export interface TabCarry { section: RailSection; width: number; height: number; x: MotionValue<number>; y: MotionValue<number> }

interface Box { left: number; right: number; top: number; bottom: number }

interface Gesture {
  section: RailSection
  /** It is a tab on this screen, so letting it go over the sheet takes it off the bar. */
  tab: boolean
  sx: number
  sy: number
  dx: number
  dy: number
  lifted: boolean
  host: HTMLElement | null
  bar: HTMLElement | null
  barBox: Box | null
  hostBox: Box | null
  spans: TabSpan[]
  drop: TabDrop | null
  /** The tab marked as the one a drop replaces. */
  marked: HTMLElement | null
  timer: number
  off: () => void
}

const sameDrop = (a: TabDrop | null, b: TabDrop | null) => JSON.stringify(a) === JSON.stringify(b)

/** The click that ends a carry is no tap on what lies under it. A finger ends
 *  one without a click, so the next press or key lets its own click through. */
function swallowClick(): void {
  const stop = (e: MouseEvent) => {
    e.stopPropagation()
    e.preventDefault()
  }
  const off = () => {
    window.removeEventListener('click', stop, true)
    window.removeEventListener('pointerdown', off, true)
    window.removeEventListener('keydown', off, true)
  }
  window.addEventListener('click', stop, { capture: true, once: true })
  window.addEventListener('pointerdown', off, true)
  window.addEventListener('keydown', off, true)
}

/**
 * `sheet` holds the tiles and one `[data-tab-bar]` with the tabs, each a
 * `[data-section]`. While a section is carried, `sheet` says what a drop would
 * do in `data-drop` (a `TabDrop` kind), the bar holds the drop line's place in
 * `--nx-drop`, and the tab a drop would replace has `data-drop-on`.
 */
export function useTabBarDrag(sheet: RefObject<HTMLElement>, view: TabBarView, layout: TabBarLayout, on: {
  /** A finger must rest on a section before it lifts; a mouse lifts it at once. */
  hold: boolean
  lift: () => void
  drop: (section: RailSection, drop: TabDrop) => void
}) {
  const [carry, setCarry] = useState<TabCarry | null>(null)
  const x = useMotionValue(0)
  const y = useMotionValue(0)
  const now = useRef({ view, layout, on })
  now.current = { view, layout, on }

  const ctl = useMemo(() => {
    let g: Gesture | null = null

    const target = (gs: Gesture, px: number, py: number): TabDrop | null => {
      const { view, layout } = now.current
      if (!gs.barBox || !gs.hostBox) return null
      if (py >= gs.barBox.top - BAR_REACH) return barDrop(view, layout, gs.section, gs.spans, px)
      const inSheet = px >= gs.hostBox.left && px <= gs.hostBox.right && py >= gs.hostBox.top
      return inSheet && gs.tab ? { kind: 'remove' } : null
    }

    const paint = (gs: Gesture, drop: TabDrop | null) => {
      gs.drop = drop
      if (!gs.host || !gs.bar || !gs.barBox) return
      if (drop) gs.host.dataset.drop = drop.kind
      else delete gs.host.dataset.drop
      if (drop?.kind === 'place') gs.bar.style.setProperty('--nx-drop', `${drop.line - gs.barBox.left}px`)
      const marked = drop?.kind === 'replace' ? gs.bar.querySelector<HTMLElement>(`[data-section="${drop.target}"]`) : null
      if (marked === gs.marked) return
      if (gs.marked) delete gs.marked.dataset.dropOn
      if (marked) marked.dataset.dropOn = ''
      gs.marked = marked
    }

    const lift = (gs: Gesture, el: HTMLElement) => {
      const host = sheet.current
      const bar = host?.querySelector<HTMLElement>('[data-tab-bar]')
      if (!host || !bar) return
      gs.host = host
      gs.bar = bar
      gs.barBox = bar.getBoundingClientRect()
      gs.hostBox = host.getBoundingClientRect()
      gs.tab = bar.contains(el)
      gs.spans = [...bar.querySelectorAll<HTMLElement>('[data-section]')].map((tab) => {
        const r = tab.getBoundingClientRect()
        return { section: tab.dataset.section as RailSection, start: r.left, end: r.right }
      })
      const own = el.getBoundingClientRect()
      gs.dx = gs.sx - own.left
      gs.dy = gs.sy - own.top
      gs.lifted = true
      x.set(own.left)
      y.set(own.top)
      setCarry({ section: gs.section, width: own.width, height: own.height, x, y })
      haptic('hold')
      now.current.on.lift()
    }

    const end = (commit: boolean) => {
      const gs = g
      if (!gs) return
      g = null
      gs.off()
      window.clearTimeout(gs.timer)
      if (!gs.lifted) return
      const drop = gs.drop
      paint(gs, null)
      setCarry(null)
      swallowClick()
      if (commit && drop) now.current.on.drop(gs.section, drop)
    }

    const onPointerDown = (e: ReactPointerEvent<HTMLElement>, section: RailSection) => {
      if (e.button !== 0 || g) return
      const el = e.currentTarget
      const gs: Gesture = {
        section, tab: false, sx: e.clientX, sy: e.clientY, dx: 0, dy: 0, lifted: false,
        host: null, bar: null, barBox: null, hostBox: null, spans: [], drop: null, marked: null, timer: 0, off: () => {},
      }
      g = gs
      const touch = e.pointerType === 'touch'
      const holding = touch && now.current.on.hold
      if (holding) gs.timer = window.setTimeout(() => { if (g === gs && !gs.lifted) lift(gs, el) }, HOLD_MS)
      // A second finger on the screen is no part of the gesture.
      const pointer = e.pointerId
      const own = (ev: PointerEvent) => ev.pointerId === pointer
      const move = (ev: PointerEvent) => {
        if (!own(ev)) return
        if (!gs.lifted) {
          const moved = Math.hypot(ev.clientX - gs.sx, ev.clientY - gs.sy) > (touch ? SLOP : MOUSE_SLOP)
          if (moved && holding) end(false)
          else if (moved) lift(gs, el)
          if (!gs.lifted) return
        }
        x.set(ev.clientX - gs.dx)
        y.set(ev.clientY - gs.dy)
        const next = target(gs, ev.clientX, ev.clientY)
        if (!sameDrop(next, gs.drop)) paint(gs, next)
      }
      const up = (ev: PointerEvent) => { if (own(ev)) end(true) }
      const cancel = (ev: PointerEvent) => { if (own(ev)) end(false) }
      const quit = () => end(false)
      const key = (ev: KeyboardEvent) => {
        if (ev.key !== 'Escape' || !gs.lifted) return
        ev.preventDefault()
        ev.stopPropagation()
        end(false)
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', up)
      window.addEventListener('pointercancel', cancel)
      window.addEventListener('blur', quit)
      // A window that changes size moves the bar away from where the lift measured it.
      window.addEventListener('resize', quit)
      window.addEventListener('keydown', key, true)
      gs.off = () => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', up)
        window.removeEventListener('pointercancel', cancel)
        window.removeEventListener('blur', quit)
        window.removeEventListener('resize', quit)
        window.removeEventListener('keydown', key, true)
      }
    }

    // A section's touch-action leaves a moving finger to the browser until
    // the section lifts. From then on the moves are the carry's.
    const keep = (ev: TouchEvent) => { if (g?.lifted && ev.cancelable) ev.preventDefault() }

    return { onPointerDown, keep, cancel: () => end(false) }
  }, [sheet, x, y])

  // WebKit starts a scroll without asking a touchmove listener that was added
  // after the finger landed, so the sheet has this one from the start.
  useEffect(() => {
    const el = sheet.current
    el?.addEventListener('touchmove', ctl.keep, { passive: false })
    return () => el?.removeEventListener('touchmove', ctl.keep)
  }, [sheet, ctl])

  // What was measured at the lift no longer holds once the bar shows other tabs,
  // as when another device saves a layout.
  const shown = splitTabBar(view, layout).tabs.join()
  useEffect(() => ctl.cancel, [ctl, shown])

  return { carry, onPointerDown: ctl.onPointerDown }
}
