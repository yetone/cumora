/**
 * Transcript. Rendering budget rules:
 *  - ChatScroller mounts only what is near the viewport and keeps the scroll;
 *    rows are memoized on the message object, which the store replaces only
 *    when that message changes.
 *  - A streaming reply is the row its final message takes over, and
 *    subscribes to its own slice, so a token stream re-renders one bubble,
 *    not the list. Who is at work shows over the composer (WorkingHeads).
 *  - Entrance motion is CSS on transform/opacity/clip-path and plays once per
 *    message per session, so scrolling back never replays it.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type MutableRefObject, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import {
  RichBody, SystemRow, artifactKey, artifactRefsForMessage,
  DocumentArtifactCard, BoardArtifactCard, CardArtifactCard, CalendarArtifactCard,
} from '../rich/RichBody'
import { ImageViewer } from '@/components/ImageViewer'
import { LinkPreview, firstUrlInBody } from '@/components/LinkPreview'
import { PollBubble } from '@/components/PollBubble'
import { TwEmoji } from '@/components/TwEmoji'
import { copyText } from '@/lib/clipboard'
import { useLocale, useT, type Locale } from '@/lib/i18n'
import { useApp } from '@/stores/app'
import { useMe } from '@/stores/auth'
import { useConversations } from '@/stores/conversations'
import { bySequence, discardFailedMessage, olderSettled, retryFailedMessage, toggleReaction, useMessages, type Streaming } from '@/stores/messages'
import { useParticipants } from '@/stores/participants'
import { useWhispers } from '@/stores/whispers'
import type { Message, Participant, ReactionEntry } from '@/types'
import { bytes, clock, dayLabel, exactTime, fullDate, pauseLength, relative, startOfDay } from '../format'
import { haptic } from '../haptics'
import { useCopy, useHold, useSwipe } from '../hooks'
import { getRoute, linkClick, openPeek } from '../router'
import { useIsOwner } from '../shellState'
import { whispersHref } from '../sections/whispers/link'
import { Avatar } from '../ui/Avatar'
import { IconButton, INERT, Menu, Spinner, useCoarse, useMenu, useTooltip, type MenuEntry } from '../ui/primitives'
import { IAlert, IArrowDown, IArrowUp, ICheck, ICode, ICopy, IDownload, IFile, IMore, IReply, ISpark, IThread, IWhisper, IChevronRight } from '../ui/icons'
import { AskCard } from './AskCard'
import { answerReplies, cardOf, isAnswer, NO_ANSWER_REPLIES, questionOf, roomPill, roomTalk, waitingQuestion } from './cardAnswers'
import { ChatScroller, type ChatScrollerHandle } from './ChatScroller'
import { failureDetail, failureReason, failureText } from './failures'
import { buildItems, floatingDay, hiddenFromTranscript, loadOlderUntilShown, rowMessages, TALK_KINDS, type DayPill, type Item, type Pos, type Stamp } from './model'
import { NoticeRun, openedStarts } from './NoticeRun'
import { nameOf } from './Sidebar'
import { notePress, usePanelSource } from '../panel/state'

type Translate = ReturnType<typeof useT>

const EMPTY: Message[] = []
/** Every reaction offered, in the long-press sheet and the ⋯ menu; the hover
 *  toolbar offers the first three. */
const REACTIONS = ['👍', '❤️', '👀', '🌤️', '🔥', '👏', '✅', '🎯', '📌']

/** Opens someone's profile in the panel. */
function openInfo(id: string) {
  openPeek({ kind: 'agent', id })
}

/**
 * Copies a message's text from outside its bubble, at its end on the free
 * side: right of someone else's bubble, left of mine (chat.css). A mouse
 * reveals it with the row, like the hover toolbar; touch has no hover, so it
 * stays hidden there and the long-press sheet keeps Copy. The icon turns into
 * a check once the text is copied.
 */
function CopyText({ text }: { text: string }) {
  const { done, label, copy } = useCopy()
  return (
    <button type="button" className="nx-copy" data-done={done ?? undefined} aria-label={label} title={label} onClick={() => copy(text)}>
      {done === 'copied' ? <ICheck aria-hidden /> : <ICopy aria-hidden />}
    </button>
  )
}

/** When each row was first shown, per conversation. A row animates only
 *  inside its first ENTRANCE_MS, so a re-render mid-animation keeps playing
 *  and a remount after scrolling never replays it. */
const firstSeen = new Map<string, Map<string, number>>()
const ENTRANCE_MS = 700
function seenMap(convoId: string): Map<string, number> {
  let m = firstSeen.get(convoId)
  if (!m) { m = new Map(); firstSeen.set(convoId, m) }
  return m
}
/** Message ids the user already watched stream in. Their final row must not
 *  fade in again: the text was on screen the whole time. */
const streamed = new Set<string>()

function isFresh(seen: Map<string, number>, key: string): boolean {
  const at = seen.get(key)
  if (at === undefined) { seen.set(key, performance.now()); return true }
  return performance.now() - at < ENTRANCE_MS
}

/** The ring and sparks a reaction bursts with when it is added. */
function Burst() {
  return <span className="nx-burst" aria-hidden><i /><i /><i /><i /></span>
}

/* ── Reactions ──────────────────────────────────────────────────────── */
/** Who reacted with this emoji: "You" first, then the others by name. Someone
 *  not loaded yet is left out rather than shown as an id. */
function useReactors(r: ReactionEntry): string[] {
  const t = useT()
  const me = useMe()
  return useParticipants(useShallow((s) => {
    const others = (r.users ?? []).filter((id) => id !== me).map((id) => s.byId[id]?.name).filter((n): n is string => !!n)
    others.sort((a, b) => a.localeCompare(b))
    return r.users?.includes(me ?? '') || r.mine ? [t('msg.you'), ...others] : others
  }))
}

function Reaction({ msgId, r }: { msgId: string; r: ReactionEntry }) {
  const names = useReactors(r)
  const tip = useTooltip(names.length > 0 ? `${r.emoji} ${names.join(', ')}` : r.emoji)
  const [burst, setBurst] = useState(0)
  return (
    <button
      type="button"
      className="nx-react"
      data-mine={r.mine || undefined}
      data-haptic
      aria-pressed={!!r.mine}
      aria-label={names.length > 0 ? `${r.emoji} ${names.join(', ')}` : r.emoji}
      {...tip}
      onClick={() => {
        if (!r.mine) setBurst((n) => n + 1)
        void toggleReaction(msgId, r.emoji)
      }}
    >
      <TwEmoji emoji={r.emoji} size={14} />
      <span className="nx-mono">{r.count}</span>
      {burst > 0 && <Burst key={burst} />}
    </button>
  )
}

function Reactions({ msg, mine }: { msg: Message; mine: boolean }) {
  const list = msg.reactions ?? []
  if (list.length === 0) return null
  return (
    <div className={mine ? 'nx-reacts nx-reacts--mine' : 'nx-reacts'}>
      {list.map((r) => <Reaction key={r.emoji} msgId={msg.id} r={r} />)}
    </div>
  )
}

