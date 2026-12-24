/**
 * iOS Mail-style swipe-to-action row.
 *
 * The child row drags horizontally; action buttons sit behind, revealed
 * as the user drags left. Behavioral model copied from UIKit's
 * UITableViewRowAction:
 *
 *   - drag left within constraints (right edge anchored at 0, left
 *     edge at `-REVEAL_WIDTH × actions.length`)
 *   - release past 40% of full reveal → snap to fully-open
 *   - release before threshold → spring back to closed
 *   - tap any visible action → fire its handler, then close
 *   - tap on the row body while open → just close (UIKit convention)
 *   - tick haptic when crossing the open / close threshold during drag
 *
 * Coexistence: framer-motion's drag uses pointer events. The child
 * can keep using touch / onClick handlers — drag wins when motion
 * exceeds ~3px before release, click wins on a still tap.
 */
import { animate, motion, useMotionValue } from 'framer-motion'
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { selectionHaptic, tapHaptic } from '@/lib/native'

const ACTION_WIDTH = 84
/** What stays of a row whose actions show, to tap or drag it shut. */
const ROW_REST = 44
const COMMIT_FRACTION = 0.4

export interface SwipeAction {
  /** Short label shown under the icon — keep to 4-6 chars
   *  ("Pin", "Mute", "Read", "Leave"). */
  label: string
  /** Optional icon node (16-22px). Defaults to no icon. */
  icon?: ReactNode
  /** Background color for the action tile. Use coral for
   *  destructive, gold for "Pin", blue for "Read", etc. */
  background?: string
  /** Text / icon color. Defaults to white. */
  color?: string
  onClick: () => void
}

export interface SwipeableRowProps {
  actions: SwipeAction[]
  children: ReactNode
  /** Mirror class on the underlying wrapper if you need to tweak the
   *  rest-state container styling. */
  className?: string
}

export function SwipeableRow({ actions, children, className }: SwipeableRowProps) {
  const x = useMotionValue(0)
  const open = useRef(false)
  const lastTickedOpen = useRef(false)
  const [revealed, setRevealed] = useState(false)
  // The row's width, read when a finger lands on it: a row too narrow for its
  // actions (the chat list beside a room on a split screen) gets narrower ones.
  const [room, setRoom] = useState(Number.POSITIVE_INFINITY)
  const fits = ACTION_WIDTH * actions.length <= room
  const actionWidth = fits ? ACTION_WIDTH : Math.floor((room - ROW_REST) / actions.length)
  const fullReveal = -actionWidth * actions.length

  // Spring back to closed whenever the action list changes (e.g. an
  // action was tapped and the parent reconciled).
  useEffect(() => {
    return () => {
      open.current = false
    }
  }, [])

  const snapClosed = () => {
    open.current = false
    setRevealed(false)
    animate(x, 0, { type: 'spring', stiffness: 380, damping: 36, mass: 0.8 })
  }

  const snapOpen = () => {
    open.current = true
    setRevealed(true)
    animate(x, fullReveal, { type: 'spring', stiffness: 380, damping: 36, mass: 0.8 })
  }

  // An open row holds the offset of the width it had: a screen that folds or unfolds closes it.
  useEffect(() => {
    if (!revealed) return
    const close = () => {
      open.current = false
      setRevealed(false)
      // jump also stops the spring of a row just let go. set leaves it running, and the row opens again.
      x.jump(0)
    }
    window.addEventListener('resize', close)
    return () => window.removeEventListener('resize', close)
  }, [revealed, x])

  return (
    <div className={className ? `nx-swiperow ${className}` : 'nx-swiperow'} onPointerDownCapture={(e) => setRoom(e.currentTarget.offsetWidth)}>
      {/* Action tiles — rendered first so they're underneath; the
          row drags over them. They sit flush to the right edge of
          the container and consume the area uncovered as the row
          slides left. */}
      <div
        className="nx-swiperow__actions"
        style={{ width: -fullReveal }}
        aria-hidden={!revealed}
      >
        {actions.map((a, i) => {
          const tileStyle: CSSProperties = {
            width: actionWidth,
            background: a.background ?? 'var(--muted-foreground)',
            color: a.color ?? '#FFFFFF',
          }
          return (
            <button
              type="button"
              key={i}
              tabIndex={revealed ? 0 : -1}
              onClick={() => {
                void tapHaptic()
                a.onClick()
                snapClosed()
              }}
              className="nx-swiperow__action"
              style={tileStyle}
            >
              {a.icon && <span className="nx-swiperow__icon">{a.icon}</span>}
              <span>{a.label}</span>
            </button>
          )
        })}
      </div>

      {/* The draggable foreground — the row content. `style.x` is
          the same MV we animate on snap, so spring snaps are
          continuous with the user's drag. */}
      <motion.div
        drag="x"
        // Right edge clamped at 0 (no swiping past closed); left edge
        // clamped at `fullReveal` (no overshoot past the action set).
        dragConstraints={{ left: fullReveal, right: 0 }}
        dragElastic={0.06}
        dragMomentum={false}
        style={{ x }}
        onDrag={(_, info) => {
          // Tick haptic the moment the drag crosses the commit
          // threshold in either direction — same feel as iOS Mail's
          // bzzt when a swipe-action becomes "armed".
          const past = info.offset.x < fullReveal * COMMIT_FRACTION
          if (past !== lastTickedOpen.current) {
            lastTickedOpen.current = past
            void selectionHaptic()
          }
        }}
        onDragEnd={(_, info) => {
          if (info.offset.x < fullReveal * COMMIT_FRACTION) snapOpen()
          else snapClosed()
        }}
        className="nx-swiperow__row"
      >
        {children}
        {/* Tap-shield: when the row is revealed, this overlay
            absorbs taps/touches so they close the row instead of
            triggering the child's onTap (which would, e.g., open
            the conversation). pointer-events disabled when closed
            so normal interactions pass through. */}
        {revealed && (
          <div
            className="nx-swiperow__shield"
            onPointerDownCapture={(e) => {
              e.stopPropagation()
              snapClosed()
            }}
          />
        )}
      </motion.div>
    </div>
  )
}
