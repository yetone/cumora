import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { useMotionValue, type MotionValue } from 'framer-motion'
import type { BoardCard } from '@/types'
import { dropLine, dropSlot, nearest, type Span } from './model'

const SLOP = 4
const EDGE = 48
const MAX_SPEED = 16
const CARD_GAP = 8

export interface Carry { card: BoardCard; w: number; x: MotionValue<number>; y: MotionValue<number> }

interface List {
  id: string
  el: HTMLElement
  column: HTMLElement | null
  left: number
  right: number
  top: number
  bottom: number
  scroll: number
  max: number
  cards: Span[]
}

interface Canvas { el: HTMLElement; left: number; right: number; top: number; bottom: number; scroll: number; start: number; max: number }

interface Gesture {
  card: BoardCard
  el: HTMLElement
  from: string
  origin: number
  sx: number
  sy: number
  px: number
  py: number
  dx: number
  dy: number
  lifted: boolean
  canvas: Canvas | null
  lists: List[]
  list: List | null
  slot: number
  raf: number
  off: () => void
}

function edgeSpeed(toStart: number, toEnd: number): number {
  if (toStart < EDGE) return -Math.ceil(MAX_SPEED * (1 - Math.max(toStart, 0) / EDGE))
  if (toEnd < EDGE) return Math.ceil(MAX_SPEED * (1 - Math.max(toEnd, 0) / EDGE))
  return 0
}

const clamp = (v: number, max: number) => Math.max(0, Math.min(v, max))

function swallowNextClick(): void {
  const stop = (e: MouseEvent) => {
    e.stopPropagation()
    e.preventDefault()
  }
  window.addEventListener('click', stop, { capture: true, once: true })
  window.setTimeout(() => window.removeEventListener('click', stop, { capture: true }), 350)
}

