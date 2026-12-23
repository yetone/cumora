/**
 * Transcript. Rendering budget rules:
 *  - Virtuoso mounts only what is near the viewport; rows are memoized on the
 *    message object, which the store replaces only when that message changes.
 *  - Streaming replies live in the list footer and subscribe to their own
 *    slice, so a token stream re-renders one bubble, not the list. Who is at
 *    work shows over the composer (WorkingHeads), not in the list.
 *  - Entrance motion is CSS on transform/opacity/clip-path and plays once per
 *    message per session, so scrolling back never replays it.
 */
import { forwardRef, memo, useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type MutableRefObject, type ReactNode } from 'react'
import { Virtuoso, type ListRange, type ScrollerProps, type VirtuosoHandle } from 'react-virtuoso'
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
import { discardFailedMessage, retryFailedMessage, toggleReaction, useMessages, VIRTUOSO_FIRST_INDEX_BASE } from '@/stores/messages'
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
import { failureDetail, failureReason, failureText } from './failures'
import { buildItems, floatingDay, hiddenFromTranscript, listAnchor, loadOlderUntilShown, rowMessages, TALK_KINDS, type DayPill, type Item, type Pos, type Stamp } from './model'
import { holdsRows, NoticeRun, openedStarts } from './NoticeRun'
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

/* ── Live footer: streaming → final message ─────────────────────────── */
function LiveBubble({ authorId, body }: { authorId: string; body: string }) {
  const p = useParticipants((s) => s.byId[authorId])
  if (!p) return null
  return (
    <div className="nx-msg nx-msg--live" data-pos="single" data-fresh="reveal">
      <div className="nx-msg__gutter">
        <Avatar p={p} size={28} presence />
      </div>
      <div className="nx-msg__col">
        <div className="nx-msg__row">
          <div className="nx-bubble">
            <div className="nx-bubble__text nx-stream">{body}<span className="nx-caret" aria-hidden /></div>
          </div>
        </div>
      </div>
    </div>
  )
}

function LiveFooter({ convoId, onChange }: { convoId: string; onChange: (grew: boolean) => void }) {
  const streaming = useMessages((s) => s.streaming)
  const live = useMemo(() => Object.entries(streaming)
    .filter(([, x]) => x.conversationId === convoId)
    .map(([id, x]) => { streamed.add(id); return x }), [streaming, convoId])
  const sig = live.map((l) => `${l.authorId}:${l.body.length}`).join('|')
  const count = useRef(0)
  useEffect(() => {
    onChange(live.length !== count.current)
    count.current = live.length
  }, [sig, live.length, onChange])
  if (live.length === 0) return null
  return <>{live.map((l) => <LiveBubble key={l.authorId} authorId={l.authorId} body={l.body} />)}</>
}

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
function DayChip({ day, prev, label, watch }: { day: number; prev: number | null; label: string; watch: DayFloat['watch'] }) {
  const pill = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const el = pill.current
    return el ? watch(el, day, prev) : undefined
  }, [watch, day, prev])
  return <div className="nx-day"><span ref={pill}>{label}</span></div>
}

/* ── List ───────────────────────────────────────────────────────────── */
interface ListContext {
  convoId: string
  bottomInset: number
  onLiveChange: (grew: boolean) => void
  loadingOlder: boolean
  hasMore: boolean
  loadingLabel: string
  beginning: string
  olderRetry: { text: string; run: () => void } | null
  floatRef: (el: HTMLSpanElement | null) => void
}