function QuickReaction({ msg, emoji }: { msg: Message; emoji: string }) {
  const t = useT()
  const [burst, setBurst] = useState(0)
  return (
    <button
      type="button"
      className="nx-msg__quick"
      aria-label={t('msg.reactWith', { emoji })}
      onClick={() => {
        if (!msg.reactions?.some((r) => r.emoji === emoji && r.mine)) setBurst((n) => n + 1)
        void toggleReaction(msg.id, emoji)
      }}
    >
      <TwEmoji emoji={emoji} size={16} />
      {burst > 0 && <Burst key={burst} />}
    </button>
  )
}

/* ── Attachments ────────────────────────────────────────────────────── */
type MessageFile = NonNullable<Message['attachments']>[number]

/** Columns of the image grid: two for two or four images, then three, and
 *  four from ten on, so sixteen images stay four rows tall. */
function gridColumns(n: number): number {
  return n === 2 || n === 4 ? 2 : n < 10 ? 3 : 4
}

/** Images first (one keeps its 4:3 box, several share a grid of squares),
 *  then the other files, each in the order it was sent. */
function Attachments({ list }: { list: readonly MessageFile[] }) {
  const images = list.filter((a) => a.kind === 'img' && a.url)
  const files = list.filter((a) => !(a.kind === 'img' && a.url))
  return (
    <>
      {images.length === 1 && <ImageAttachment a={images[0]} />}
      {images.length > 1 && (
        <div className="nx-att-grid" data-cols={gridColumns(images.length)}>
          {images.map((a, i) => <ImageAttachment key={`${a.key ?? a.url}-${i}`} a={a} />)}
        </div>
      )}
      {files.map((a, i) => <FileAttachment key={`${a.key ?? a.url ?? a.name}-${i}`} a={a} />)}
    </>
  )
}

function ImageAttachment({ a }: { a: MessageFile }) {
  const [viewer, setViewer] = useState(false)
  if (!a.url) return null
  return (
    <>
      <button type="button" className="nx-att-img" onClick={() => setViewer(true)} aria-label={a.name}>
        {/* Fixed box: the server stores no dimensions, and an image that
            grows on load would shove every row below it in the list. */}
        <img src={a.url} alt={a.name} loading="lazy" decoding="async" draggable={false} />
      </button>
      {viewer && <ImageViewer src={a.url} name={a.name} onClose={() => setViewer(false)} />}
    </>
  )
}

function FileAttachment({ a }: { a: MessageFile }) {
  const ext = (a.name.includes('.') ? a.name.split('.').pop() : a.mime?.split('/')[1] ?? a.kind)?.slice(0, 5).toUpperCase()
  const body = (
    <>
      <span className="nx-att-file__icon"><IFile /></span>
      <span className="nx-att-file__text">
        <span className="nx-att-file__name">{a.name}</span>
        <span className="nx-att-file__meta nx-mono">{[ext, a.mime, a.size ? bytes(a.size) : null].filter(Boolean).join(' · ')}</span>
      </span>
    </>
  )
  return a.url
    ? <a className="nx-att-file" href={a.url} download={a.name} target="_blank" rel="noopener noreferrer">{body}<IDownload aria-hidden /></a>
    : <div className="nx-att-file">{body}</div>
}

function Artifacts({ msg }: { msg: Message }) {
  const refs = useMemo(() => artifactRefsForMessage(msg), [msg])
  if (refs.length === 0) return null
  return (
    <div className="nx-artifacts">
      {refs.map((ref) => ref.type === 'document'
        ? <DocumentArtifactCard key={artifactKey(ref)} id={ref.id} conversationId={msg.conversationId} />
        : ref.type === 'board'
          ? <BoardArtifactCard key={artifactKey(ref)} id={ref.id} />
          : ref.type === 'card'
            ? <CardArtifactCard key={artifactKey(ref)} id={ref.id} />
            : <CalendarArtifactCard key={artifactKey(ref)} id={ref.id} />)}
    </div>
  )
}

/* ── Times ──────────────────────────────────────────────────────────── */
/** One message's time. Every message renders one so that revealing more never
 *  moves a row: `data-shown` ones are visible, the rest appear on hover (mouse)
 *  or while the transcript has `data-all-times`, which a click on any time
 *  toggles (see toggleTimes). */
function TimeStamp({ at, shown, locale }: { at: Date; shown: boolean; locale: Locale }) {
  const full = `${fullDate(at, locale)} ${exactTime(at, locale)}`
  return (
    <button type="button" className="nx-stamp nx-mono" data-shown={shown || undefined} title={full} aria-label={full}>
      <time dateTime={at.toISOString()}>{clock(at, locale)}</time>
    </button>
  )
}

/** First lines of the long-press / ⋯ menu. The menu mounts it only while
 *  open, so "how long ago" is computed when the person asks, never per row. */
function WhenHeader({ at }: { at: Date }) {
  const locale = useLocale()
  return (
    <div className="nx-menu__when">
      <b>{fullDate(at, locale)}</b>
      <span><span className="nx-mono">{exactTime(at, locale)}</span> · {relative(at, locale)}</span>
    </div>
  )
}

function pauseText(t: Translate, ms: number): string {
  const { h, m } = pauseLength(ms)
  if (h === 0) return t('msg.pauseMin', { m })
  return m === 0 ? t('msg.pauseHour', { h }) : t('msg.pauseHourMin', { h, m })
}

/** One listener for every time in the room. An attribute flip instead of
 *  state, so showing all times re-renders no row; it resets with the list,
 *  which ChatView remounts per room. */
/** Which message a click landed in, so a panel it opens knows where it came from. */
function notePressedRow(e: MouseEvent<HTMLDivElement>) {
  const row = (e.target as Element).closest('[id^="m-"]')
  if (row) notePress(row.id.slice(2))
}

function toggleTimes(e: MouseEvent<HTMLDivElement>) {
  if ((e.target as Element).closest('.nx-stamp')) e.currentTarget.toggleAttribute('data-all-times')
}

/* ── Bubble ─────────────────────────────────────────────────────────── */
/** Someone else's avatar, which opens their info. */
function Face({ p }: { p: Participant }) {
  const t = useT()
  return (
    // The name beside it is the tab stop; the face opens the same info by pointer.
    <button type="button" className="nx-msg__face" tabIndex={-1} aria-label={t('chat.showAuthorInfo', { name: p.name })} onClick={() => openInfo(p.id)}>
      <Avatar p={p} size={28} />
    </button>
  )
}

/** The quoted message above a reply: who and its first 140 characters, or a
 *  note that it is gone. A click jumps to it. */
