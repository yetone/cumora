import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocale, useT } from '@/lib/i18n'
import type { Message } from '@/types'
import { clock, clockRange } from '../format'
import { IChevronDown, IChevronRight } from '../ui/icons'
import { createdAt } from './model'

/** How many notices an opened line lists at first, the latest ones, and how
 *  many more each "Show more" adds above them. An outage can fail an agent
 *  hundreds of times a day, and every listed failure is a row of text. */
const PAGE = 20

/** How many notices each opened line lists past PAGE, by its first notice:
 *  like openNotices, so a line that scrolled away comes back as long as it was. */
const shownNotices = new Map<string, number>()

/** The notices (by id) of the lines the viewer opened: the transcript
 *  unmounts rows that scroll away, and a line remounts under a new key when a
 *  notice joins it, so a line stays open while any of its notices is here. */
const openNotices = new Set<string>()
/** The first notice of each line drawn open, which buildItems never joins to
 *  the notices before it: an older page then lands above the line as rows of
 *  its own, which the list keeps its anchor by, instead of inside the line
 *  the reader is in. Kept once the line closes, so the rows above it never
 *  change under the reader later. */
export const openedStarts = new Set<string>()

/** How many lines closed from under their list are setting the rows under them
 *  back where they were. Meanwhile the transcript does not follow the newest
 *  message (MessageList onLiveChange): within its reach of the end, the shrink
 *  would make it scroll to the end and move those rows again. */
let holding = 0
export const holdsRows = () => holding > 0

function markOpen(msgs: Message[], open: boolean) {
  if (open) openedStarts.add(msgs[0].id)
  for (const m of msgs) {
    if (open) openNotices.add(m.id)
    else openNotices.delete(m.id)
  }
}

/** Notices that repeat, joined by buildItems, as one line: `who` says what
 *  happened and how often, then when (one time, or the range) and why. A
 *  click opens the latest PAGE notices at their times (`detail`), with a
 *  control above them for older ones and one under them that closes the line
 *  again. */
export function NoticeRun({ msgs, className, who, why, detail }: {
  msgs: Message[]
  className?: string
  who: ReactNode
  why?: string
  detail: (m: Message, i: number) => ReactNode
}) {
  const locale = useLocale()
  const t = useT()
  const [open, setOpen] = useState(() => msgs.some((m) => openNotices.has(m.id)))
  const [shown, setShown] = useState(() => shownNotices.get(msgs[0].id) ?? PAGE)
  const row = useRef<HTMLDivElement>(null)
  const pill = useRef<HTMLButtonElement>(null)
  /** Where the row ended on screen when the control under the list closed it. */
  const closedAt = useRef<number | null>(null)
  // Closed from its end, a long list shrinks mostly above the view, and the
  // rows under it would all move up under the reader. So the row is made to
  // end where it did, its pill just above the reader. Virtuoso hears of the
  // shrink from a ResizeObserver a frame late; this row's observer, made after
  // Virtuoso's, hears after it and sets the scroll before that frame is
  // painted, then once more in the next frame, after Virtuoso has drawn the
  // rows that scroll shows. One read on a click, not one per animation frame.
  useLayoutEffect(() => {
    const el = row.current
    const at = closedAt.current
    closedAt.current = null
    const scroller = el?.closest('[data-virtuoso-scroller]')
    if (open || at === null || !el || !scroller) return
    const settle = () => { scroller.scrollTop += el.getBoundingClientRect().bottom - at }
    let frame = 0
    let held = true
    holding++
    const release = () => {
      if (held) holding--
      held = false
    }
    const ro = new ResizeObserver(() => {
      ro.disconnect()
      settle()
      frame = requestAnimationFrame(() => {
        settle()
        // Held one frame more: Virtuoso measures the rows the new scroll drew
        // in the frame after this one, and its height change asks for the follow.
        frame = requestAnimationFrame(() => { frame = requestAnimationFrame(release) })
      })
    })
    ro.observe(el)
    return () => {
      ro.disconnect()
      cancelAnimationFrame(frame)
      release()
    }
  }, [open])
  // After the commit, not during a render: a page that could join the line
  // arrives over the network later, and React runs pending effects before it
  // renders that page.
  useEffect(() => markOpen(msgs, open), [msgs, open])
  // Only a click plays the entrance; a line that comes back open is drawn at once.
  const [clicked, setClicked] = useState(false)
  const n = msgs.length
  const first = createdAt(msgs[0])
  const last = createdAt(msgs[n - 1])
  const toggle = () => {
    // Opened again, a line starts from the latest PAGE.
    if (open) {
      shownNotices.delete(msgs[0].id)
      setShown(PAGE)
    }
    setOpen(!open)
    setClicked(true)
  }
  const from = Math.max(0, n - shown)
  const showMore = () => {
    const next = n - from + PAGE
    shownNotices.set(msgs[0].id, next)
    setShown(next)
    // The last page takes this control away; the pill just above the list keeps the focus.
    if (from <= PAGE) pill.current?.focus({ preventScroll: true })
  }
  return (
    <div ref={row} id={`m-${msgs[0].id}`} className={className ? `nx-line nx-run ${className}` : 'nx-line nx-run'}>
      {/* Two halves, who and when-and-why, which wrap apart where one line is too narrow (chat.css). */}
      <button ref={pill} type="button" className="nx-run__pill" aria-expanded={open} onClick={toggle}>
        <span className="nx-run__who">{who}</span>
        <span className="nx-run__when">
          <span className="nx-mono">{n === 1 ? clock(first, locale) : clockRange(first, last, locale)}</span>
          {why && <span className="nx-run__why">{why}</span>}
          <IChevronRight className="nx-run__chev" />
        </span>
      </button>
      {open && from > 0 && (
        <button type="button" className="nx-run__action" onClick={showMore}>
          {t('msg.runMore', { n: Math.min(PAGE, from) })}
        </button>
      )}
      {open && (
        <ol className="nx-run__list" data-fresh={clicked || undefined}>
          {msgs.slice(from).map((m, i) => (
            <li key={m.id}>
              <span className="nx-mono">{clock(createdAt(m), locale)}</span>
              {detail(m, from + i)}
            </li>
          ))}
        </ol>
      )}
      {open && (
        <button type="button" className="nx-run__action" onClick={() => {
          closedAt.current = row.current?.getBoundingClientRect().bottom ?? null
          // This control goes with the list; the pill, which opens it again, keeps the focus.
          pill.current?.focus({ preventScroll: true })
          toggle()
        }}>
          {t('msg.runCollapse')}
          <IChevronDown className="nx-run__up" />
        </button>
      )}
    </div>
  )
}
