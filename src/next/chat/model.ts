/**
 * The transcript's rows, worked out from a room's messages without React or
 * the browser, so tests run it in node.
 */
import type { Message } from '@/types'
import { failureText } from './failures'

/** Tool and thought messages are an agent at work, not conversation. */
const WORK_KINDS = new Set<Message['kind']>(['tool', 'thought'])
const LINE_KINDS = new Set<Message['kind']>(['system', 'whisper-link'])
/** Messages that take a turn in the conversation, which a person reads as a
 *  message. Work steps arrive in bursts while an agent works, and system
 *  lines are not someone talking. */
export const TALK_KINDS = new Set<Message['kind']>(['text', 'attachment', 'email', 'poll'])
/** Consecutive messages closer than this join one bubble group. */
const GROUP_GAP_MS = 5 * 60_000
/** Inside a turn, a message shows its time once the clock reads this many
 *  minutes past the last time shown. Counted in clock minutes, the way a
 *  reader compares two times on screen. */
const STAMP_GAP_MIN = 5
/** A silence at least this long gets a line saying how long it lasted, and ends the turn. */
const PAUSE_MS = 15 * 60_000
const NO_OPENED: ReadonlySet<string> = new Set()

export type Pos = 'single' | 'first' | 'middle' | 'last'
/** Where a message's time shows by default: on the name row that starts a
 *  turn, in the message's own slot, or only on hover or when every time is asked for. */
export type Stamp = 'turn' | 'slot' | 'hidden'

/** `day` marks the first row of a calendar day; `pause` is the silence (ms)
 *  before a row that starts a pause line. A row never has both. */
export type Item =
  | { type: 'msg'; key: string; msg: Message; mine: boolean; pos: Pos; stamp: Stamp; day: Date | null; pause: number | null; at: Date }
  /** One agent's tool and thought messages in a row, drawn as one chip that opens to each step. */
  | { type: 'work'; key: string; authorId: string; msgs: Message[]; day: Date | null; pause: number | null; at: Date }
  /** One agent's engine-failure notices in a row (chat/failures.ts), drawn as one line. */
  | { type: 'fail'; key: string; authorId: string; msgs: Message[]; day: Date | null; pause: number | null; at: Date }
  | { type: 'line'; key: string; msg: Message; day: Date | null; pause: number | null; at: Date }
  | { type: 'answer'; key: string; msg: Message; day: Date | null; pause: number | null; at: Date }

export function createdAt(m: Pick<Message, 'createdAt'>): Date {
  const d = m.createdAt ? new Date(m.createdAt) : null
  return d && !Number.isNaN(d.getTime()) ? d : new Date()
}

export function keyOf(m: Message): string {
  return m.clientId ?? m.id
}

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

/** The ask-again wake (server/src/askAgain.ts) is for its agent alone: no
 *  person sees it or counts it as unread. */
function isAskAgainWake(m: Pick<Message, 'kind' | 'authorId' | 'body'>): boolean {
  if (m.kind !== 'system' || m.authorId !== 'calendar') return false
  try {
    const p = JSON.parse(m.body) as { kind?: unknown; eventKind?: unknown } | null
    return p?.kind === 'calendar_event' && p.eventKind === 'questions'
  } catch {
    return false
  }
}

/** Rows no person sees, as GET /api/conversations skips them: the ask-again
 *  wake, and the reply that sent a secret, which says only what the request's
 *  card already shows. The transcript, the chat list's live patch and the
 *  toasts leave them out. */
export function hiddenFromTranscript(m: Pick<Message, 'kind' | 'authorId' | 'body' | 'answersAsk'>): boolean {
  return m.answersAsk?.kind === 'secret' || isAskAgainWake(m)
}

/**
 * Flatten a transcript into rows: an agent's tool and thought runs collapse
 * into one work row, the first row of each calendar day carries the day
 * separator, a silence of PAUSE_MS or more inside a day carries a pause line,
 * and bubbles from one author in quick succession get first/middle/last
 * positions so their corners group like a messenger.
 *
 * Times: a turn is one sender's unbroken run of messages (a day chip, a pause
 * line or anything that is not a message ends it). Its first message shows its
 * time on the name row; later ones show theirs only once the clock is
 * STAMP_GAP_MIN past the last time shown, so a burst gets one time, not one per line.
 *
 * One agent's engine failures in a row join one line, across pauses but not
 * across days, whose chips would otherwise name the wrong date for the rows
 * after it. A line drawn open takes no more: `opened` holds the first notice
 * of each such line, and each of them starts a line of its own.
 *
 * `known` tells whether an author is loaded. A message from someone not
 * loaded yet is left out until they are; a system or whisper line is drawn
 * without one.
 */