export function Quote({ msg }: { msg: Message }) {
  const t = useT()
  const q = msg.quoted
  const target = msg.quotedMessageId
  const who = useParticipants((s) => (q ? q.authorName ?? s.byId[q.authorId]?.name ?? q.authorId : undefined))
  // Selects a string, so status churn on participants does not re-render the bubble.
  const text = useParticipants((s) => (q && q.kind !== 'tool'
    ? q.body.slice(0, 140).replace(/\n/g, ' ').replace(/@([A-Za-z][\w-]*)/g, (m, id: string) => (s.byId[id] ? `@${s.byId[id].name}` : m))
    : undefined))
  if (!target) return null
  return (
    <button type="button" className="nx-quote" title={t('msgview.jumpToOriginal')} onClick={() => useApp.getState().jumpToMessage(target)}>
      {q ? (
        <>
          <span className="nx-quote__who">{who}</span>
          <span className="nx-quote__text">{q.kind === 'tool' ? t('msg.toolCall') : text}</span>
        </>
      ) : <span className="nx-quote__text">{t('msg.quoteDeleted')}</span>}
    </button>
  )
}

interface BubbleProps {
  /** In-room search: 'match' for every hit, 'current' for the focused one. */
  hl?: 'match' | 'current'
  msg: Message
  author: Participant
  mine: boolean
  pos: Pos
  /** Where this message's time shows by default (see buildItems). */
  stamp: Stamp
  fresh: boolean
  at: Date
  /** Touch first (useCoarse): the long-press sheet holds Copy, since there is
   *  no hover to show its button, and a finger swipes left to reply. */
  coarse: boolean
  /** Drawn in a thread, whose composer always answers the thread: no Reply or
   *  Thread, and no anchor id, which the room's copy of the row keeps. */
  inThread?: boolean
  /** The message the open panel came from, tinted while it stays open. */
  source?: boolean
  answer?: Message
  aboutId?: string
  aboutQuestion?: string
}

export const Bubble = memo(function Bubble({ msg, author, mine, pos, stamp, fresh, at, hl, coarse, inThread = false, source = false, answer, aboutId, aboutQuestion }: BubbleProps) {
  const t = useT()
  const locale = useLocale()
  const menu = useMenu()
  const hold = useHold((x, y) => menu.openAt({ x, y }))
  const hasText = msg.body.trim().length > 0 && msg.kind !== 'poll'
  // A turn opens with the avatar and a name row carrying the time. Later
  // messages, and all of mine, keep their time beside the bubble, where CSS
  // places it: right of someone else's bubble, left of mine.
  const turn = stamp === 'turn'
  const time = <TimeStamp at={at} shown={stamp !== 'hidden'} locale={locale} />
  const link = hasText && msg.kind !== 'email' ? firstUrlInBody(msg.body) : null
  const name = nameOf(t, author)
  const card = useMemo(() => cardOf(msg, answer), [msg, answer])
  const cardLate = useRef(!msg.ask)
  const replies = Math.max(0, (msg.replyCount ?? 0) - (answer ? 1 : 0))

  const react = (emoji: string) => { void toggleReaction(msg.id, emoji) }
  const reply = () => useApp.getState().setReplyingTo(msg.conversationId, msg.id)
  const swipeRef = useSwipe(coarse && !inThread ? reply : null, hold.onTouchCancel)
  const thread = () => openPeek({ kind: 'thread', id: msg.id })
  const entries: MenuEntry[] = [
    ...(!inThread ? [{ key: 'reply', label: t('msg.reply'), icon: <IReply />, onSelect: reply }] : []),
    ...(!inThread ? [{ key: 'thread', label: t('msg.thread'), icon: <IThread />, onSelect: thread }] : []),
    // A mouse copies from the button beside the bubble (CopyText); touch has no hover, so the sheet keeps Copy.
    ...(hasText && coarse ? [{ key: 'copy', label: t('msg.copy'), icon: <ICopy />, onSelect: () => void copyText(msg.body).catch(() => haptic('error')) }] : []),
  ]

  return (
    <div
      ref={swipeRef}
      id={inThread ? undefined : `m-${msg.id}`}
      className="nx-msg"
      data-mine={mine || undefined}
      data-pos={pos}
      data-fresh={fresh ? (mine ? 'send' : 'reveal') : undefined}
      data-pending={msg.pending || undefined}
      data-hl={hl}
      data-source={source || undefined}
    >
      {/* Before the halves that slide, so they paint over it while they move. */}
      {coarse && !inThread && <span className="nx-swipe" aria-hidden><IReply /></span>}
      <div className="nx-msg__gutter">
        {!mine && turn && <Face p={author} />}
      </div>
      <div className="nx-msg__col">
        {!mine && turn && (
          <div className="nx-msg__name">
            <button type="button" className="nx-msg__who" onClick={() => openInfo(author.id)}>{name}</button>
            {author.kind !== 'agent' && <span className="nx-msg__human">{t('msg.human')}</span>}
            {time}
          </div>
        )}
        {aboutId && (
          <button type="button" className="nx-re" onClick={() => useApp.getState().jumpToMessage(aboutId)}>
            <IReply aria-hidden />
            <span>{t('ask.re', { question: aboutQuestion ?? '' })}</span>
          </button>
        )}
        <div className="nx-msg__row" {...hold}>
          {(mine || !turn) && time}
          <div className="nx-bubble" data-kind={msg.kind}>
            {!aboutId && <Quote msg={msg} />}
            {msg.email?.subject && <div className="nx-bubble__subject">{msg.email.subject}</div>}
            {hasText && <div className="nx-bubble__text"><RichBody body={msg.body} conversationId={msg.conversationId} /></div>}
            {msg.kind === 'poll' && <PollBubble msg={msg} />}
            {msg.attachments && msg.attachments.length > 0 && <Attachments list={msg.attachments} />}
          </div>
          {hasText && <CopyText text={msg.body} />}
          <div className="nx-msg__tools" role="toolbar" aria-label={t('msg.actions')}>
            {REACTIONS.slice(0, 3).map((e) => <QuickReaction key={e} msg={msg} emoji={e} />)}
            {!inThread && <IconButton small label={t('msg.reply')} onClick={reply}><IReply /></IconButton>}
            {!inThread && <IconButton small label={t('msg.thread')} onClick={thread}><IThread /></IconButton>}
            <IconButton small label={t('msg.more')} onClick={(e) => menu.toggleFrom(e.currentTarget, mine ? 'end' : 'start')}><IMore /></IconButton>
          </div>
        </div>
        {card && <AskCard card={card} showQuestion={!msg.body.trim().endsWith(card.question)} rise={cardLate.current} />}
        {/* Nothing shows while it loads or when it fails. */}
        {link && <LinkPreview url={link} />}
        <Artifacts msg={msg} />
        <Reactions msg={msg} mine={mine} />
        {replies > 0 && (
          <button type="button" className="nx-msg__thread" onClick={thread}>
            <IThread />
            {t(replies === 1 ? 'msg.oneReply' : 'msg.replies', { n: replies })}
          </button>
        )}
        {(msg.failed || msg.unconfirmed) && (
          <div className="nx-msg__failed">
            <span>{msg.unconfirmed ? t('chat.deliveryUnconfirmed') : t('chat.failedToSend')}</span>
            <button type="button" onClick={() => { haptic('sent'); void retryFailedMessage(msg.conversationId, msg.id) }}>{t('chat.tryAgain')}</button>
            <button type="button" onClick={() => discardFailedMessage(msg.conversationId, msg.id)}>{t('chat.dismiss')}</button>
          </div>
        )}
      </div>
      <Menu
        open={menu.open}
        anchor={menu.anchor}
        onClose={menu.close}
        entries={entries}
        header={
          <>
            <WhenHeader at={at} />
            <div className="nx-menu__reacts">
              {REACTIONS.map((e) => (
                <button
                  key={e}
                  type="button"
                  data-mine={msg.reactions?.some((r) => r.emoji === e && r.mine) || undefined}
                  onClick={() => { react(e); menu.close() }}
                  aria-label={t('msg.reactWith', { emoji: e })}
                >
                  <TwEmoji emoji={e} size={20} />
                </button>
              ))}
            </div>
          </>
        }
      />
    </div>
  )
})

