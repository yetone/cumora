/**
 * The conversation: a floating header pill over the transcript (which opens
 * the room's panel), a find bar under it, and the composer floating at the
 * bottom. Desktop hosts it beside the chat list (chat/ChatsLayout.tsx), the
 * phone as a pushed screen, or beside the list on a split screen
 * (PhoneShell.tsx).
 */
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { flushSync } from 'react-dom'
import { useShallow } from 'zustand/react/shallow'
import { ws } from '@/api/client'
import { isMuted } from '@/lib/conversationRow'
import { isImeComposing } from '@/lib/keyboard'
import { isMac } from '@/lib/runtime'
import { useT } from '@/lib/i18n'
import { getMeId, useMe } from '@/stores/auth'
import { useConversations } from '@/stores/conversations'
import { useMessages } from '@/stores/messages'
import { useParticipants } from '@/stores/participants'
import type { Conversation, Participant } from '@/types'
import { haptic } from '../haptics'
import { useSocketOpen } from '../hooks'
import { goBack, href } from '../router'
import { useUnreadTotal } from '../shellState'
import { useListedRooms } from './Sidebar'
import { Avatar, AvatarStack } from '../ui/Avatar'
import { Mascot, type MascotMood } from '../ui/Mascot'
import { IconButton, T_QUICK, dialogOpen } from '../ui/primitives'
import { IChevronDown, IChevronLeft, IHash, IMail, IPanelRight, ISearch, IX } from '../ui/icons'
import { Composer } from './Composer'
import { MessageList, type Find } from './MessageList'
import { hiddenFromTranscript, TALK_KINDS } from './model'
import { RoomSheet, openRoomSheet, toggleRoomPanel, useRoomPanelShown } from '../panel/RightPanel'

/** Agents of a room, live ones first. "Live" = typing in this room, or the
 *  server says working/thinking (status is global, typing is per room). */
function useRoomAgents(c: Conversation): { agents: Participant[]; live: Participant[] } {
  const typing = useMessages((s) => s.typing[c.id])
  // Comma-joined so the selector returns a primitive and stays stable.
  const streamers = useMessages((s) => Object.values(s.streaming).filter((x) => x.conversationId === c.id).map((x) => x.authorId).join(','))
  const agents = useParticipants(useShallow((s) => c.members
    .map((id) => s.byId[id])
    .filter((p): p is Participant => !!p && p.kind === 'agent' && !p.departedAt)))
  return useMemo(() => {
    const typers = new Set([...(typing ?? []), ...(streamers ? streamers.split(',') : [])])
    const live = agents.filter((p) => typers.has(p.id) || p.status === 'working' || p.status === 'thinking')
    live.sort((a, b) => Number(typers.has(b.id)) - Number(typers.has(a.id)))
    return { agents, live }
  }, [agents, typing, streamers])
}

/** What the pill says under the room's name: who is at work, else who is in
 *  it (its agents, then "+ you" or "+ N humans") and its project. A 1:1 says
 *  who the other one is. */
function useSubtitle(c: Conversation, agents: Participant[], live: Participant[], peer: Participant | undefined): string {
  const t = useT()
  const humans = useParticipants((s) => c.members.filter((id) => s.byId[id]?.kind === 'human').length)
  if (live.length === 1) return t('chat.oneWorking', { name: live[0].name })
  if (live.length > 1) return t('chat.manyWorking', { n: live.length })
  if (c.kind === 'direct') return peer?.role ?? (peer?.kind === 'human' ? t('convo.roleHuman') : '')
  const people = humans === 1 ? t('chat.plusYou') : humans > 1 ? t('chat.humansCount', { n: humans }) : null
  return [agents.map((p) => p.name).join(', ') || null, people, c.projectName].filter(Boolean).join(' · ')
}

function ChatHeader({ c, phone, onSearch, searching }: {
  c: Conversation
  phone: boolean
  onSearch: () => void
  searching: boolean
}) {
  const t = useT()
  const me = useMe()
  const { agents, live } = useRoomAgents(c)
  const peer = useParticipants((s) => (c.kind === 'direct' ? s.byId[c.members.find((m) => m !== me) ?? ''] : undefined))
  const sub = useSubtitle(c, agents, live, peer)
  const panelShown = useRoomPanelShown()

  const glyph = c.kind === 'direct' && peer
    ? <Avatar p={peer} size={24} presence />
    : c.kind === 'email'
      ? <span className="nx-pill__icon"><IMail /></span>
      : agents.length > 0
        ? <AvatarStack ps={agents} size={22} max={3} />
        : <span className="nx-pill__icon"><IHash /></span>

  return (
    <header className="nx-chat__head">
      <div className="nx-chat__side">
        {phone && <IconButton label={t('mpinfo.back')} onClick={() => goBack(href({ section: 'chats' }))}><IChevronLeft /></IconButton>}
      </div>
      <button
        type="button"
        className="nx-pill"
        onClick={phone ? openRoomSheet : toggleRoomPanel}
        aria-haspopup={phone ? 'dialog' : undefined}
        aria-expanded={phone ? undefined : panelShown}
        aria-label={t('panel.roomDetails', { room: c.title })}
      >
        {glyph}
        <span className="nx-pill__text">
          <span className="nx-pill__title">{c.title}</span>
          {sub && <span className={live.length > 0 ? 'nx-pill__sub nx-shimmer' : 'nx-pill__sub'}>{sub}</span>}
        </span>
      </button>
      <div className="nx-chat__side nx-chat__side--end">
        {/* A desktop finds in the room with ⌘F (ChatView). */}
        {phone ? (
          <>
            <IconButton label={t('chat.search')} active={searching} onClick={onSearch}><ISearch /></IconButton>
            <IconButton label={t('chat.details')} aria-haspopup="dialog" onClick={openRoomSheet}><IPanelRight /></IconButton>
          </>
        ) : (
          <IconButton label={t('chat.details')} active={panelShown} aria-expanded={panelShown} tipPlace="below" onClick={toggleRoomPanel}>
            <IPanelRight />
          </IconButton>
        )}
      </div>
      {/* Sheets are portals, so they open over everything. A desktop's panel
          is a column of the layout (chat/ChatsLayout.tsx). */}
      {phone && <RoomSheet c={c} />}
    </header>
  )
}

