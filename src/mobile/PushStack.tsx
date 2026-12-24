/**
 * A phone screen with another one pushed over it, as a room over the chat
 * list. The one on top slides in from the right while the one under it moves
 * aside, and a swipe to the right drags it away again.
 *
 * The slides are CSS transitions (`.nx-push__*` in styles/shell.css), which
 * the compositor runs by itself. The screen on top mounts and measures while
 * it slides in, which can hold the page's thread for several frames, and a
 * slide moved from that thread, as framer-motion's `x` is, stops meanwhile.
 */
import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { AnimatePresence, usePresence } from 'framer-motion'
import { afterFrame } from '@/app/hooks'
import { INERT } from '@/app/ui/primitives'
import { bindSwipeBack } from './useSwipeBack'

interface PushedProps {
  className: string
  still: boolean
  split: boolean
  onBack: () => void
  children: ReactNode
}

function Pushed({ className, still, split, onBack, children }: PushedProps) {
  const box = useRef<HTMLDivElement>(null)
  const [present, remove] = usePresence()
  const back = useRef(onBack)
  back.current = onBack

  useEffect(() => {
    const over = box.current
    const under = over?.previousElementSibling as HTMLElement | null | undefined
    if (split || !over || !under) return
    return bindSwipeBack(over, {
      follow: (dx) => {
        over.style.transition = under.style.transition = 'none'
        over.style.transform = `translateX(${dx}px)`
        under.style.transform = `translateX(calc((${dx}px - 100%) * var(--nx-push-aside)))`
      },
      letGo: (leaves) => {
        rest(over, under)
        if (!leaves) return
        over.dataset.away = ''
        afterFrame(() => back.current())
      },
    })
  }, [split])

  // The screen slides from wherever it is now: off the edge when it has just
  // mounted, under the finger after a swipe, part-way when Back comes early.
  // It runs on every render: a swipe back that leads to another screen of the
  // same stack, as from room to room, brings that one in.
  const entered = useRef(still)
  useLayoutEffect(() => {
    const over = box.current
    if (!over) return
    if (present) {
      if (!entered.current) {
        // A transition starts from a style the browser has resolved. Reading
        // the opacity resolves it without a layout of the whole new screen.
        over.dataset.away = ''
        void getComputedStyle(over).opacity
      }
      entered.current = true
      delete over.dataset.away
      return
    }
    rest(over, over.previousElementSibling as HTMLElement)
    over.dataset.away = ''
    let current = true
    void Promise.allSettled(over.getAnimations().map((a) => a.finished)).then(() => { if (current) remove() })
    return () => { current = false }
  })

  return <div ref={box} className={className} data-split={split || undefined}>{children}</div>
}

/** Hands both screens back from the finger to the stylesheet. */
function rest(over: HTMLElement, under: HTMLElement): void {
  over.removeAttribute('style')
  under.removeAttribute('style')
}

export function PushStack({ base, top, onBack, look = 'nx-phone', initial = true, split = false }: {
  /** The screen underneath. It is inert while another covers it. */
  base: ReactNode
  /** The screen on top, or nothing. */
  top: ReactNode
  /** Leaves the screen on top. */
  onBack: () => void
  /** Prefix of the two screens' own classes, `<look>__base` and `<look>__pushed`. */
  look?: string
  /** False when a screen that is on top from the start is simply there. */
  initial?: boolean
  /** A split screen: the screen on top lies beside the other one, which stays
   *  live, and takes no slide and no swipe. The same two elements hold the
   *  screens either way, so a screen that folds or unfolds remounts neither. */
  split?: boolean
}) {
  const open = Boolean(top)
  const mounted = useRef(false)
  useEffect(() => { mounted.current = true }, [])
  return (
    <>
      <div className={`nx-push__under ${look}__base`} data-split={split || undefined} {...(open && !split ? INERT : {})}>{base}</div>
      <AnimatePresence>
        {open && <Pushed key="top" className={`nx-push__over ${look}__pushed`} still={!initial && !mounted.current} split={split} onBack={onBack}>{top}</Pushed>}
      </AnimatePresence>
    </>
  )
}