/* ── Work runs (tool and thought messages) ──────────────────────────── */
/** Every step stays mounted only while its run is open; which runs are open
 *  survives the row scrolling away and back. */
const openRuns = new Set<string>()

function Step({ m }: { m: Message }) {
  const t = useT()
  if (m.kind === 'thought') {
    return (
      <li className="nx-step">
        <ISpark aria-hidden />
        <span className="nx-step__head"><span className="nx-step__name"><b>{t('msg.thought')}</b></span></span>
        {m.body.trim() && <div className="nx-step__text"><RichBody body={m.body} conversationId={m.conversationId} /></div>}
      </li>
    )
  }
  const tool = m.tool
  return (
    <li className="nx-step">
      <ICode aria-hidden />
      <span className="nx-step__head">
        <span className="nx-step__name nx-mono"><b>{tool?.name ?? t('msg.tool')}</b>{tool?.arg ? ` · ${tool.arg}` : ''}</span>
        {tool?.status && <span className="nx-step__status nx-mono">{tool.status}</span>}
      </span>
      {tool?.detail && <p className="nx-step__detail nx-mono">{tool.detail}</p>}
      {m.body.trim() && <div className="nx-step__text"><RichBody body={m.body} conversationId={m.conversationId} /></div>}
      <Artifacts msg={m} />
    </li>
  )
}

export function WorkRun({ item, author }: { item: Extract<Item, { type: 'work' }>; author: Participant | undefined }) {
  const t = useT()
  const first = item.msgs[0].id
  const [open, setOpen] = useState(() => openRuns.has(first))
  const [clicked, setClicked] = useState(false)
  const tools = item.msgs.filter((m) => m.kind === 'tool').length
  const thoughts = item.msgs.length - tools
  const last = item.msgs[item.msgs.length - 1]
  const what = last.kind === 'tool' && last.tool ? [last.tool.name, last.tool.arg].filter(Boolean).join(' ') : last.body.split('\n')[0]
  const count = [tools > 0 ? t('msg.toolCount', { n: tools }) : '', thoughts > 0 ? t('msg.thoughtCount', { n: thoughts }) : ''].filter(Boolean).join(' · ')
  const toggle = () => {
    if (open) openRuns.delete(first)
    else openRuns.add(first)
    setOpen(!open)
    setClicked(true)
  }
  return (
    <div className="nx-msg nx-msg--work" id={`m-${first}`}>
      <div className="nx-msg__gutter" aria-hidden />
      <div className="nx-msg__col">
        <button type="button" className="nx-work" aria-expanded={open} onClick={toggle}>
          <ISpark aria-hidden />
          <span className="nx-work__who">{author ? nameOf(t, author) : t('mclist.fallbackAgent')}</span>
          <span className="nx-work__what">{what}</span>
          <span className="nx-work__count nx-mono">{count}</span>
          <IChevronRight className="nx-work__chev" aria-hidden />
        </button>
        {open && (
          <ol className="nx-steps" data-fresh={clicked || undefined}>
            {item.msgs.map((m) => <Step key={m.id} m={m} />)}
          </ol>
        )}
      </div>
    </div>
  )
}

/** Two agents whispering, as one line. The workspace owner, who can read
 *  whispers, opens their newest whisper from it. */
export function WhisperLine({ msg }: { msg: Message }) {
  const t = useT()
  const owner = useIsOwner()
  const pair = msg.whisperLink?.pair ?? []
  const names = useParticipants(useShallow((s) => pair.map((id) => s.byId[id]?.name ?? '?')))
  const latest = useWhispers((s) => s.list.find((w) => w.members.length === 2 && pair.every((id) => w.members.includes(id)))?.id ?? null)
  if (!msg.whisperLink) return null
  const text = <><IWhisper aria-hidden /><span>{t('msg.whisper', { a: names[0], b: names[1], snippet: msg.whisperLink.snippet, n: msg.whisperLink.count })}</span></>
  if (!owner) return <div className="nx-line nx-line--whisper">{text}</div>
  return (
    <a className="nx-line nx-line--whisper" href={whispersHref(pair, latest)} onClick={linkClick}>
      {text}
    </a>
  )
}

/** One agent's engine failures in a row (buildItems), as one line: who, how
 *  many times and when, and the last line of the latest error. A click opens
 *  every failure's text. */
export function FailureLine({ item, author }: { item: Extract<Item, { type: 'fail' }>; author: Participant | undefined }) {
  const t = useT()
  const texts = item.msgs.map((m) => failureText(m) ?? '')
  const n = item.msgs.length
  return (
    <NoticeRun
      msgs={item.msgs}
      className="nx-fail"
      who={<><IAlert /><span><b>{author ? nameOf(t, author) : t('mclist.fallbackAgent')}</b> {n === 1 ? t('msg.failOnce') : t('msg.failTimes', { n })}</span></>}
      why={failureReason(texts[n - 1])}
      detail={(_, i) => <p>{failureDetail(texts[i])}</p>}
    />
  )
}

function AnswerLine({ msg, author, rise, hl }: { msg: Message; author: Participant | undefined; rise: boolean; hl?: 'match' | 'current' }) {
  const t = useT()
  const question = msg.quotedMessageId
  return (
    <div id={`m-${msg.id}`} className="nx-line">
      <button
        type="button"
        className="nx-answer"
        data-rise={rise || undefined}
        data-hl={hl}
        disabled={!question}
        onClick={() => { if (question) useApp.getState().jumpToMessage(question) }}
      >
        <ICheck aria-hidden />
        <span>{t('ask.answered', { name: author ? nameOf(t, author) : t('mclist.fallbackSomeone') })}</span>
        <b>“{msg.body}”</b>
      </button>
    </div>
  )
}

