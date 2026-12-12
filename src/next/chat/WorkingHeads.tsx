/**
 * Who is at work in the room sits on the composer bar: every agent or person
 * whom the room shows as typing gets a head that pops up on the bar's top edge
 * when they start and shrinks away when they stop. The heads float out of the
 * flow, so the transcript keeps no row for them and never moves, however many
 * are at work: past the cap the rest share one "+N" head. A mouse hovering a
 * head names it with how long it has been at work; a click on the heads (a tap
 * on touch) lists everyone at work, and a row there opens that one's info.
 */
import { memo, useEffect, useState } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useShallow } from 'zustand/react/shallow'
import { useT } from '@/lib/i18n'
import { useMe } from '@/stores/auth'
import { useMessages } from '@/stores/messages'
import { useParticipants } from '@/stores/participants'
import type { Participant } from '@/types'
import { elapsed } from '../format'
import { useNow } from '../hooks'
import { getRoute, navigate, withRoute } from '../router'
import { Avatar } from '../ui/Avatar'
import { Menu, T_FAST, useCoarse, useMenu } from '../ui/primitives'
import { nameOf, typingLine } from './Sidebar'

/** When each head first showed, per room. It keeps the heads in the order
 *  they came (the store moves someone to the end of the typing list on every
 *  ping) and times them. */
const firstSeen = new Map<string, Map<string, number>>()

// Someone who stops typing is forgotten at once, so their next turn counts
// from zero and joins the end of the row, even in a room that was not on screen.
useMessages.subscribe((s, prev) => {
  if (s.typing === prev.typing) return
  for (const [convoId, seen] of firstSeen) {
    const typing = s.typing[convoId] ?? []
    for (const id of seen.keys()) if (!typing.includes(id)) seen.delete(id)
  }
})

// The heads sit in front of the bar, so they pop up from their base.
const SHOWN = { scale: 1, opacity: 1 }
const GONE = { scale: 0.6, opacity: 0 }
const BASE = { originY: 1 }

const Head = memo(function Head({ p, name, x, size, since }: { p: Participant; name: string; x: number; size: number; since: number }) {
  const [hover, setHover] = useState(false)
  const now = useNow(hover)
  return (
    <motion.span
      className="nx-heads__head"
      style={BASE}
      initial={{ x, ...GONE }}
      animate={{ x, ...SHOWN }}
      exit={GONE}
      transition={T_FAST}
      onPointerEnter={(e) => { if (e.pointerType === 'mouse') setHover(true) }}
      onPointerLeave={() => setHover(false)}
    >
      {/* Heads further right bob later, so the row never moves in step. */}
      <span className="nx-heads__bob" style={{ animationDelay: `${-x / 150}s` }}>
        <Avatar p={p} size={size} />
      </span>
      {hover && <span className="nx-tooltip nx-heads__tag">{name}<span className="nx-mono">{elapsed(now - since)}</span></span>}
    </motion.span>
  )
})

/** Rows mount only while the list is open, so their clock ticks only then. */
function WorkingRow({ p, name, since, onClose }: { p: Participant; name: string; since: number; onClose: () => void }) {
  const now = useNow()
  return (
    <button
      type="button"
      className="nx-person"
      onClick={() => {
        onClose()
        navigate(withRoute(getRoute(), { peek: { kind: 'agent', id: p.id }, threadId: null }))
      }}
    >
      <Avatar p={p} size={28} presence />
      <span className="nx-person__text">
        <b>{name}</b>
        <span className="nx-mono">{elapsed(now - since)}</span>
      </span>
    </button>
  )
}

export function WorkingHeads({ convoId, phone }: { convoId: string; phone: boolean }) {
  const t = useT()
  const me = useMe()
  const coarse = useCoarse()
  const cap = phone ? 6 : 9
  const menu = useMenu()
  // Sorted and joined, so a ping that only reorders the typing list renders nothing.
  const ids = useMessages((s) => (s.typing[convoId] ?? []).filter((id) => id !== me).sort().join(','))
  const ps = useParticipants(useShallow((s) => (ids ? ids.split(',') : [])
    .map((id) => s.byId[id])
    .filter((p): p is Participant => !!p)))

  const seen = firstSeen.get(convoId) ?? new Map<string, number>()
  firstSeen.set(convoId, seen)
  const now = Date.now()
  for (const p of ps) if (!seen.has(p.id)) seen.set(p.id, now)
  const at = (id: string) => seen.get(id) ?? now
  const workers = [...ps].sort((a, b) => at(a.id) - at(b.id))
  // Prefer the server's status clock: it survives a reload mid-turn.
  const sinceOf = (p: Participant) => Math.min(
    at(p.id),
    p.statusUpdatedAt && (p.status === 'working' || p.status === 'thinking') ? new Date(p.statusUpdatedAt).getTime() : Infinity,
  )

  const { close } = menu
  useEffect(() => { if (workers.length === 0) close() }, [workers.length, close])

  const size = coarse ? 32 : 28
  const step = size + (coarse ? 4 : 6)
  const shown = workers.length > cap ? workers.slice(0, cap - 1) : workers
  const rest = workers.length - shown.length
  const label = workers.length > 0 ? typingLine(t, workers.map((p) => nameOf(t, p))) : ''

  return (
    <>
      {/* Read out as people start and stop, as the classic typing line was. */}
      <span className="nx-sr" aria-live="polite">{label}</span>
      {/* Heads already up when the room opens stay put, like the messages; later ones pop up. */}
      <AnimatePresence initial={false}>
        {workers.length > 0 && (
          <motion.button
            key="heads"
            type="button"
            className="nx-heads"
            style={{ ...BASE, width: (Math.min(workers.length, cap) - 1) * step + size, height: size }}
            initial={GONE}
            animate={SHOWN}
            exit={GONE}
            transition={T_FAST}
            aria-label={label}
            aria-haspopup="menu"
            onClick={(e) => {
              // The bar sits at the bottom of the screen, so the list opens above the heads.
              const r = e.currentTarget.getBoundingClientRect()
              menu.openAt({ x: r.left, y: r.top, align: 'start' })
            }}
          >
            <AnimatePresence initial={false}>
              {shown.map((p, i) => (
                <Head key={p.id} p={p} name={nameOf(t, p)} x={i * step} size={size} since={sinceOf(p)} />
              ))}
              {rest > 0 && (
                <motion.span
                  key="rest"
                  className="nx-heads__head"
                  style={BASE}
                  initial={{ x: shown.length * step, ...GONE }}
                  animate={{ x: shown.length * step, ...SHOWN }}
                  exit={GONE}
                  transition={T_FAST}
                >
                  <span className="nx-heads__more nx-mono" style={{ width: size, height: size }}>+{rest}</span>
                </motion.span>
              )}
            </AnimatePresence>
          </motion.button>
        )}
      </AnimatePresence>
      <Menu
        open={menu.open}
        anchor={menu.anchor}
        onClose={close}
        entries={[]}
        header={(
          <div className="nx-heads__list nx-scroll">
            <div className="nx-menu__label">{t('chat.workingNow')}</div>
            {workers.map((p) => <WorkingRow key={p.id} p={p} name={nameOf(t, p)} since={sinceOf(p)} onClose={close} />)}
          </div>
        )}
      />
    </>
  )
}