export function buildItems(messages: readonly Message[], meId: string | null, known: (id: string) => boolean, opened: ReadonlySet<string> = NO_OPENED, isAnswer?: (m: Message) => boolean): Item[] {
  const out: Item[] = []
  let prevAt: Date | null = null
  let shownMin = 0
  let outage: Extract<Item, { type: 'fail' }> | undefined
  for (const m of messages) {
    if (hiddenFromTranscript(m)) continue
    const line = LINE_KINDS.has(m.kind)
    if (!line && !known(m.authorId)) continue
    const at = createdAt(m)
    const last = out[out.length - 1]
    const day = last && sameDay(last.at, at) ? null : at
    const pause = prevAt && !day && at.getTime() - prevAt.getTime() >= PAUSE_MS ? at.getTime() - prevAt.getTime() : null
    prevAt = at
    const breaks = day !== null || pause !== null

    if (failureText(m) !== null) {
      // Keyed by its newest failure: an older page joins a failure line at its
      // top, and a key that held would keep the row mounted while the list's
      // anchor looks for the rows added above it.
      if (outage && outage.authorId === m.authorId && sameDay(outage.at, at) && !opened.has(m.id)) {
        outage.msgs.push(m)
        outage.key = `f-${m.id}`
      } else {
        outage = { type: 'fail', key: `f-${m.id}`, authorId: m.authorId, msgs: [m], day, pause, at }
        out.push(outage)
      }
      continue
    }
    outage = undefined
    if (WORK_KINDS.has(m.kind)) {
      if (last?.type === 'work' && last.authorId === m.authorId && !breaks) {
        last.msgs.push(m)
        last.at = at
      } else {
        out.push({ type: 'work', key: `w-${keyOf(m)}`, authorId: m.authorId, msgs: [m], day, pause, at })
      }
      continue
    }
    if (line) {
      out.push({ type: 'line', key: keyOf(m), msg: m, day, pause, at })
      continue
    }
    if (isAnswer?.(m)) {
      out.push({ type: 'answer', key: keyOf(m), msg: m, day, pause, at })
      continue
    }

    const sameSender = last?.type === 'msg' && last.msg.authorId === m.authorId && !breaks
    const joins = sameSender
      && m.kind !== 'poll' && last.msg.kind !== 'poll'
      && at.getTime() - last.at.getTime() < GROUP_GAP_MS
    if (joins && last.type === 'msg') last.pos = last.pos === 'single' ? 'first' : 'middle'
    const min = Math.floor(at.getTime() / 60_000)
    let stamp: Stamp = 'hidden'
    if (!sameSender || min - shownMin >= STAMP_GAP_MIN) {
      stamp = sameSender ? 'slot' : 'turn'
      shownMin = min
    }
    out.push({ type: 'msg', key: keyOf(m), msg: m, mine: m.authorId === meId, pos: joins ? 'last' : 'single', stamp, day, pause, at })
  }
  return out
}

/** The messages a row stands for: a work run's or a failure line's, or its one message. */
export function rowMessages(it: Item): Message[] {
  return it.type === 'work' || it.type === 'fail' ? it.msgs : [it.msg]
}

/** The row holding the message with this id, or -1. A row that gathers
 *  messages changes its key as they join it, so it is found by a message. A
 *  bubble looked up while it waited for its server id had its client id as
 *  its id, so it is also found by that client id once the id changes. */
export function rowIndexOf(items: readonly Item[], id: string): number {
  const at = items.findIndex((it) => rowMessages(it).some((m) => m.id === id))
  return at >= 0 ? at : items.findIndex((it) => rowMessages(it).some((m) => m.clientId === id))
}

/**
 * The transcript's scroll anchor: Virtuoso keeps its place on a prepend only
 * if firstItemIndex drops by exactly the rows added above, so MessageList
 * counts how far the first row it showed has moved down. `id` is that row's
 * first message (null before any row); the result is where it stands now,
 * or, once it is gone, the first row, which becomes the anchor.
 */
export function listAnchor(items: readonly Item[], id: string | null): { id: string | null; index: number } {
  const index = id === null ? -1 : rowIndexOf(items, id)
  if (index >= 0) return { id, index }
  const first = items[0]
  return { id: first ? rowMessages(first)[0].id : null, index: 0 }
}

/** Virtuoso asks for older rows again only once the first row it shows
 *  changes. A page whose messages all join the first row (an agent's long
 *  run of steps) adds no row above it, so this pages on until one does, the
 *  history ends, or a page brings nothing. Resolves whether the rows changed. */
export async function loadOlderUntilShown(
  read: () => { messages: readonly Message[]; hasOlder: boolean },
  build: (messages: readonly Message[]) => Item[],
  loadOlder: () => Promise<void>,
  alive: () => boolean,
): Promise<boolean> {
  let page = read()
  let first = build(page.messages)[0]?.key
  let changed = false
  while (page.hasOlder && alive()) {
    await loadOlder()
    if (!alive()) break
    const next = read()
    if (next.messages[0]?.id === page.messages[0]?.id) break
    const items = build(next.messages)
    if (first === undefined ? items.length > 0 : items.findIndex((it) => it.key === first) > 0) return true
    if (items[0]?.key !== first) changed = true
    first = items[0]?.key
    page = next
  }
  return changed
}

/** A mounted day chip's pill, as the floating day under the header sees it. Days
 *  are local midnights in ms; `prev` is the day of the row before the chip (null
 *  for the first row). `passed`: the pill's top is above the floating pill's
 *  line; `near`: it is close enough below it to need the spot. Null until measured. */
export interface DayPill { day: number; prev: number | null; passed: boolean | null; near: boolean | null }

/**
 * The date the floating pill under the room header shows, for the rows at its
 * line, and whether it shows. The last pill above the line names the day there;
 * with none, the row before the first pill below it does; with no pill mounted,
 * `rangeDay`, the day of the rendered rows (null when they cross a day, whose
 * pill has not reported yet). It steps aside while a pill below the line says
 * the same date or comes up to take the spot. Null means "keep what is on
 * screen": a pill has not been measured yet.
 */
export function floatingDay(pills: Iterable<DayPill>, rangeDay: number | null): { day: number; show: boolean } | null {
  const list = [...pills]
  let above: DayPill | null = null
  let below: DayPill | null = null
  for (const p of list) {
    if (p.passed === null || p.near === null) return null
    if (p.passed) { if (!above || p.day > above.day) above = p }
    else if (!below || p.day < below.day) below = p
  }
  const day = above ? above.day : below ? (below.prev ?? below.day) : rangeDay
  if (day === null) return null
  return { day, show: !list.some((p) => !p.passed && (p.near || p.day === day)) }
}