function useAway(scroller: { current: HTMLElement | null }, id: string | null, below: () => boolean, inset: number) {
  const [away, setAway] = useState<'up' | 'down' | null>(null)
  const observer = useRef<IntersectionObserver | null>(null)
  const watched = useRef<{ row: Element; inset: number } | null>(null)
  const args = useRef({ id, below, inset })
  args.current = { id, below, inset }
  const recheck = useCallback(() => {
    const { id, below, inset } = args.current
    const root = scroller.current
    const row = id && root ? root.querySelector(`#m-${CSS.escape(id)}`) : null
    if (row && watched.current?.row === row && watched.current.inset === inset) return
    observer.current?.disconnect()
    observer.current = null
    watched.current = row ? { row, inset } : null
    if (!id || !root) setAway(null)
    else if (!row) setAway(below() ? 'down' : 'up')
    else {
      observer.current = new IntersectionObserver((entries) => {
        // A late callback carries every record since the last one; the newest is where the row is now.
        const e = entries.at(-1)
        if (e) setAway(e.isIntersecting ? null : e.boundingClientRect.top < (e.rootBounds?.top ?? 0) ? 'up' : 'down')
      }, { root, rootMargin: `-${HEADER_PX}px 0px -${inset}px 0px` })
      observer.current.observe(row)
    }
  }, [scroller])
  useEffect(() => {
    const raf = requestAnimationFrame(recheck)
    return () => cancelAnimationFrame(raf)
  }, [recheck, id, inset])
  useEffect(() => () => observer.current?.disconnect(), [])
  return [away, recheck] as const
}

/* ── Live bubble: a streaming reply, drawn as its final message ─────── */
/** A streaming reply as a message with no body yet, so the rows place it, its
 *  day chip and its name row as they place the final message. It carries the
 *  sequence the server gave it when it started, which the final message keeps. */
function liveMessage(id: string, s: Streaming): Message {
  const m: Message = { id, conversationId: s.conversationId, authorId: s.authorId, kind: 'text', body: '', at: s.at, createdAt: s.at }
  return Object.assign(m, { sequence: s.sequence })
}

/** The streaming replies where their final messages land: in sequence order,
 *  which puts them before the viewer's messages the server has not echoed yet. */
function withLive(messages: readonly Message[], live: readonly Message[]): Message[] {
  const out = [...messages]
  for (const m of live) {
    let at = out.length
    while (at > 0 && bySequence(out[at - 1], m) > 0) at--
    out.splice(at, 0, m)
  }
  return out
}

/** What a rendered body draws as a block: one that holds lines of text, or
 *  the blocks that do. */
const TEXT_BLOCKS = 'p, h1, h2, h3, h4, h5, h6, ul, ol, li, blockquote, section, .nx-md__table, table, thead, tbody, tr, th, td, .nx-code, pre, pre > code'

/** The element that holds the last line of a rendered body's text: its last
 *  block, and the last block in that. Null when the body ends in what is
 *  drawn as a block of its own, which a caret would follow on a new line: a
 *  rule, a picture, a diagram. */
function lastLineOf(body: Element): Element | null {
  let el = body
  for (;;) {
    let last = el.lastChild
    while (last && last.nodeType === Node.TEXT_NODE && !last.textContent?.trim()) last = last.previousSibling
    if (!(last instanceof Element) || !last.matches(TEXT_BLOCKS)) {
      // What ends the line is text or inline boxes, down to the last one. A
      // box laid out by itself (inline-block) keeps its inside off the line.
      for (let tail = last; tail instanceof Element; tail = tail.lastChild) {
        const display = getComputedStyle(tail).display
        if (!display.startsWith('inline')) return null
        if (display !== 'inline') break
      }
      break
    }
    el = last
  }
  return el === body ? null : el
}

/** The streaming reply in the layout of the Bubble it becomes, its text drawn
 *  as that Bubble draws it, so the final row takes its place at its height. */
const LiveBubble = memo(function LiveBubble({ id, author, pos, stamp, at, fresh }: { id: string; author: Participant; pos: Pos; stamp: Stamp; at: Date; fresh: boolean }) {
  const t = useT()
  const locale = useLocale()
  const live = useMessages((s) => s.streaming[id])
  const turn = stamp === 'turn'
  const time = <TimeStamp at={at} shown={stamp !== 'hidden'} locale={locale} />
  const text = useRef<HTMLDivElement>(null)
  // The caret (chat.css) goes after the last line of the text drawn so far.
  // It follows the body's elements, not its text: a block can be drawn again
  // after the render of the text, as a diagram that does not parse yet is.
  useLayoutEffect(() => {
    const box = text.current
    if (!box) return
    let line: Element | null = null
    const mark = () => {
      const md = box.querySelector('.nx-md')
      const last = md ? lastLineOf(md) : null
      if (last === line) return
      line?.removeAttribute('data-caret')
      line = last
      line?.setAttribute('data-caret', '')
    }
    mark()
    const drawn = new MutationObserver(mark)
    drawn.observe(box, { childList: true, characterData: true, subtree: true })
    return () => drawn.disconnect()
  }, [])
  return (
    <div className="nx-msg nx-msg--live" data-pos={pos} data-fresh={fresh ? 'reveal' : undefined}>
      <div className="nx-msg__gutter">
        {turn && <Face p={author} />}
      </div>
      <div className="nx-msg__col">
        {turn && (
          <div className="nx-msg__name">
            <button type="button" className="nx-msg__who" onClick={() => openInfo(author.id)}>{nameOf(t, author)}</button>
            {author.kind !== 'agent' && <span className="nx-msg__human">{t('msg.human')}</span>}
            {time}
          </div>
        )}
        <div className="nx-msg__row">
          {!turn && time}
          <div className="nx-bubble" data-kind="text">
            <div ref={text} className="nx-bubble__text"><RichBody body={live?.body ?? ''} conversationId={live?.conversationId} /></div>
          </div>
        </div>
      </div>
    </div>
  )
})

/* ── Floating day ───────────────────────────────────────────────────── */
/** Room header height: it covers the top of the scroller. */
const HEADER_PX = 56
/** Top of the floating day pill in the scroller: under the room header, plus 8. */
const FLOAT_LINE = HEADER_PX + 8
/** The pill's height plus 8: an in-flow pill this close below the line gets the spot back. */
const FLOAT_NEAR = 30

/**
 * Keeps the date of the rows under the header in a pill there while their own
 * day chip is scrolled away, so a room opened partway into an older day still
 * says which day its times belong to (floatingDay in model.ts decides). Two
 * IntersectionObservers tell each in-flow pill when it passes the pill's line
 * (the floating pill takes its place) and when it comes near it (the floating
 * pill steps aside), so nothing reads layout while scrolling and no row
 * re-renders: the result is written straight into the DOM, like data-all-times.
 */