export function useCardDrag(canvas: RefObject<HTMLElement>, onDrop: (card: BoardCard, to: string, index: number) => void, board: unknown) {
  const [carry, setCarry] = useState<Carry | null>(null)
  const x = useMotionValue(0)
  const y = useMotionValue(0)
  const drop = useRef(onDrop)
  drop.current = onDrop

  const ctl = useMemo(() => {
    let g: Gesture | null = null

    const paint = (gs: Gesture, list: List, slot: number) => {
      if (gs.list && gs.list !== list) {
        delete gs.list.el.dataset.drop
        if (gs.list.column) delete gs.list.column.dataset.over
      }
      list.el.dataset.drop = ''
      list.el.style.setProperty('--nx-drop', `${dropLine(list.cards, slot, CARD_GAP)}px`)
      if (list.column) list.column.dataset.over = ''
      gs.list = list
      gs.slot = slot
    }

    const retarget = (gs: Gesture) => {
      const c = gs.canvas
      if (!c) return
      const shift = c.scroll - c.start
      const i = nearest(gs.lists.map((l) => ({ start: l.left - shift, end: l.right - shift })), gs.px)
      const list = gs.lists[i]
      if (!list) return
      const slot = dropSlot(list.cards, gs.py - list.top + list.scroll)
      if (list !== gs.list || slot !== gs.slot) paint(gs, list, slot)
    }

    const tick = () => {
      const gs = g
      if (!gs?.lifted || !gs.canvas) return
      const c = gs.canvas
      let scrolled = false
      if (gs.py >= c.top && gs.py <= c.bottom) {
        const next = clamp(c.scroll + edgeSpeed(gs.px - c.left, c.right - gs.px), c.max)
        if (next !== c.scroll) {
          c.scroll = next
          c.el.scrollLeft = next
          scrolled = true
        }
      }
      const l = gs.list
      const shift = c.scroll - c.start
      if (l && gs.px >= l.left - shift && gs.px <= l.right - shift && gs.py >= l.top && gs.py <= l.bottom) {
        const next = clamp(l.scroll + edgeSpeed(gs.py - l.top, l.bottom - gs.py), l.max)
        if (next !== l.scroll) {
          l.scroll = next
          l.el.scrollTop = next
          scrolled = true
        }
      }
      if (scrolled) retarget(gs)
      gs.raf = requestAnimationFrame(tick)
    }

    const unpaint = (gs: Gesture) => {
      if (!gs.list) return
      delete gs.list.el.dataset.drop
      if (gs.list.column) delete gs.list.column.dataset.over
      gs.list = null
      gs.slot = -1
    }

    const measure = (gs: Gesture, host: HTMLElement) => {
      const box = host.getBoundingClientRect()
      gs.canvas = { el: host, left: box.left, right: box.right, top: box.top, bottom: box.bottom, scroll: host.scrollLeft, start: host.scrollLeft, max: host.scrollWidth - host.clientWidth }
      gs.lists = [...host.querySelectorAll<HTMLElement>('[data-col-list]')].map((el) => {
        const r = el.getBoundingClientRect()
        const scroll = el.scrollTop
        const cards = [...el.querySelectorAll<HTMLElement>(':scope > [data-card]')]
          .filter((c) => c !== gs.el)
          .map((c) => {
            const cr = c.getBoundingClientRect()
            return { start: cr.top - r.top + scroll, end: cr.bottom - r.top + scroll }
          })
        return {
          id: el.dataset.colList ?? '', el, column: el.closest<HTMLElement>('[data-col]'),
          left: r.left, right: r.right, top: r.top, bottom: r.bottom, scroll, max: el.scrollHeight - el.clientHeight, cards,
        }
      })
    }

    const lift = (gs: Gesture) => {
      const host = canvas.current
      if (!host) return
      const own = gs.el.getBoundingClientRect()
      gs.dx = gs.sx - own.left
      gs.dy = gs.sy - own.top
      measure(gs, host)
      const onScroll = (e: Event) => {
        const c = gs.canvas
        if (!c) return
        if (e.target === c.el) c.scroll = c.el.scrollLeft
        const l = gs.lists.find((x) => x.el === e.target)
        if (l) l.scroll = l.el.scrollTop
        retarget(gs)
      }
      host.addEventListener('scroll', onScroll, { capture: true, passive: true })
      const off = gs.off
      gs.off = () => {
        off()
        host.removeEventListener('scroll', onScroll, { capture: true })
      }
      gs.lifted = true
      gs.el.dataset.lifted = ''
      document.documentElement.classList.add('nx-boards-dragging')
      x.set(gs.px - gs.dx)
      y.set(gs.py - gs.dy)
      setCarry({ card: gs.card, w: own.width, x, y })
      retarget(gs)
      gs.raf = requestAnimationFrame(tick)
    }

    const end = (commit: boolean) => {
      const gs = g
      if (!gs) return
      g = null
      gs.off()
      cancelAnimationFrame(gs.raf)
      if (!gs.lifted) return
      delete gs.el.dataset.lifted
      const { list, slot } = gs
      unpaint(gs)
      document.documentElement.classList.remove('nx-boards-dragging')
      setCarry(null)
      swallowNextClick()
      if (commit && list && (list.id !== gs.from || slot !== gs.origin)) drop.current(gs.card, list.id, slot)
    }

    const onPointerDown = (e: ReactPointerEvent<HTMLElement>, card: BoardCard, origin: number) => {
      if (e.pointerType === 'touch' || e.button !== 0 || g) return
      if (e.target instanceof Element && e.target.closest('a, button, input, textarea')) return
      const gs: Gesture = {
        card, el: e.currentTarget, from: card.columnId, origin, sx: e.clientX, sy: e.clientY, px: e.clientX, py: e.clientY,
        dx: 0, dy: 0, lifted: false, canvas: null, lists: [], list: null, slot: -1, raf: 0, off: () => {},
      }
      g = gs
      const move = (ev: PointerEvent) => {
        gs.px = ev.clientX
        gs.py = ev.clientY
        if (!gs.lifted) {
          if (Math.hypot(ev.clientX - gs.sx, ev.clientY - gs.sy) > SLOP) lift(gs)
          return
        }
        x.set(gs.px - gs.dx)
        y.set(gs.py - gs.dy)
        retarget(gs)
      }
      const up = () => end(true)
      const cancel = () => end(false)
      const key = (ev: KeyboardEvent) => {
        if (ev.key !== 'Escape' || !gs.lifted) return
        ev.preventDefault()
        ev.stopPropagation()
        end(false)
      }
      window.addEventListener('pointermove', move)
      window.addEventListener('pointerup', up)
      window.addEventListener('pointercancel', cancel)
      window.addEventListener('blur', cancel)
      window.addEventListener('keydown', key, true)
      gs.off = () => {
        window.removeEventListener('pointermove', move)
        window.removeEventListener('pointerup', up)
        window.removeEventListener('pointercancel', cancel)
        window.removeEventListener('blur', cancel)
        window.removeEventListener('keydown', key, true)
      }
    }

    const refresh = () => {
      const gs = g
      const host = canvas.current
      if (!gs?.lifted || !host) return
      const el = host.querySelector<HTMLElement>(`[data-card="${CSS.escape(gs.card.id)}"]`)
      if (!el) { end(false); return }
      if (el !== gs.el) {
        delete gs.el.dataset.lifted
        gs.el = el
        el.dataset.lifted = ''
      }
      const home = el.parentElement
      gs.from = home?.dataset.colList ?? gs.from
      gs.origin = home ? [...home.querySelectorAll(':scope > [data-card]')].indexOf(el) : gs.origin
      unpaint(gs)
      measure(gs, host)
      retarget(gs)
    }

    return { onPointerDown, refresh, dispose: () => end(false) }
  }, [canvas, x, y])

  useEffect(() => ctl.dispose, [ctl])
  useEffect(ctl.refresh, [ctl, board])

  return { carry, onPointerDown: ctl.onPointerDown }
}