// Module-level so Virtuoso never sees new component types: a fresh Footer
// function per render would remount the streaming bubbles.
const LIST_COMPONENTS = {
  // The floating day hangs from a sticky zero-height anchor inside the scroller,
  // so it centers on the same width as the in-flow chips even beside a classic scrollbar.
  Scroller: forwardRef<HTMLDivElement, ScrollerProps & { context?: ListContext }>(function Scroller({ children, context, ...props }, ref) {
    return (
      <div {...props} ref={ref}>
        <div className="nx-day-float" aria-hidden="true"><span ref={context?.floatRef} /></div>
        {children}
      </div>
    )
  }),
  Header: ({ context }: { context?: ListContext }) => (
    <div className="nx-transcript__head">
      {context?.loadingOlder ? <Spinner label={context.loadingLabel} /> : context?.olderRetry
        ? <button type="button" className="nx-btn nx-btn--outline" onClick={context.olderRetry.run}>{context.olderRetry.text}</button>
        : context && !context.hasMore ? <span>{context.beginning}</span> : null}
    </div>
  ),
  Footer: ({ context }: { context?: ListContext }) => (
    <div style={{ paddingBottom: context?.bottomInset ?? 0 }}>
      {context && <LiveFooter convoId={context.convoId} onChange={context.onLiveChange} />}
    </div>
  ),
}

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
  const ref = useRef<VirtuosoHandle>(null)
  const [atBottom, setAtBottom] = useState(true)
  // Messages from others that arrived below the view; the list never scrolls
  // to them by itself, so the button to the latest counts them.
  const [unseen, setUnseen] = useState(0)
  const newest = useRef(raw.at(-1)?.id ?? null)
  useEffect(() => {
    const before = newest.current
    newest.current = raw.at(-1)?.id ?? null
    if (atBottom) {
      setUnseen(0)
      return
    }
    const from = before ? raw.findIndex((m) => m.id === before) : -1
    if (from < 0) return
    const fresh = raw.slice(from + 1).filter((m) => m.authorId !== me && TALK_KINDS.has(m.kind) && !hiddenFromTranscript(m)).length
    if (fresh > 0) setUnseen((n) => n + fresh)
  }, [raw, atBottom, me])
  // openedStarts is left out of the dependencies on purpose. A failure enters it
  // only when it already starts its line, so adding it changes none of the rows
  // drawn now. The rows it affects come with an older page, which changes raw,
  // and that rebuild reads the set as it is then.
  const items = useMemo(() => buildItems(raw, me, (id) => !!byId[id], openedStarts, isAnswer), [raw, me, byId])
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

  // Rows fold messages together, so Virtuoso's anchor is counted from the
  // first row this list showed (listAnchor), not from the store's messages.
  const anchorId = useRef<string | null>(null)
  const anchor = listAnchor(items, anchorId.current)
  anchorId.current = anchor.id
  const firstItemIndex = VIRTUOSO_FIRST_INDEX_BASE - anchor.index

  const [float] = useState(createDayFloat)
  float.label = (day) => dayLabel(new Date(day), locale, t('msg.today'), t('msg.yesterday'))
  // Virtuoso's indexes count from firstItemIndex; the callbacks below read the current rows.
  const itemsRef = useRef(items)
  itemsRef.current = items
  const firstRef = useRef(firstItemIndex)
  firstRef.current = firstItemIndex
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
  const range = useRef<ListRange | null>(null)
  const [away, recheckAway] = useAway(scroller, pillId, () => {
    const index = itemsRef.current.findIndex((it) => it.type === 'msg' && it.msg.id === pillId)
    return range.current !== null && index + firstRef.current > range.current.endIndex
  }, bottomInset)

  const onRange = useCallback((r: ListRange) => {
    const list = itemsRef.current
    const from = r.startIndex - firstRef.current
    // Rows that cross a day mount that day's chip, which reports itself.
    let day: number | null = list[from] ? startOfDay(list[from].at) : null
    for (let i = from; day !== null && i <= r.endIndex - firstRef.current; i++) if (list[i]?.day) day = null
    float.range(day)
    range.current = r
    requestAnimationFrame(recheckAway)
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
  /** One older page; false when it brought nothing although more was said to be there. */
  const loadPage = useCallback(async () => {
    const before = useMessages.getState().byConvo[convoId]?.[0]?.id
    await useMessages.getState().loadOlder(convoId)
    const after = useMessages.getState()
    const failed = !!after.hasMoreOlder[convoId] && before === after.byConvo[convoId]?.[0]?.id
    if (mounted.current) setOlderFailed(failed)
    return !failed
  }, [convoId])
  const showOlder = useCallback(() => {
    if (paging.current) return paging.current
    // Rows that do not fill the view yet sit at the bottom, and so must the
    // newest row after paging: prepended rows are measured after they land.
    const pinned = atBottomRef.current
    const run = loadOlderUntilShown(
      () => {
        const dm = useMessages.getState()
        return { messages: dm.byConvo[convoId] ?? EMPTY, hasOlder: dm.hasMoreOlder[convoId] ?? false }
      },
      (messages) => buildItems(messages, me, (id) => !!useParticipants.getState().byId[id], openedStarts, isAnswer),
      async () => { await loadPage() },
      () => mounted.current,
    ).then((changed) => {
      if (changed && pinned && mounted.current && !useApp.getState().pendingJumpMessageId) ref.current?.scrollToIndex({ index: 'LAST', align: 'end' })
      return changed
    }).finally(() => { paging.current = null })
    paging.current = run
    return run
  }, [convoId, me, loadPage])
  // Virtuoso asks for older rows only from a row it shows. A room whose newest
  // page is all hidden (authors not loaded) pages back to a row to draw.
  const empty = items.length === 0
  useEffect(() => {
    if (loaded && empty && hasMore && !olderFailed && !loadingOlder && !paging.current) void showOlder()
  }, [showOlder, loaded, empty, hasMore, olderFailed, loadingOlder])

  // Streaming bubbles grow the footer, which Virtuoso's followOutput does not
  // watch; keep the bottom pinned while the user is there. A new bubble glides
  // into view; token growth follows instantly so the text never lags behind.
  const atBottomRef = useRef(true)
  atBottomRef.current = atBottom && !pendingJump
  // Stable: Virtuoso re-runs its scroller effect, and with it this callback, whenever it changes.
  const onScroller = useCallback((el: HTMLElement | Window | null) => {
    scroller.current = el instanceof HTMLElement ? el : null
    float.root(scroller.current)
  }, [float])
  const onLiveChange = useCallback((grew: boolean) => {
    if (!atBottomRef.current || holdsRows()) return
    requestAnimationFrame(() => {
      if (!atBottomRef.current || holdsRows()) return
      const el = scroller.current
      if (el) el.scrollTo({ top: el.scrollHeight, behavior: grew ? 'smooth' : 'auto' })
    })
  }, [])

  // After a send the newest message comes into view, even when the person had
  // scrolled up to read: two frames, so Virtuoso has measured the new row.
  useEffect(() => {
    latest.current = () => requestAnimationFrame(() => requestAnimationFrame(() => {
      ref.current?.scrollToIndex({ index: 'LAST', align: 'end', behavior: 'smooth' })
    }))
    return () => { latest.current = null }
  }, [latest])

  // The keyboard coming up (a phone) shrinks the view; the newest message
  // stays in it while the person types.
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const onResize = () => {
      if (atBottomRef.current && document.activeElement?.closest('.nx-composer__input')) ref.current?.scrollToIndex({ index: 'LAST', align: 'end' })
    }
    vv.addEventListener('resize', onResize)
    return () => vv.removeEventListener('resize', onResize)
  }, [])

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
    // Let Virtuoso apply the prepend. Jump straight to a distant, unmounted
    // target so scrolling through many pages doesn't outlast the highlight.
    const frame = requestAnimationFrame(() => ref.current?.scrollToIndex({
      index, align: 'center', behavior: document.getElementById(`m-${targetId}`) ? 'smooth' : 'auto',
    }))
    const deadline = Date.now() + 1200
    let timer: number
    const flash = () => {
      const el = document.getElementById(`m-${targetId}`)
      if (el) {
        el.classList.add('nx-flash')
        window.setTimeout(() => el.classList.remove('nx-flash'), 1400)
      } else if (Date.now() < deadline) {
        // Opening a room positions its first measured page at the bottom.
        // That measurement can finish after the first scroll request.
        ref.current?.scrollToIndex({ index, align: 'center', behavior: 'auto' })
        timer = window.setTimeout(flash, 60)
        return
      }
      useApp.getState().clearPendingJump()
    }
    timer = window.setTimeout(flash, 80)
    return () => { cancelAnimationFrame(frame); window.clearTimeout(timer) }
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
    if (index >= 0) ref.current?.scrollToIndex({ index, align: 'center', behavior: 'smooth' })
    // Keyed on the hit alone: new messages arriving must not yank the view back.
  }, [currentHit])

  const renderItem = useCallback((index: number, it: Item): ReactNode => {
    const before = it.day ? itemsRef.current[index - firstRef.current - 1] : undefined
    const sep = it.day
      ? <DayChip day={startOfDay(it.day)} prev={before ? startOfDay(before.at) : null} label={dayLabel(it.day, locale, t('msg.today'), t('msg.yesterday'))} watch={float.watch} />
      : it.pause !== null
        ? <div className="nx-pause"><span>{pauseText(t, it.pause)}</span></div>
        : null
    if (it.type === 'work') return <>{sep}<WorkRun item={it} author={byId[it.authorId]} /></>
    if (it.type === 'fail') return <>{sep}<FailureLine item={it} author={byId[it.authorId]} /></>
    const hl = it.key === currentHit ? 'current' : hitSet.has(it.key) ? 'match' : undefined
    if (it.type === 'answer') return <>{sep}<AnswerLine msg={it.msg} author={byId[it.msg.authorId]} rise={isFresh(seen, it.key)} hl={hl} /></>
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
    const fresh = isFresh(seen, it.key) && !streamed.has(it.msg.id)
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
  }, [byId, locale, t, seen, currentHit, hitSet, float, coarse, phone, source, answers])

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
      <Virtuoso
        ref={ref}
        scrollerRef={onScroller}
        // With a mouse, nx-scroll gives it a standard scrollbar, which scrolls
        // on the compositor.
        className="nx-transcript__scroller nx-scroll"
        data={items}
        firstItemIndex={firstItemIndex}
        // Open at the newest message with its bottom edge in view, like every messenger.
        initialTopMostItemIndex={{ index: 'LAST', align: 'end' }}
        alignToBottom
        followOutput={pendingJump ? false : 'smooth'}
        // Rows also grow after layout (a reaction, a loaded image, a link
        // preview) with nothing appended, which followOutput ignores; without
        // this the newest row slides under the composer.
        totalListHeightChanged={() => onLiveChange(true)}
        atBottomThreshold={96}
        atBottomStateChange={setAtBottom}
        startReached={showOlder}
        rangeChanged={onRange}
        // A phone flings fast: more rows above the view are measured before they show.
        increaseViewportBy={{ top: phone ? 2000 : 800, bottom: 400 }}
        defaultItemHeight={64}
        computeItemKey={(_, it) => it.key}
        itemContent={renderItem}
        context={{
          convoId, bottomInset, onLiveChange, loadingOlder, hasMore,
          loadingLabel: t('chat.loadingEarlier'), beginning: t('chat.beginning'), floatRef: float.bind,
          olderRetry: olderFailed ? { text: t('chat.tryAgain'), run: () => void showOlder() } : null,
        }}
        components={LIST_COMPONENTS}
      />
      <button
        type="button"
        className="nx-to-latest"
        data-show={!atBottom || undefined}
        data-count={unseen > 0 || undefined}
        style={floating}
        aria-label={t('msg.latest')}
        onClick={() => ref.current?.scrollToIndex({ index: 'LAST', align: 'end', behavior: 'smooth' })}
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