function createDayFloat() {
  const pills = new Map<Element, DayPill>()
  let observers: IntersectionObserver[] = []
  let root: HTMLElement | null = null
  let float: HTMLSpanElement | null = null
  let rangeDay: number | null = null
  let text = ''
  const watcher = (el: HTMLElement, inset: number, flag: 'passed' | 'near') => new IntersectionObserver((entries) => {
    for (const e of entries) {
      const p = pills.get(e.target)
      // The root starts `inset` px below the scroller's top: above its top edge is past that line.
      if (p && e.rootBounds) p[flag] = e.boundingClientRect.top < e.rootBounds.top
    }
    self.update()
    // The root reaches far below the view: a pill that one scroll takes from under the view to above the line
    // would otherwise be outside it both times, and an observer reports only a change.
  }, { root: el, rootMargin: `-${inset}px 0px 100000px 0px`, threshold: [0, 1] })
  const self = {
    label: (_day: number) => '',
    update() {
      const next = floatingDay(pills.values(), rangeDay)
      if (!float || !next) return
      if (next.show) {
        const label = self.label(next.day)
        if (label !== text) { float.textContent = label; text = label }
      }
      float.toggleAttribute('data-show', next.show)
      // A pill past the line is under the header, where the floating pill says its date.
      for (const [el, p] of pills) el.toggleAttribute('data-passed', p.passed === true)
    },
    root(el: HTMLElement | null) {
      if (el === root) return
      for (const o of observers) o.disconnect()
      root = el
      observers = el ? [watcher(el, FLOAT_LINE, 'passed'), watcher(el, FLOAT_LINE + FLOAT_NEAR, 'near')] : []
      for (const pill of pills.keys()) for (const o of observers) o.observe(pill)
    },
    watch: (el: Element, day: number, prev: number | null) => {
      pills.set(el, { day, prev, passed: null, near: null })
      for (const o of observers) o.observe(el)
      return () => {
        pills.delete(el)
        for (const o of observers) o.unobserve(el)
        self.update()
      }
    },
    range(day: number | null) { rangeDay = day; self.update() },
    bind: (el: HTMLSpanElement | null) => { float = el; text = ''; self.update() },
  }
  return self
}
type DayFloat = ReturnType<typeof createDayFloat>

/** A day separator. Its pill reports to the floating day, which takes its place under the header. */
function DayChip({ day, prev, label, watch, apart }: { day: number; prev: number | null; label: string; watch: DayFloat['watch']; apart: boolean }) {
  const pill = useRef<HTMLSpanElement>(null)
  // The floating day reads `prev` as the day of the rows above this chip in
  // the view, which it is not while the chip's row is drawn apart from them.
  useEffect(() => {
    const el = pill.current
    return el && !apart ? watch(el, day, prev) : undefined
  }, [watch, day, prev, apart])
  return <div className="nx-day"><span ref={pill}>{label}</span></div>
}

/* ── List ───────────────────────────────────────────────────────────── */
export interface Find {
  q: string
  /** 0 = newest hit; larger = older. */
  index: number
  onCount: (n: number) => void
}

/** True once `on` has held for `delay` ms, and then for at least `hold` ms:
 *  a quick load shows nothing, and a slow one never flashes. */
function useSteadyFlag(on: boolean, delay: number, hold: number): boolean {
  const [shown, setShown] = useState(false)
  const since = useRef<number | null>(null)
  useEffect(() => {
    if (on) {
      if (since.current !== null) return
      const timer = window.setTimeout(() => { since.current = Date.now(); setShown(true) }, delay)
      return () => window.clearTimeout(timer)
    }
    if (since.current === null) return
    const timer = window.setTimeout(() => { since.current = null; setShown(false) }, Math.max(0, hold - (Date.now() - since.current)))
    return () => window.clearTimeout(timer)
  }, [on, delay, hold])
  return shown
}

