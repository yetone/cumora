/**
 * Pure lookups over a room's loaded messages for question cards: which reply
 * answered a card, the card a message draws, which question a quote is about,
 * which question the room's agents wait on, and what a person typed when
 * someone else answered first. Cards ride on message rows (`ask` on the
 * question, `answersAsk` on the reply), so everything here reads messages.
 * Only `choice` cards have a UI: a `secret` or `agent` question and its reply
 * are plain messages.
 */
import type { Message, PublicAsk, QuotedSummary } from '@/types'
import { createdAt, TALK_KINDS } from './model'

/** Whether a message is the reply that answered a question card: buildItems' `isAnswer`. */
export function isAnswer(m: Message): boolean {
  return m.answersAsk?.kind === 'choice'
}

/** A room's loaded answer replies, by the id of the question each answered. */
export type AnswerReplies = ReadonlyMap<string, Message>

export const NO_ANSWER_REPLIES: AnswerReplies = new Map()

/** The room's loaded answer replies. `prev` comes back while it holds the same
 *  replies, so a change elsewhere in the room does not redraw the cards. */
export function answerReplies(messages: readonly Message[], prev: AnswerReplies = NO_ANSWER_REPLIES): AnswerReplies {
  const replies = new Map<string, Message>()
  for (const m of messages) {
    const of = m.answersAsk
    if (of?.kind === 'choice') replies.set(of.questionId, m)
  }
  return replies.size === prev.size && [...replies].every(([q, r]) => prev.get(q)?.id === r.id) ? prev : replies
}

/** The card a message draws under it: its question card, if a choice. A
 *  loaded reply that answered it closes it while the row's own copy is still
 *  open, as it is when a reconnect did not refetch the question's page or
 *  the reply's event came before the card's. An option's answer is the
 *  option's exact text (the server's parseAnswer), so the reply tells which. */
export function cardOf(m: Message, replies: AnswerReplies): PublicAsk | undefined {
  const ask = m.ask
  if (ask?.kind !== 'choice') return undefined
  const reply = replies.get(ask.messageId)
  if (ask.answer || !reply) return ask
  const option = ask.options.indexOf(reply.body)
  return {
    ...ask,
    answer: {
      by: reply.authorId,
      at: createdAt(reply).toISOString(),
      option: option < 0 ? null : option,
      text: option < 0 ? reply.body : null,
      messageId: reply.id,
    },
  }
}

/** The question a quote is about, when the quoted message asks it or
 *  answered it: from the loaded rows, or from the quote's own `question` when
 *  the quoted row is not loaded, which cannot tell a choice from another kind. */
export function questionOf(messages: readonly Message[], quoted: QuotedSummary | undefined): { messageId: string; question: string } | undefined {
  if (!quoted) return undefined
  const row = messages.find((m) => m.id === quoted.id)
  if (!row) return quoted.question ? { messageId: quoted.id, question: quoted.question } : undefined
  if (row.ask) return row.ask.kind === 'choice' ? { messageId: row.id, question: row.ask.question } : undefined
  const of = row.answersAsk
  if (of?.kind !== 'choice') return undefined
  const question = messages.find((m) => m.id === of.questionId)?.ask?.question ?? quoted.question
  return question ? { messageId: of.questionId, question } : undefined
}

/** What a person tried to send when someone else answered first: the try
 *  that lost the race (`lost`), else what they were still typing. Never my
 *  own answer: a retry after a lost response finds the card answered by me. */
export function unsentAnswer(answeredBy: string, me: string | null, lost: string | null, draft: string): string | null {
  if (answeredBy === me) return null
  return lost ?? (draft.trim() || null)
}

/** The question the room's agents wait for: each agent's newest question in
 *  the room is a candidate, and of those still open, the newest wins. An
 *  older question its agent asked past keeps its card but not the pill. The
 *  candidates are per agent because one agent asking says nothing about
 *  another's question. Left out are questions someone dismissed, questions a
 *  person answered with a reply quoting them (which the card's own answer
 *  is), and questions whose agent spoke after a person wrote past them
 *  (`talk.heard`): people mostly answer in their own words or move on, and
 *  the agent went on from there. */
export function waitingQuestion(messages: readonly Message[], talk: RoomTalk): PublicAsk | undefined {
  const latest = new Map<string, { ask: PublicAsk; at: number }>()
  for (const m of messages) {
    const ask = m.ask
    if (ask?.kind !== 'choice') continue
    const at = createdAt(m).getTime()
    const seen = latest.get(ask.agentId)
    if (!seen || at >= seen.at) latest.set(ask.agentId, { ask, at })
  }
  let newest: { ask: PublicAsk; at: number } | undefined
  for (const c of latest.values()) {
    const { ask, at } = c
    if (ask.answer || ask.dismissed || talk.quoted.has(ask.messageId) || (talk.heard.get(ask.agentId) ?? 0) > at) continue
    if (!newest || at >= newest.at) newest = c
  }
  return newest?.ask
}

/** What a room's messages tell waitingQuestion (roomTalk). */
export interface RoomTalk {
  /** What people's replies quote. */
  quoted: ReadonlySet<string>
  /** Per agent, the time (ms) of the newest person's message it has spoken after. */
  heard: ReadonlyMap<string, number>
}

/** RoomTalk from a room's messages, in order. Only conversation counts
 *  (TALK_KINDS): an agent's work rows can come from the very turn it asked
 *  in, before it read anything. The agent speaking is what counts, not the
 *  person alone: in a room with several agents a person may be writing to
 *  another one. */
export function roomTalk(messages: readonly Message[], isPerson: (authorId: string) => boolean): RoomTalk {
  const quoted = new Set<string>()
  const heard = new Map<string, number>()
  let person = 0
  for (const m of messages) {
    if (!TALK_KINDS.has(m.kind)) continue
    if (isPerson(m.authorId)) {
      if (m.quotedMessageId) quoted.add(m.quotedMessageId)
      person = createdAt(m).getTime()
    } else if (person) heard.set(m.authorId, person)
  }
  return { quoted, heard }
}
