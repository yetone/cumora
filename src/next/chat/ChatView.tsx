/**
 * The conversation: a floating header pill over the transcript (which opens
 * the room's panel), a find bar under it, and the composer floating at the
 * bottom. Desktop hosts it beside the chat list (desktop/DesktopApp.tsx), the
 * phone as a pushed screen (mobile/MobileApp.tsx).
 */
import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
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
import { getRoute, goBack, href, navigate, useRoute, withRoute } from '../router'
import { Avatar, AvatarStack } from '../ui/Avatar'
import { IconButton, T_QUICK, dialogOpen } from '../ui/primitives'
import { IChevronDown, IChevronLeft, IHash, IMail, IPanelRight, ISearch, IX } from '../ui/icons'
import { Composer } from './Composer'
import { MessageList, type Find } from './MessageList'
import { TALK_KINDS } from './model'
import { EditDialog } from '../panel/EditDialog'
import { RoomSheet, openRoomPanel, roomPanelShown, toggleRoomPanel } from '../panel/RightPanel'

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
  const panelShown = roomPanelShown(useRoute())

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
        onClick={phone ? openRoomPanel : toggleRoomPanel}
        aria-haspopup={phone ? 'dialog' : undefined}
        aria-expanded={phone ? undefined : panelShown}
        aria-label={t('room.title', { room: c.title })}
      >
        {glyph}
        <span className="nx-pill__text">
          <span className="nx-pill__title">{c.title}</span>
          {sub && <span className={live.length > 0 ? 'nx-pill__sub nx-shimmer' : 'nx-pill__sub'}>{sub}</span>}
        </span>
      </button>
      <div className="nx-chat__side nx-chat__side--end">
        {/* A desktop finds in the room with ⌘F (ChatView). The phone's
            details button opens its room details screen. */}
        {phone ? (
          <>
            <IconButton label={t('chat.search')} active={searching} onClick={onSearch}><ISearch /></IconButton>
            <IconButton label={t('chat.details')} onClick={() => navigate(withRoute(getRoute(), { panel: 'info' }))}>
              <IPanelRight />
            </IconButton>
          </>
        ) : (
          <IconButton label={t('chat.details')} active={panelShown} aria-expanded={panelShown} tipPlace="below" onClick={toggleRoomPanel}>
            <IPanelRight />
          </IconButton>
        )}
      </div>
      {/* Sheets are portals, so they open over everything; the settings come
          after the phone's panel so they open on top of it. A desktop's panel
          is a column of the layout (desktop/DesktopApp.tsx). */}
      {phone && <RoomSheet c={c} />}
      <EditDialog c={c} />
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
      if (e.message.authorId === getMeId() || !TALK_KINDS.has(e.message.kind)) return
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
  useEffect(() => {
    const el = composerBox.current
    if (!el) return
    const ro = new ResizeObserver(() => setComposerH(Math.ceil(el.getBoundingClientRect().height)))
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
        <Composer key={convoId} convoId={convoId} phone={phone} onSent={() => latest.current?.()} />
      </div>
    </section>
  )
}

/** No room open (a desktop): the cloud, which blinks every few seconds and
 *  jumps when poked, and how many rooms wait and how many messages are unread. */
export function ChatEmpty() {
  const t = useT()
  const list = useConversations((s) => s.list)
  const total = list.length
  // isMuted, not the raw flag: a mute that has run out silences nothing.
  const unread = useMemo(() => list.reduce((n, c) => n + (isMuted(c) ? 0 : (c.unread ?? 0)), 0), [list])
  const [pop, setPop] = useState(false)
  const [blink, setBlink] = useState(0)
  useEffect(() => {
    // Every 4 to 7 s, irregular like a real blink, and now and then twice.
    let timer = 0
    const schedule = () => {
      timer = window.setTimeout(() => {
        setBlink((n) => n + 1)
        if (Math.random() < 0.18) timer = window.setTimeout(() => { setBlink((n) => n + 1); schedule() }, 290)
        else schedule()
      }, 4000 + Math.random() * 3000)
    }
    schedule()
    return () => window.clearTimeout(timer)
  }, [])
  return (
    <section className="nx-chat nx-chat--empty">
      <div className="nx-hello">
        <div className="nx-hello__cloud">
          <button
            type="button"
            className="nx-hello__poke"
            data-pop={pop || undefined}
            aria-label={t('chat.helloCloud')}
            onClick={() => {
              if (pop) return
              setPop(true)
              setBlink((n) => n + 1)
              window.setTimeout(() => setPop(false), 760)
            }}
          >
            <img className="nx-hello__base" src="/cloud.png" alt="" width={240} height={176} draggable={false} />
            {/* Keyed by blink, so each one replays the keyframes. */}
            <img key={blink} className="nx-hello__blink" data-blink={blink > 0 || undefined} src="/cloud-blink.png" alt="" width={240} height={176} draggable={false} />
          </button>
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
