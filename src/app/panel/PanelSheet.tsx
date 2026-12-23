/**
 * The phone's panel: the same stack as a sheet over the screen it opened
 * from. Beside a room it opens at half height, so the message it came from
 * stays in view above it; anywhere else (Library, Settings) it opens at full
 * height. The grip and the header drag it: up to full height, down to half
 * height, then down one level. Android's Back and Escape step back one level.
 */
import { AnimatePresence, animate, motion, useDragControls, useMotionValue, type PanInfo } from 'framer-motion'
import { useCallback, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { useT } from '@/lib/i18n'
import { markPanelClick, peekBodyKey, popPeek, useRoute, type Route } from '../router'
import type { LeaveGuard } from '../sections/agents/model'
import { SHEET_SLIDE, SPRING_SHEET } from '../ui/primitives'
import { PeekBody, StackHead, usePanelLife, useStepDirection } from './stack'
import { InPanel } from './state'

/** The share of the screen a half-height sheet takes. */
const HALF = 0.52
/** How far, or how fast, a drag must go to change the sheet. */
const DRAG_PX = 72
const FLING = 500

export function PanelSheet() {
  const route = useRoute()
  return <AnimatePresence>{route.stack.length > 0 && <Sheet key="sheet" route={route} />}</AnimatePresence>
}

function Sheet({ route }: { route: Route }) {
  const t = useT()
  const layer = useRef<HTMLDivElement>(null)
  const box = useRef<HTMLElement>(null)
  const leaveGuard = useRef<LeaveGuard | null>(null)
  const leave = useCallback<LeaveGuard>((proceed) => {
    if (leaveGuard.current) leaveGuard.current(proceed)
    else proceed()
  }, [])
  usePanelLife(box, route.stack, true, leave)
  const dir = useStepDirection(route.stack.length)
  const top = route.stack[route.stack.length - 1]
  const editingAgent = top?.kind === 'agent' && top.tab === 'edit'
  const beside = route.section === 'chats' && route.id !== null
  const [full, setFull] = useState(!beside || editingAgent)
  const [area, setArea] = useState(0)
  const y = useMotionValue(0)
  const drag = useDragControls()
  const flip = useRef<number | null>(null)

  useLayoutEffect(() => {
    const el = layer.current
    if (!el) return
    const ro = new ResizeObserver(([e]) => setArea(e.contentRect.height))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  const half = Math.round(area * HALF)
  const whole = Math.max(half, area - 8)
  // A new height moves the sheet's top edge at once. The transform holds the
  // edge where it was and then lets it travel, so only the transform animates.
  useLayoutEffect(() => {
    if (flip.current === null) return
    y.set(flip.current)
    flip.current = null
    void animate(y, 0, SPRING_SHEET)
  }, [full])
  const grow = () => {
    if (full) return
    flip.current = whole - half
    setFull(true)
  }
  useLayoutEffect(() => {
    if (!beside || editingAgent) grow()
  }, [beside, editingAgent])
  const shrink = () => {
    if (!full) return
    void animate(y, whole - half, SPRING_SHEET).then(() => {
      flip.current = 0
      setFull(false)
    })
  }
  const onDragEnd = (_: unknown, info: PanInfo) => {
    const up = info.offset.y < -DRAG_PX || info.velocity.y < -FLING
    const down = info.offset.y > DRAG_PX || info.velocity.y > FLING
    if (up) grow()
    else if (down && full && beside && !editingAgent) shrink()
    else if (down) {
      if (leaveGuard.current) {
        void animate(y, 0, SPRING_SHEET)
        leaveGuard.current(popPeek)
      } else {
        popPeek()
      }
    } else void animate(y, 0, SPRING_SHEET)
  }
  const startDrag = (e: PointerEvent) => drag.start(e)

  return (
    <div ref={layer} className="nx-sheet-layer">
      {area > 0 && (
        <InPanel.Provider value>
          <motion.div className="nx-sheet-slide" {...SHEET_SLIDE}>
            <motion.section
              ref={box}
              className="nx-stack nx-stack--sheet"
              tabIndex={-1}
              aria-label={t('panel.label')}
              style={{ height: full ? whole : half, y }}
              drag="y"
              dragListener={false}
              dragControls={drag}
              dragConstraints={{ top: 0, bottom: 0 }}
              dragElastic={{ top: 0.2, bottom: 0.7 }}
              onDragEnd={onDragEnd}
              onClickCapture={markPanelClick}
              onFocusCapture={(e) => { if ((e.target as HTMLElement).closest('.nx-thread__composer, .nx-agents-editor')) grow() }}
            >
              <button type="button" className="nx-stack__grip" aria-label={t('panel.sheetHeight')} onPointerDown={startDrag} onClick={() => (full ? shrink() : grow())} />
              <div className="nx-stack__drag" onPointerDown={startDrag}>
                <StackHead route={route} phone leave={leave} />
              </div>
              <div key={peekBodyKey(top)} className="nx-stack__body" data-dir={dir}>
                <PeekBody p={top} convoId={beside ? route.id : null} phone guard={leaveGuard} />
              </div>
            </motion.section>
          </motion.div>
        </InPanel.Provider>
      )}
    </div>
  )
}
