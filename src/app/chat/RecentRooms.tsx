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
import { useT } from '@/lib/i18n'
import { useConversations } from '@/stores/conversations'
import { claimHardwareBack } from '../hardwareBack'
import { afterFrame, cancelHold, HOLD_MS } from '../hooks'
import { IconButton, INERT, Spinner, useCoarse } from '../ui/primitives'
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
 *  drags it. closing: sliding shut, and letting taps through to the list.
 *  open: open, or sliding open. */
type Phase = 'closed' | 'moving' | 'closing' | 'open'

/** Wraps the chat list and, on a touch screen, holds the panel over it. */
export function RecentRooms({ activeId, children }: { activeId: string | null; children: ReactNode }) {
  const t = useT()
  const coarse = useCoarse()
  const host = useRef<HTMLDivElement>(null)
  const layer = useRef<HTMLDivElement>(null)
  const scrim = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLElement>(null)
  // Kept by a ResizeObserver, never read from layout in a frame.
  const width = useRef(0)
  const [phase, setPhase] = useState<Phase>('closed')
  // Where the panel is heading, and whether it shows, for the touch listeners.
  const open = useRef(false)
  const shown = useRef(false)
  // The slide in flight. A finger or a newer slide supersedes it, so an old
  // one that ends does not hide the panel.
  const slide = useRef(0)

  // The stylesheet slides the panel from the finger's hold to its place. The
  // phase follows: it makes the whole list inert or live, which takes longer
  // than a frame.
  const settle = useCallback((to: boolean) => {
    open.current = to
    const id = ++slide.current
    panel.current?.removeAttribute('style')
    scrim.current?.removeAttribute('style')
    layer.current?.toggleAttribute('data-open', to)
    afterFrame(async () => {
      if (slide.current !== id) return
      setPhase(to ? 'open' : 'closing')
      if (to) return
      await Promise.allSettled((panel.current?.getAnimations() ?? []).map((a) => a.finished))
      if (slide.current !== id) return
      shown.current = false
      setPhase('closed')
    })
  }, [])
  // Also a panel that shows without being open, so its X and scrim still
  // close one a lost lift left part-way across.
  const close = useCallback(() => {
    if (open.current || shown.current) settle(false)
  }, [settle])

  useEffect(() => {
    const el = panel.current
    if (!coarse || !el) return
    const ro = new ResizeObserver(([entry]) => { width.current = entry.borderBoxSize[0].inlineSize })
    ro.observe(el)
    return () => ro.disconnect()
  }, [coarse])

  useEffect(() => {
    const el = host.current
    if (!coarse || !el) return
    return bindRecentSwipe(el, {
      isOpen: () => open.current,
      progress: () => (shown.current && panel.current && width.current > 0
        ? clamp(1 - new DOMMatrix(getComputedStyle(panel.current).transform).e / width.current, 0, 1)
        : 0),
      width: () => width.current,
      take: () => {
        cancelHold()
        slide.current++
        shown.current = true
        setPhase((p) => (p === 'open' ? p : 'moving'))
      },
      follow: (p) => {
        const box = panel.current
        const shade = scrim.current
        if (!box || !shade) return
        box.style.transition = shade.style.transition = 'none'
        box.style.transform = `translateX(${(1 - p) * 100}%)`
        shade.style.opacity = `${p}`
      },
      settle,
    }, HOLD_MS)
  }, [coarse, settle])

  // Opening a room, from the panel or anywhere else, closes it.
  useEffect(() => {
    close()
  }, [activeId, close])

  // So does a dialog a row's menu opens: the group creator draws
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
        <div ref={layer} className="nx-recent" data-phase={phase} {...(phase === 'closed' ? INERT : {})}>
          <div ref={scrim} className="nx-scrim" onClick={close} />
          <aside ref={panel} className="nx-recent__panel" aria-label={t('chats.recent')}>
            <header className="nx-recent__head">
              <h2>{t('chats.recent')}</h2>
              <IconButton label={t('common.close')} onClick={close}><IX /></IconButton>
            </header>
            <div className="nx-recent__list nx-scroll">
              <RecentList activeId={activeId} />
            </div>
          </aside>
        </div>
      )}
    </div>
  )
}
