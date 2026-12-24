/**
 * A conversation's scroller: the room transcript (MessageList) and a reply
 * thread in the panel (panel/ThreadView.tsx). TanStack Virtual draws the rows
 * near the view and keeps the scroll. Anchored to the end, it follows the
 * newest content while the view is at the end, and otherwise keeps the row at
 * the top of the view in place through rows that arrive, grow, or load above
 * it. Apart from this, only a row writes the scroll position, to keep its own
 * content in view: a notice run closed from under the reader does
 * (NoticeRun.tsx).
 */
import { createContext, forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { observeElementRect, useVirtualizer, type Range, type Rect, type Virtualizer } from '@tanstack/react-virtual'
import { useMedia } from '../ui/primitives'

type ListVirtualizer = Virtualizer<HTMLDivElement, Element>

/** Within this many px of the end the list follows the newest content, so any
 *  scroll up stops it. */
const AT_END_PX = 1
/** Where a list that opens at its end starts: past the end, which the first
 *  scroll write clamps to the end. */
const PAST_THE_END = 1e9
/** Taller than the transcript's head (72px): rows that come in above a reader
 *  at the very top start above the top of the view, which keeps the reader's
 *  row in place as the library measures them. */
const ROW_ESTIMATE_PX = 96
/** Rows drawn below the view, in px. */
const OVERSCAN_DOWN = 400
/** Starts the key of the item after the rows that holds the inset. */
const INSET_KEY = '\u0000inset:'

/** True in the newest row while it is drawn apart from the rows near the view,
 *  only to be measured. What takes drawn rows to be next to each other, like
 *  the floating day, leaves that row out. */
export const DrawnApart = createContext(false)

export interface ChatScrollerHandle {
  /** Brings the newest content into view and follows it from then on:
   *  smoothly, unless the person asked for reduced motion. */
  toEnd: () => void
  /** Centers row `index`: smoothly when it is drawn, at once from afar.
   *  `done` runs once the scroll has settled. */
  toRow: (index: number, done?: () => void) => void
}

interface Props {
  /** The scroller's own classes: its size and scrollbar. */
  className: string
  count: number
  rowKey: (index: number) => string
  row: (index: number) => ReactNode
  /** Drawn above the rows. */
  head?: ReactNode
  /** Drawn under the rows, above `inset`. */
  end?: ReactNode
  /** Space kept under the last row, for what covers the scroller's bottom. */
  inset?: number
  /** Space between rows, in px. */
  gap?: number
  /** Where the list opens. One that opens at its start follows the newest
   *  content only once the reader has scrolled to its end, or after toEnd. */
  opensAt: 'start' | 'end'
  /** Keeps the view still: no following, and the reader's row stays put. */
  hold?: boolean
  /** Rows drawn above the view, in px. */
  overscanUp?: number
  /** Rows from the start that stay drawn, and keep what is typed in them,
   *  however far the view scrolls from them. */
  keep?: number
  /** Whether the view is at the end, on every change. */
  onAtEnd?: (atEnd: boolean) => void
  /** The rows in view. */
  onRange?: (first: number, last: number) => void
  /** Set while there are older rows to ask for. It is called when the first row
   *  is drawn, again whenever the first row changes or it is set again, and
   *  again after it resolves true (rows came in above) while the first row is
   *  still drawn: a change of the first row while it is pending asked too early. */
  onTop?: () => Promise<boolean>
  scrollerRef?: (el: HTMLDivElement | null) => void
  /** Drawn inside the scroller, before the rows. */
  children?: ReactNode
}

/** A box's border-box height in whole px, as the library measures rows,
 *  rendered in the frame it changes, before the list that pads by it paints. */
function useBoxHeight(): [(el: HTMLDivElement | null) => void, number] {
  const [height, setHeight] = useState(0)
  const observer = useRef<ResizeObserver | null>(null)
  const ref = useCallback((el: HTMLDivElement | null) => {
    observer.current?.disconnect()
    observer.current = null
    if (!el) return
    observer.current = new ResizeObserver(([entry]) => {
      const next = Math.round(entry.borderBoxSize[0].blockSize)
      flushSync(() => setHeight(next))
    })
    observer.current.observe(el)
  }, [])
  return [ref, height]
}

/** Whether the list follows the newest content: at the end and not held. The
 *  scroller's own position, not the library's: a scroll to the end written in
 *  this frame reaches the library only with its scroll event, a frame later. */
function pinned(v: ListVirtualizer): boolean {
  const threshold = v.options.scrollEndThreshold
  return threshold >= 0 && v.getTotalSize() - (v.scrollRect?.height ?? 0) - (v.scrollElement?.scrollTop ?? 0) <= threshold
}

/** The library's view observer, plus: when the view gets shorter (an Android
 *  keyboard, a smaller window), the newest content stays at the bottom if it
 *  was there. A taller view keeps it there by itself: the browser clamps the
 *  scroll. */
function observeRect(v: ListVirtualizer, cb: (rect: Rect) => void) {
  return observeElementRect(v, (rect) => {
    const keep = v.scrollRect !== null && rect.height < v.scrollRect.height && pinned(v)
    cb(rect)
    if (keep) v.scrollToEnd()
  })
}

export const ChatScroller = forwardRef<ChatScrollerHandle, Props>(function ChatScroller({
  className, count, rowKey, row, head, end, inset = 0, gap = 0, opensAt, hold = false, overscanUp = 800, keep = 0,
  onAtEnd, onRange, onTop, scrollerRef, children,
}, ref) {
  const smooth: ScrollBehavior = useMedia('(prefers-reduced-motion: reduce)') ? 'auto' : 'smooth'
  const scroller = useRef<HTMLDivElement | null>(null)
  const [reached, setReached] = useState(opensAt === 'end')
  // A mouse press on the rows (selecting text, a click) holds the view still.
  const [pressed, setPressed] = useState(false)
  const still = hold || pressed || !reached
  const [headRef, headPx] = useBoxHeight()
  const [endRef, endPx] = useBoxHeight()
  const vRef = useRef<ListVirtualizer | null>(null)
  // The end moved without an append, which the library follows (more rows and
  // a new last key): the head or the end changed height, a row came in before
  // the last row (a send still on its way stays last), or the last row came
  // back under a new key and another height (a run that took one more step).
  // The newest row stays at the bottom if it was there. Read before the list
  // takes the new options. The library keeps the end itself on a new head
  // height, except while its last scroll write waits for the scroll event, as
  // in a list's first frame.
  const pad = headPx + endPx
  const lastKey = count > 0 ? rowKey(count - 1) : null
  const repin = useRef(false)
  const was = useRef({ pad, count, lastKey })
  const appended = count > was.current.count && lastKey !== was.current.lastKey
  if (was.current.pad !== pad || (!appended && (count !== was.current.count || lastKey !== was.current.lastKey))) {
    repin.current = vRef.current !== null && pinned(vRef.current)
  }
  was.current = { pad, count, lastKey }

  const latest = useRef({ smooth, still, onAtEnd, onRange, onTop })
  latest.current = { smooth, still, onAtEnd, onRange, onTop }
  const atEnd = useRef<boolean | null>(null)
  // The library's own distance from the end, in its layout, so no frame reads
  // layout for it. getTotalSize() describes what is drawn, short by a
  // correction the library holds while a touch or a WebKit wheel owns the
  // scroll; the layout's end, like scrollOffset, is not.
  const report = useCallback(() => {
    const v = vRef.current
    if (!v) return
    const drawn = v.getTotalSize()
    const rows = v.measurementsCache
    const end = rows.length > 0 ? rows[rows.length - 1].end + v.options.paddingEnd : drawn
    const now = end - (v.scrollRect?.height ?? 0) - (v.scrollOffset ?? 0) <= AT_END_PX
    if (now === atEnd.current) return
    atEnd.current = now
    latest.current.onAtEnd?.(now)
  }, [])
  const reportFrame = useRef(0)

  const apart = useRef(-1)
  const rangeExtractor = useCallback((r: Range) => {
    let start = r.startIndex
    let last = r.endIndex
    const rows = vRef.current?.measurementsCache
    if (rows) {
      for (let px = 0; start > 0 && px < overscanUp;) px += rows[--start]?.size ?? ROW_ESTIMATE_PX
      for (let px = 0; last < r.count - 1 && px < OVERSCAN_DOWN;) px += rows[++last]?.size ?? ROW_ESTIMATE_PX
    }
    const kept = Array.from({ length: Math.min(keep, start) }, (_, i) => i)
    // The newest row is drawn wherever the view is, so it is measured as it
    // comes in and as it grows. A jump to the end then knows where the end
    // is: the library ends a glide at once when its end changes within one
    // view of it, and an end counted with a row's estimate is off by the
    // difference to the row's height.
    const newest = r.count - 2
    apart.current = newest > last ? newest : -1
    return [...kept, ...Array.from({ length: last - start + 1 }, (_, i) => start + i), ...(newest > last ? [newest] : [])]
  }, [overscanUp, keep])
  // The inset is an item of its own after the rows, which is never drawn. The
  // library follows a new inset as it follows the newest row growing: in the
  // same frame and with no scroll command, which would hold the list's
  // corrections until the command's scroll event and leave a reply that grows
  // meanwhile a frame behind. Its key changes with the last row's, so a new
  // last row still reads as an append. The library puts the rows' gap before
  // it too, which it is that much shorter for.
  const insetPx = count > 0 ? Math.max(0, inset - gap) : inset
  const insetKey = INSET_KEY + (lastKey ?? '')
  // Only the current inset item keeps a size, so one that comes back with its
  // row (a failed send dismissed) takes the inset of now. Before the list
  // builds with the new key, in this render.
  const insetWas = useRef(insetKey)
  if (insetWas.current !== insetKey) {
    vRef.current?.itemSizeCache.delete(insetWas.current)
    insetWas.current = insetKey
  }
  const insetItem = useRef({ index: count, size: insetPx })
  insetItem.current = { index: count, size: insetPx }
  const itemKey = useCallback((i: number) => (i < count ? rowKey(i) : insetKey), [rowKey, count, insetKey])
  const estimateItem = useCallback((i: number) => (i === insetItem.current.index ? insetItem.current.size : ROW_ESTIMATE_PX), [])
  const virtualizer = useVirtualizer({
    count: count + 1,
    getScrollElement: () => scroller.current,
    estimateSize: estimateItem,
    getItemKey: itemKey,
    initialOffset: opensAt === 'end' ? PAST_THE_END : 0,
    paddingStart: headPx,
    paddingEnd: endPx,
    gap,
    anchorTo: 'end',
    followOnAppend: !still,
    scrollEndThreshold: still ? -1 : AT_END_PX,
    rangeExtractor,
    observeElementRect: observeRect,
    // The library sizes the list and places the rows as it measures them, so
    // a follow to the end reads a scroll range that holds the newest row.
    directDomUpdates: true,
    directDomUpdatesMode: 'position',
    // Content that grows or goes while the list does not follow moves the end
    // without a scroll. Read in the next frame: this runs as rows are measured.
    onChange: () => {
      if (!reportFrame.current) reportFrame.current = requestAnimationFrame(() => { reportFrame.current = 0; report() })
    },
  })
  vRef.current = virtualizer
  // During a scroll (and for 150 ms after one) the library leaves a row that
  // mounts to its ResizeObserver, which reports after the follow to the end has
  // read the scroll range with the row's estimate. The newest row, sent or
  // received right after a scroll, is measured as it mounts instead.
  const measureRow = useCallback((el: HTMLDivElement | null) => {
    const newest = insetItem.current.index - 1
    if (el && virtualizer.isScrolling && Number(el.dataset.index) === newest) virtualizer.resizeItem(newest, el.offsetHeight)
    virtualizer.measureElement(el)
  }, [virtualizer])
  useEffect(() => () => {
    cancelAnimationFrame(reportFrame.current)
    reportFrame.current = 0
  }, [])
  useLayoutEffect(() => {
    if (!repin.current) return
    repin.current = false
    virtualizer.scrollToEnd()
  }, [pad, count, lastKey, virtualizer])
  // In a microtask, since React does not flush a sync re-render asked for in a
  // layout effect. A scroll command still waiting for its scroll event holds
  // the follow, so a new command to the end replaces it.
  useLayoutEffect(() => {
    queueMicrotask(() => {
      const follow = pinned(virtualizer)
      virtualizer.resizeItem(insetItem.current.index, insetItem.current.size)
      if (follow && virtualizer.getDistanceFromEnd() > AT_END_PX) virtualizer.scrollToEnd()
    })
  }, [insetPx, virtualizer])

  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const onScroll = () => {
      report()
      if (atEnd.current) setReached(true)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    return () => el.removeEventListener('scroll', onScroll)
  }, [report])

  useEffect(() => {
    if (!pressed) return
    const wasAtEnd = atEnd.current
    const release = () => {
      setPressed(false)
      // A click, or a press that selected nothing, gives the end back.
      if (wasAtEnd && document.getSelection()?.isCollapsed !== false) virtualizer.scrollToEnd()
      else report()
    }
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)
    return () => {
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
    }
  }, [pressed, virtualizer, report])

  useImperativeHandle(ref, () => ({
    toEnd: () => {
      const following = !latest.current.still
      setReached(true)
      if (!following || virtualizer.getDistanceFromEnd() > AT_END_PX) virtualizer.scrollToEnd({ behavior: latest.current.smooth })
    },
    toRow: (index, done) => {
      const drawn = index !== apart.current && virtualizer.getVirtualItems().some((it) => it.index === index)
      virtualizer.scrollToIndex(index, { align: 'center', behavior: drawn ? latest.current.smooth : 'auto', onSettled: () => done?.() })
    },
  }), [virtualizer])

  const rows = virtualizer.getVirtualItems().filter((it) => it.index < count)
  const first = virtualizer.range?.startIndex ?? -1
  const last = Math.min(virtualizer.range?.endIndex ?? -1, count - 1)
  useEffect(() => {
    if (first >= 0 && first <= last) latest.current.onRange?.(first, last)
  }, [first, last])
  const topDrawn = rows[0]?.index === 0
  const firstKey = count > 0 ? rowKey(0) : null
  const canAsk = onTop !== undefined
  // The next ask waits for a render, so topDrawn counts the rows that came in:
  // a loader may render them a task after its promise resolves.
  const [answered, setAnswered] = useState(0)
  useEffect(() => {
    if (!topDrawn || !canAsk) return
    let current = true
    latest.current.onTop?.().then((more) => { if (current && more) setAnswered((n) => n + 1) })
    return () => { current = false }
  }, [topDrawn, firstKey, canAsk, answered])
  // Rows that come in above the first row change its top: its day chip moves
  // up to an older row, or it joins the sender's rows above it. The library
  // reads a size change of a row across the top of the view as growth at its
  // bottom and keeps the scroll, so every row under it would move; this one
  // measurement is told to keep them in place instead. In a microtask, since
  // React does not flush a sync re-render asked for in a layout effect.
  const firstWas = useRef(firstKey)
  useLayoutEffect(() => {
    const was = firstWas.current
    firstWas.current = firstKey
    if (was === null || was === firstKey) return
    queueMicrotask(() => {
      const el = virtualizer.elementsCache.get(was)
      if (!(el instanceof HTMLElement) || !el.isConnected) return
      virtualizer.shouldAdjustScrollPositionOnItemSizeChange = () => true
      try {
        virtualizer.resizeItem(virtualizer.indexFromElement(el), el.offsetHeight)
      } finally {
        virtualizer.shouldAdjustScrollPositionOnItemSizeChange = undefined
      }
    })
  }, [firstKey, virtualizer])

  const setScroller = useCallback((el: HTMLDivElement | null) => {
    scroller.current = el
    scrollerRef?.(el)
  }, [scrollerRef])

  return (
    <div
      ref={setScroller}
      className={`nx-chat-scroller ${className}`}
      data-opens={opensAt}
      onPointerDown={(e) => { if (e.pointerType === 'mouse' && e.button === 0 && e.target !== e.currentTarget) setPressed(true) }}
    >
      {children}
      <div ref={virtualizer.containerRef} className="nx-chat-scroller__list">
        <div ref={headRef} className="nx-chat-scroller__head">{head}</div>
        {rows.map((it) => (
          <div key={it.key} data-index={it.index} ref={measureRow} className="nx-chat-scroller__row">
            <DrawnApart.Provider value={it.index === apart.current}>{row(it.index)}</DrawnApart.Provider>
          </div>
        ))}
        <div ref={endRef} className="nx-chat-scroller__end" style={{ bottom: inset }}>{end}</div>
      </div>
    </div>
  )
})