/** Find-in-room bar under the header, like a browser's find bar. The newest
 *  hit comes first; Enter and ↑ go to an older one, Shift+Enter and ↓ to a
 *  newer one, Esc closes. */
function SearchBar({ input, q, setQ, index, setIndex, count, onClose }: {
  input: RefObject<HTMLInputElement>
  q: string
  setQ: (v: string) => void
  index: number
  setIndex: (fn: (i: number) => number) => void
  count: number
  onClose: () => void
}) {
  const t = useT()
  useEffect(() => { requestAnimationFrame(() => input.current?.focus()) }, [])
  const older = () => setIndex((i) => (count ? (i + 1) % count : 0))
  const newer = () => setIndex((i) => (count ? (i - 1 + count) % count : 0))
  return (
    <motion.div className="nx-find" initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }} transition={T_QUICK}>
      <ISearch aria-hidden />
      <input
        ref={input}
        value={q}
        onChange={(e) => { setQ(e.target.value); setIndex(() => 0) }}
        onKeyDown={(e) => {
          if (isImeComposing(e)) return
          if (e.key === 'Escape') { e.preventDefault(); onClose() }
          if (e.key === 'Enter') { e.preventDefault(); if (e.shiftKey) newer(); else older() }
          if (e.key === 'ArrowUp') { e.preventDefault(); older() }
          if (e.key === 'ArrowDown') { e.preventDefault(); newer() }
        }}
        placeholder={t('chat.searchPlaceholder')}
        aria-label={t('chat.search')}
        enterKeyHint="search"
      />
      <span className="nx-find__count nx-mono" aria-live="polite">{q.trim() ? (count ? `${index + 1}/${count}` : t('chat.searchNoMatch')) : ''}</span>
      <IconButton small label={t('chat.searchOlder')} disabled={!count} onClick={older}><IChevronDown style={{ transform: 'rotate(180deg)' }} /></IconButton>
      <IconButton small label={t('chat.searchNewer')} disabled={!count} onClick={newer}><IChevronDown /></IconButton>
      <IconButton small label={t('common.close')} onClick={onClose}><IX /></IconButton>
    </motion.div>
  )
}

// Agents often answer in several rows at once; one buzz covers them.
const RECEIVED_GAP = 2000

/** Someone else's message arriving in the room on screen buzzes, unless the
 *  room is muted. It listens to the live `message.new` event, not the store,
 *  because opening the room and catching up after a reconnect add rows to the
 *  store too. */
function useReceivedHaptic(convoId: string): void {
  useEffect(() => {
    let last = -Infinity
    return ws.on((e) => {
      if (e.type !== 'message.new' || e.conversationId !== convoId) return
      if (e.message.authorId === getMeId() || !TALK_KINDS.has(e.message.kind) || hiddenFromTranscript(e.message)) return
      const c = useConversations.getState().list.find((x) => x.id === convoId)
      if (!c || isMuted(c)) return
      if (document.visibilityState !== 'visible' || performance.now() - last < RECEIVED_GAP) return
      last = performance.now()
      haptic('received')
    })
  }, [convoId])
}