export function MessageList({ convoId, bottomInset, find, phone, latest }: {
  convoId: string
  bottomInset: number
  find?: Find
  phone: boolean
  /** Set to a function that brings the newest message into view (Composer's onSent). */
  latest: MutableRefObject<(() => void) | null>
}) {
  const t = useT()
  const locale = useLocale()
  const me = useMe()
  const raw = useMessages((s) => s.byConvo[convoId] ?? EMPTY)
  const loaded = useMessages((s) => s.loaded.has(convoId))
  const error = useMessages((s) => s.errors[convoId])
  const hasMore = useMessages((s) => s.hasMoreOlder[convoId] ?? false)
  const loadingOlder = useMessages((s) => s.loadingOlder.has(convoId))
  const pendingJump = useApp((s) => s.pendingJumpMessageId)
  const byId = useParticipants((s) => s.byId)
  const coarse = useCoarse()
  const source = usePanelSource((s) => s.id)
  const ref = useRef<ChatScrollerHandle>(null)
  const [atEnd, setAtEnd] = useState(true)
  // Messages from others that arrived below the view; the list never scrolls
  // to them by itself, so the button to the latest counts them.
  const [unseen, setUnseen] = useState(0)
  const newest = useRef(raw.at(-1)?.id ?? null)
  useEffect(() => {
    const before = newest.current
    newest.current = raw.at(-1)?.id ?? null
    if (atEnd) {
      setUnseen(0)
      return
    }
    const from = before ? raw.findIndex((m) => m.id === before) : -1
    if (from < 0) return
    const fresh = raw.slice(from + 1).filter((m) => m.authorId !== me && TALK_KINDS.has(m.kind) && !hiddenFromTranscript(m)).length
    if (fresh > 0) setUnseen((n) => n + fresh)
  }, [raw, atEnd, me])
  // Replies still streaming are rows of their own, placed like the messages
  // they become, so the final row takes over their key, place and height.
  const liveIds = useMessages(useShallow((s) => Object.keys(s.streaming).filter((id) => s.streaming[id].conversationId === convoId)))
  const live = useMemo(() => {
    const streaming = useMessages.getState().streaming
    return liveIds.filter((id) => !raw.some((m) => m.id === id)).map((id) => liveMessage(id, streaming[id]))
  }, [liveIds, raw])
  const liveSet = useMemo(() => new Set(live.map((m) => m.id)), [live])
  // openedStarts is left out of the dependencies on purpose. A failure enters it
  // only when it already starts its line, so adding it changes none of the rows
  // drawn now. The rows it affects come with an older page, which changes raw,
  // and that rebuild reads the set as it is then.
  const items = useMemo(() => buildItems(withLive(raw, live), me, (id) => !!byId[id], openedStarts, isAnswer), [raw, live, me, byId])
  const rowKey = useCallback((index: number) => items[index].key, [items])
  const answersRef = useRef(NO_ANSWER_REPLIES)
  const answers = useMemo(() => (answersRef.current = answerReplies(raw, answersRef.current)), [raw])
  const rawRef = useRef(raw)
  rawRef.current = raw

  // Messages present at open never animate; anything after does, once.
  const seen = seenMap(convoId)
  const firstPaint = useRef(true)
  if (firstPaint.current && items.length > 0) {
    for (const it of items) if (!seen.has(it.key)) seen.set(it.key, -Infinity)
    firstPaint.current = false
  }

  const [float] = useState(createDayFloat)
  float.label = (day) => dayLabel(new Date(day), locale, t('msg.today'), t('msg.yesterday'))
  // The callbacks below read the current rows.
  const itemsRef = useRef(items)
  itemsRef.current = items
  const scroller = useRef<HTMLElement | null>(null)

  const members = useConversations((s) => s.list.find((c) => c.id === convoId)?.members)
  const openAsks = useConversations((s) => s.list.find((c) => c.id === convoId)?.openAsks)
  const firstOpenAsk = useConversations((s) => s.list.find((c) => c.id === convoId)?.firstOpenAsk)
  const talk = useMemo(() => roomTalk(raw, (id) => byId[id]?.kind === 'human'), [raw, byId])
  const waiting = useMemo(
    () => waitingQuestion(raw, talk, (id) => !!members?.includes(id) && !byId[id]?.departedAt),
    [raw, talk, members, byId],
  )
  const waitingId = waiting && items.some((it) => it.type === 'msg' && it.msg.id === waiting.messageId) ? waiting.messageId : null
  const waitingAgent = waiting ? byId[waiting.agentId] : undefined
  const pill = roomPill(waitingId, openAsks, firstOpenAsk)
  const pillId = pill?.messageId ?? null
  const lastShown = useRef<number | null>(null)
  const [away, recheckAway] = useAway(scroller, pillId, () => {
    const index = itemsRef.current.findIndex((it) => it.type === 'msg' && it.msg.id === pillId)
    return lastShown.current !== null && index > lastShown.current
  }, bottomInset)

  const onRange = useCallback((first: number, last: number) => {
    const rows = itemsRef.current
    // Rows that cross a day mount that day's chip, which reports itself.
    let day: number | null = rows[first] ? startOfDay(rows[first].at) : null
    for (let i = first; day !== null && i <= last; i++) if (rows[i]?.day) day = null
    float.range(day)
    lastShown.current = last
    recheckAway()
  }, [float, recheckAway])

  // The list is keyed by room, so it unmounts when the room is left and its
  // paging stops. Set on every mount: StrictMode mounts twice.
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])
  const paging = useRef<Promise<boolean> | null>(null)
  const [olderFailed, setOlderFailed] = useState(false)
  /** One older page; false when it brought nothing although more was said to be there.
   *  A page already on its way, which the store does not ask for twice, counts as this one. */
  const loadPage = useCallback(async () => {
    const before = useMessages.getState().byConvo[convoId]?.[0]?.id
    await useMessages.getState().loadOlder(convoId)
    await olderSettled(convoId)
    const after = useMessages.getState()
    const failed = !!after.hasMoreOlder[convoId] && before === after.byConvo[convoId]?.[0]?.id
    if (mounted.current) setOlderFailed(failed)
    return !failed
  }, [convoId])
  const showOlder = useCallback(() => {
    if (paging.current) return paging.current
    const run = loadOlderUntilShown(
      () => {
        const dm = useMessages.getState()
        return { messages: dm.byConvo[convoId] ?? EMPTY, hasOlder: dm.hasMoreOlder[convoId] ?? false }
      },
      (messages) => buildItems(messages, me, (id) => !!useParticipants.getState().byId[id], openedStarts, isAnswer),
      async () => { await loadPage() },
      () => mounted.current,
    ).finally(() => { paging.current = null })
    paging.current = run
    return run
  }, [convoId, me, loadPage])
  // The list asks for older rows from the first row it draws. A room whose
  // newest page is all hidden (authors not loaded) pages back to a row to draw.
  const empty = items.length === 0
  useEffect(() => {
    if (loaded && empty && hasMore && !olderFailed && !loadingOlder && !paging.current) void showOlder()
  }, [showOlder, loaded, empty, hasMore, olderFailed, loadingOlder])
  const onTop = hasMore && !olderFailed ? showOlder : undefined

  const onScroller = useCallback((el: HTMLDivElement | null) => {
    scroller.current = el
    float.root(el)
  }, [float])

  // After a send the newest message comes into view, even when the person had
  // scrolled up to read.
  useEffect(() => {
    latest.current = () => ref.current?.toEnd()
    return () => { latest.current = null }
  }, [latest])

  // On a phone, a touch on the transcript while the composer has the keyboard
  // up only puts the keyboard away: the row under the finger neither starts a
  // hold nor takes the tap. A drag still scrolls.
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = box.current
    if (!el || !coarse) return
    let armed = false
    const onStart = (e: TouchEvent) => {
      const active = document.activeElement as HTMLElement | null
      armed = !!active?.closest('.nx-composer__input')
      if (!armed) return
      active?.blur()
      e.stopPropagation()
    }
    const onEnd = (e: TouchEvent) => {
      if (!armed) return
      armed = false
      e.stopPropagation()
      // The click that would follow the lift.
      e.preventDefault()
    }
    el.addEventListener('touchstart', onStart, { capture: true })
    el.addEventListener('touchend', onEnd, { capture: true })
    return () => {
      el.removeEventListener('touchstart', onStart, { capture: true })
      el.removeEventListener('touchend', onEnd, { capture: true })
    }
  }, [coarse])

  // Quote taps, palette hits and `#N` chips all route through useApp. A
  // message not loaded yet pages back until it is, or until history ends.
  useEffect(() => {
    if (!pendingJump || getRoute().id !== convoId) return
    let active = true
    const ownsJump = () => useApp.getState().pendingJumpMessageId === pendingJump
    async function findMessage() {
      let advanced = true
      while (active && ownsJump() && getRoute().id === convoId) {
        const dm = useMessages.getState()
        if (dm.byConvo[convoId]?.some((m) => m.id === pendingJump)) return
        if (!advanced || !dm.hasMoreOlder[convoId]) {
          useApp.getState().clearPendingJump()
          return
        }
        advanced = await loadPage()
      }
    }
    if (loaded) void findMessage()
    else if (error) useApp.getState().clearPendingJump()
    return () => {
      active = false
      if (getRoute().id !== convoId && ownsJump()) useApp.getState().clearPendingJump()
    }
  }, [pendingJump, convoId, loaded, error, loadPage])

  useEffect(() => {
    if (!pendingJump || getRoute().id !== convoId) return
    const sent = rawRef.current.find((m) => m.id === pendingJump)?.answersAsk
    const target = sent?.kind === 'secret' ? sent.questionId : pendingJump
    const index = items.findIndex((it) => rowMessages(it).some((m) => m.id === target))
    if (index < 0 || !ref.current) return
    const targetId = rowMessages(items[index])[0].id
    let active = true
    ref.current.toRow(index, () => {
      if (!active) return
      const el = document.getElementById(`m-${targetId}`)
      if (el) {
        el.classList.add('nx-flash')
        window.setTimeout(() => el.classList.remove('nx-flash'), 1400)
      }
      useApp.getState().clearPendingJump()
    })
    return () => { active = false }
  }, [pendingJump, convoId, items])

  // In-room search over the loaded transcript, newest hit first. It marks
  // the hits in place and never filters the rows.
  const q = find?.q.trim().toLowerCase() ?? ''
  const hits = useMemo(() => {
    if (!q) return [] as string[]
    const out: string[] = []
    for (let i = items.length - 1; i >= 0; i--) {
      const it = items[i]
      if ((it.type === 'msg' || it.type === 'answer') && it.msg.body.toLowerCase().includes(q)) out.push(it.key)
    }
    return out
  }, [items, q])
  const onCount = find?.onCount
  useEffect(() => { onCount?.(hits.length) }, [hits.length, onCount])
  const currentHit = hits.length > 0 ? hits[Math.min(find?.index ?? 0, hits.length - 1)] : null
  const hitSet = useMemo(() => new Set(hits), [hits])
  useEffect(() => {
    if (!currentHit) return
    const index = itemsRef.current.findIndex((it) => it.key === currentHit)
    if (index >= 0) ref.current?.toRow(index)
    // Keyed on the hit alone: new messages arriving must not yank the view back.
  }, [currentHit])

  const renderItem = (index: number, apart: boolean): ReactNode => {
    const it = items[index]
    // Nobody has seen a row drawn apart: it enters when it comes to the view.
    const enters = (key: string) => !apart && isFresh(seen, key)
    const before = it.day ? items[index - 1] : undefined
    const sep = it.day
      ? <DayChip day={startOfDay(it.day)} prev={before ? startOfDay(before.at) : null} label={dayLabel(it.day, locale, t('msg.today'), t('msg.yesterday'))} watch={float.watch} apart={apart} />
      : it.pause !== null
        ? <div className="nx-pause"><span>{pauseText(t, it.pause)}</span></div>
        : null
    if (it.type === 'work') return <>{sep}<WorkRun item={it} author={byId[it.authorId]} /></>
    if (it.type === 'fail') return <>{sep}<FailureLine item={it} author={byId[it.authorId]} /></>
    const hl = it.key === currentHit ? 'current' : hitSet.has(it.key) ? 'match' : undefined
    if (it.type === 'answer') return <>{sep}<AnswerLine msg={it.msg} author={byId[it.msg.authorId]} rise={enters(it.key)} hl={hl} /></>
    if (it.type === 'line') {
      return (
        <>
          {sep}
          {it.msg.kind === 'whisper-link'
            ? <WhisperLine msg={it.msg} />
            : <div className="nx-line" id={`m-${it.msg.id}`} data-source={it.msg.id === source || undefined}><SystemRow msg={it.msg} /></div>}
        </>
      )
    }
    if (liveSet.has(it.msg.id)) {
      if (!apart) streamed.add(it.msg.id)
      return <>{sep}<LiveBubble id={it.msg.id} author={byId[it.msg.authorId]} pos={it.pos} stamp={it.stamp} at={it.at} fresh={enters(it.key)} /></>
    }
    const fresh = enters(it.key) && !streamed.has(it.msg.id)
    const about = questionOf(rawRef.current, it.msg.quoted)
    return (
      <>
        {sep}
        <Bubble
          msg={it.msg}
          author={byId[it.msg.authorId]}
          mine={it.mine}
          pos={it.pos}
          stamp={it.stamp}
          fresh={fresh}
          at={it.at}
          hl={hl}
          coarse={coarse}
          source={it.msg.id === source}
          answer={answers.get(it.msg.id)}
          aboutId={about?.messageId}
          aboutQuestion={about?.question}
        />
      </>
    )
  }

  const firstLoad = !loaded && !error
  const slowFirstLoad = useSteadyFlag(firstLoad, 400, 500)
  const [retrying, setRetrying] = useState(false)
  if (empty && error) {
    return (
      <div className="nx-center" role="alert">
        <div className="nx-empty">
          <b>{t('chat.loadFailed')}</b>
          <span>{error}</span>
          <button
            type="button"
            className="nx-btn nx-btn--outline"
            disabled={retrying}
            aria-busy={retrying || undefined}
            onClick={() => {
              setRetrying(true)
              void useMessages.getState().retryLoad(convoId).finally(() => { if (mounted.current) setRetrying(false) })
            }}
          >
            {retrying && <Spinner />}{retrying ? t('chat.retrying') : t('chat.tryAgain')}
          </button>
        </div>
      </div>
    )
  }
  if (empty && (firstLoad || slowFirstLoad)) return slowFirstLoad ? <TranscriptSkeleton label={t('chat.gathering')} /> : <div className="nx-transcript" />

  // The floating button sits 8px above the composer.
  const floating = { bottom: bottomInset + 8 }

  return (
    <div ref={box} className="nx-transcript" onClick={toggleTimes} onClickCapture={notePressedRow}>
      <ChatScroller
        ref={ref}
        scrollerRef={onScroller}
        // With a mouse, nx-scroll gives it a standard scrollbar, which scrolls
        // on the compositor.
        className="nx-transcript__scroller nx-scroll"
        count={items.length}
        rowKey={rowKey}
        row={renderItem}
        // Open at the newest message with its bottom edge in view, like every messenger.
        opensAt="end"
        hold={!!pendingJump}
        inset={bottomInset}
        // A phone flings fast: more rows above the view are measured before they show.
        overscanUp={phone ? 2000 : 800}
        onAtEnd={setAtEnd}
        onRange={onRange}
        onTop={onTop}
        head={
          <div className="nx-transcript__head">
            {loadingOlder ? <Spinner label={t('chat.loadingEarlier')} /> : olderFailed
              ? <button type="button" className="nx-btn nx-btn--outline" onClick={() => void showOlder()}>{t('chat.tryAgain')}</button>
              : !hasMore ? <span>{t('chat.beginning')}</span> : null}
          </div>
        }
      >
        {/* The floating day hangs from a sticky zero-height anchor inside the scroller,
            so it centers on the same width as the in-flow chips even beside a classic scrollbar. */}
        <div className="nx-day-float" aria-hidden="true"><span ref={float.bind} /></div>
      </ChatScroller>
      <button
        type="button"
        className="nx-to-latest"
        data-show={!atEnd || undefined}
        data-count={unseen > 0 || undefined}
        style={floating}
        aria-label={t('msg.latest')}
        onClick={() => ref.current?.toEnd()}
      >
        {unseen > 0 && <span>{t('msg.newCount', { n: unseen })}</span>}
        <IArrowDown />
      </button>
      {pill && (
        <button
          type="button"
          className="nx-waiting"
          data-show={away !== null || undefined}
          {...(away === null ? INERT : {})}
          style={floating}
          onClick={() => useApp.getState().jumpToMessage(pill.messageId)}
        >
          {away === 'down' ? <IArrowDown aria-hidden /> : <IArrowUp aria-hidden />}
          <span>
            {pill.open === null
              ? t('ask.waiting', { agent: waitingAgent ? nameOf(t, waitingAgent) : t('mclist.fallbackAgent') })
              : t(pill.open === 1 ? 'ask.openOne' : 'ask.openOther', { n: pill.open })}
          </span>
        </button>
      )}
    </div>
  )
}

function TranscriptSkeleton({ label }: { label: string }) {
  return (
    <div className="nx-transcript nx-transcript--skel" role="status" aria-busy="true" aria-label={label}>
      {[62, 38, 74, 50].map((w, i) => (
        <div key={i} className="nx-msg" data-mine={i === 2 || undefined}>
          <div className="nx-msg__gutter">{i !== 2 && <span className="nx-skel" style={{ width: 28, height: 28, borderRadius: 999 }} />}</div>
          <div className="nx-msg__col"><span className="nx-skel" style={{ width: `${w}%`, height: 36, borderRadius: 18 }} /></div>
        </div>
      ))}
    </div>
  )
}
