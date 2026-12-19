/**
 * The recent rooms panel. On a touch screen, a swipe to the left on the chat
 * list, outside a room row (a row swipes to its own actions), slides it in
 * over the list's right side, following the finger, like Slack's: the rooms
 * this device opened, the newest first, without the one on screen. A tap
 * opens a room; a swipe to the right, a tap
 * beside the panel, its X or Back closes it. A mouse reaches the same rooms at
 * the top of the ⌘K palette (chat/Palette.tsx). The gesture and the order
 * live in chat/recent.ts.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { animate, motion, useMotionValue, useTransform } from 'framer-motion'
import { useT } from '@/lib/i18n'
import { useConversations } from '@/stores/conversations'
import { claimHardwareBack } from '../hardwareBack'
import { cancelHold, HOLD_MS } from '../hooks'
import { IconButton, INERT, SPRING_SHEET, Spinner, useCoarse } from '../ui/primitives'
import { IX } from '../ui/icons'
import { RoomRow, useListedRooms, useListMenu } from './Sidebar'
import { bindRecentSwipe, clamp, recentOrder } from './recent'
import { useRecentRooms } from './recentStore'

/** The panel's rooms, as chat list rows: a long press opens the same menu. */
const RecentList = memo(function RecentList({ activeId }: { activeId: string | null }) {
  const t = useT()
  const ids = useRecentRooms((s) => s.ids)
  const listed = useListedRooms()
  const loaded = useConversations((s) => s.loaded)
  const rooms = useMemo(() => recentOrder(ids, listed, activeId), [ids, listed, activeId])
  if (!loaded) return <div className="nx-center" aria-busy="true"><Spinner /></div>
  if (rooms.length === 0) return <div className="nx-empty">{t('chats.recentEmpty')}</div>
  return <div className="nx-rooms">{rooms.map((c) => <RoomRow key={c.id} c={c} active={false} />)}</div>
})

/** closed: hidden at the list's right edge. moving: shown while a finger
 *  drags it. closing: springing shut, and letting taps through to the list.
 *  open: open, or springing open. */
type Phase = 'closed' | 'moving' | 'closing' | 'open'

/** Wraps the chat list and, on a touch screen, holds the panel over it. */
export function RecentRooms({ activeId, children }: { activeId: string | null; children: ReactNode }) {
  const t = useT()
  const coarse = useCoarse()
  const host = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLElement>(null)
  // Kept by a ResizeObserver, never read from layout in a frame.
  const width = useRef(0)
  // How far the panel sits right of its open place: 0 open, its width
  // closed. The ResizeObserver below moves it to its width before it shows.
  const x = useMotionValue(0)
  const scrim = useTransform(x, (v) => (width.current > 0 ? 1 - v / width.current : 0))
  const [phase, setPhase] = useState<Phase>('closed')
  // Where the panel is heading, and whether it shows, for the touch listeners.
  const open = useRef(false)
  const shown = useRef(false)
  // The spring in flight. A finger or a newer spring supersedes it, so an old
  // one that ends does not hide the panel.
  const spring = useRef(0)

  // The spring starts at rest. Without `velocity: 0`, framer-motion 11 starts
  // it at the speed the finger last moved `x`, which carries the panel past
  // its open place, and a spring that starts there already stops off it.
  const settle = useCallback((to: boolean) => {
    open.current = to
    const id = ++spring.current
    setPhase(to ? 'open' : 'closing')
    void animate(x, to ? 0 : width.current, { ...SPRING_SHEET, velocity: 0 }).then(() => {
      if (to || spring.current !== id) return
      shown.current = false
      setPhase('closed')
    })
  }, [x])
  // Also a panel that shows without being open, so its X and scrim still
  // close one a lost lift left part-way across.
  const close = useCallback(() => {
    if (open.current || shown.current) settle(false)
  }, [settle])

  useEffect(() => {
    const el = panel.current
    if (!coarse || !el) return
    const ro = new ResizeObserver(([entry]) => {
      width.current = entry.borderBoxSize[0].inlineSize
      if (!shown.current) x.set(width.current)
      else if (open.current) x.set(0)
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [coarse, x])

  useEffect(() => {
    const el = host.current
    if (!coarse || !el) return
    return bindRecentSwipe(el, {
      isOpen: () => open.current,
      progress: () => (shown.current && width.current > 0 ? clamp(1 - x.get() / width.current, 0, 1) : 0),
      width: () => width.current,
      take: () => {
        cancelHold()
        x.stop()
        spring.current++
        shown.current = true
        setPhase((p) => (p === 'open' ? p : 'moving'))
      },
      follow: (p) => x.set(width.current * (1 - p)),
      settle,
    }, HOLD_MS)
  }, [coarse, x, settle])

  // Opening a room, from the panel or anywhere else, closes it.
  useEffect(() => {
    close()
  }, [activeId, close])

  // So does a dialog a row's menu opens: the classic group creator draws
  // inside the chat list, which is inert while the panel is open.
  const listDialog = useListMenu((s) => s.dialog)
  useEffect(() => {
    if (listDialog) close()
  }, [listDialog, close])

  useEffect(() => {
    if (phase !== 'open') return
    // A tap outside the list closes it too (the chat beside the list on a
    // split screen, the tab bar on a phone), except one on a menu or dialog
    // a room's long press opened.
    const onDown = (e: PointerEvent) => {
      const t = e.target as Element
      if (!host.current?.contains(t) && !t.closest?.('.nx-layer')) close()
    }
    document.addEventListener('pointerdown', onDown, true)
    const releaseBack = claimHardwareBack(() => {
      close()
      return true
    })
    return () => {
      document.removeEventListener('pointerdown', onDown, true)
      releaseBack()
    }
  }, [phase, close])

  return (
    <div ref={host} className="nx-recent-host">
      {/* Out of reach of Tab and screen readers while the panel covers it. Not
          while a finger drags the panel: the touch began on the list. */}
      <div className="nx-recent-host__list" {...(coarse && phase === 'open' ? INERT : {})}>{children}</div>
      {coarse && (
        <div className="nx-recent" data-phase={phase} {...(phase === 'closed' ? INERT : {})}>
          <motion.div className="nx-scrim" style={{ opacity: scrim }} onClick={close} />
          <motion.aside ref={panel} className="nx-recent__panel" style={{ x }} aria-label={t('chats.recent')}>
            <header className="nx-recent__head">
              <h2>{t('chats.recent')}</h2>
              <IconButton label={t('common.close')} onClick={close}><IX /></IconButton>
            </header>
            <div className="nx-recent__list nx-scroll">
              <RecentList activeId={activeId} />
            </div>
          </motion.aside>
        </div>
      )}
    </div>
  )
}