export function ChatView({ convoId, phone = false }: { convoId: string; phone?: boolean }) {
  const c = useConversations((s) => s.list.find((x) => x.id === convoId))
  useReceivedHaptic(convoId)
  // The transcript pads by the whole floating composer region (its padding
  // and the bottom safe area included), so the newest row clears the bar.
  const [composerH, setComposerH] = useState(80)
  const composerBox = useRef<HTMLDivElement>(null)
  const measureComposer = () => {
    const el = composerBox.current
    if (el) setComposerH(Math.ceil(el.getBoundingClientRect().height))
  }
  useEffect(() => {
    const el = composerBox.current
    if (!el) return
    // Rendered inside the observer's callback, so the transcript keeps its
    // newest row above the bar in the frame the bar changes size.
    const ro = new ResizeObserver(() => flushSync(measureComposer))
    // border-box: the keyboard and the bottom safe area change only the
    // region's padding, which the default content box never reports.
    ro.observe(el, { box: 'border-box' })
    return () => ro.disconnect()
    // Until the room is in the store the section renders without a composer.
  }, [c === undefined])
  // Find state is per visit to a room, like a browser's find bar.
  const [searching, setSearching] = useState(false)
  const [q, setQ] = useState('')
  const [index, setIndex] = useState(0)
  const [count, setCount] = useState(0)
  useEffect(() => { setSearching(false); setQ(''); setIndex(0) }, [convoId])
  const findInput = useRef<HTMLInputElement>(null)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A Mac's Ctrl+F moves the caret forward in a text field.
      if (!(isMac ? e.metaKey : e.ctrlKey) || e.shiftKey || e.altKey) return
      // KeyF as well, for input sources whose F key types another letter (ㄹ).
      if (e.key.toLowerCase() !== 'f' && e.code !== 'KeyF') return
      if (dialogOpen()) return
      e.preventDefault()
      setSearching(true)
      findInput.current?.focus()
      findInput.current?.select()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  const find =useMemo<Find | undefined>(() => (searching ? { q, index, onCount: setCount } : undefined), [searching, q, index])
  const latest = useRef<(() => void) | null>(null)
  if (!c) return <section className="nx-chat" data-phone={phone || undefined} />
  return (
    <section className="nx-chat" aria-label={c.title} data-direct={c.kind === 'direct' || undefined} data-phone={phone || undefined}>
      <ChatHeader c={c} phone={phone} searching={searching} onSearch={() => setSearching((v) => !v)} />
      <AnimatePresence>
        {searching && (
          <SearchBar input={findInput} q={q} setQ={setQ} index={index} setIndex={setIndex} count={count} onClose={() => { setSearching(false); setQ('') }} />
        )}
      </AnimatePresence>
      <MessageList key={convoId} convoId={convoId} bottomInset={composerH + 8} find={find} phone={phone} latest={latest} />
      <div ref={composerBox} className="nx-chat__composer">
        {/* A send empties the box, so its new height goes to the transcript in the
            render that adds the sent row. From the observer it would come a frame
            later, as a second change of the end, which cuts the jump to the end short. */}
        <Composer key={convoId} convoId={convoId} phone={phone} onSent={() => { measureComposer(); latest.current?.() }} />
      </div>
    </section>
  )
}

/** No room open (a desktop): the mascot, which follows the pointer and jumps
 *  when poked, and how many rooms wait and how many messages are unread. It
 *  sleeps while the socket is closed and sparkles when every room is read. */
export function ChatEmpty() {
  const t = useT()
  // The same rooms and count as the chat list and the Chats badge.
  const total = useListedRooms().length
  const unread = useUnreadTotal()
  const online = useSocketOpen()
  const [jump, setJump] = useState(false)
  const [cheer, setCheer] = useState(false)
  const poke = useRef<HTMLButtonElement>(null)
  const face = useRef<SVGGElement>(null)
  const box = useRef<DOMRect | null>(null)
  const mood: MascotMood = cheer ? 'happy' : !online ? 'sleep' : total > 0 && unread === 0 ? 'happy' : 'idle'
  const look = (e: ReactPointerEvent) => {
    const b = box.current
    if (!b || !face.current || e.pointerType === 'touch' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const x = Math.max(-8, Math.min(8, (e.clientX - (b.left + b.width / 2)) / 12))
    const y = Math.max(-5, Math.min(5, (e.clientY - (b.top + b.height / 2)) / 16))
    face.current.style.transform = `translate(${x}px, ${y}px)`
  }
  return (
    <section
      className="nx-chat nx-chat--empty"
      onPointerEnter={() => { box.current = poke.current?.getBoundingClientRect() ?? null }}
      onPointerMove={look}
      onPointerLeave={() => { box.current = null; if (face.current) face.current.style.transform = '' }}
    >
      <div className="nx-hello">
        <div className="nx-hello__stage" data-jump={jump || undefined}>
          <div className="nx-hello__ground"><span /></div>
          <div className="nx-hello__bob">
            <button
              ref={poke}
              type="button"
              className="nx-hello__poke"
              aria-label={t('chat.helloCloud')}
              onClick={() => {
                if (jump) return
                setJump(true)
                setCheer(true)
                window.setTimeout(() => setJump(false), 760)
                window.setTimeout(() => setCheer(false), 1100)
              }}
            >
              <Mascot mood={mood} height={184} faceRef={face} />
            </button>
          </div>
        </div>
        <h2>{t('chat.emptyTitle')}</h2>
        <p>{t('chat.emptySub')}</p>
        {total > 0 && (
          <p className="nx-hello__counts">
            {t(total === 1 ? 'chat.roomWaiting' : 'chat.roomsWaiting', { n: total })}
            {unread > 0 && <> · <b data-tone="unread">{t('chat.unreadCount', { n: unread })}</b></>}
          </p>
        )}
      </div>
    </section>
  )
}
