import type { Message, PublicAsk, QuotedSummary } from '@/types'
import { createdAt, TALK_KINDS } from './model'

export function isAnswer(m: Message): boolean {
  return m.answersAsk?.kind === 'choice'
}

export type AnswerReplies = ReadonlyMap<string, Message>

export const NO_ANSWER_REPLIES: AnswerReplies = new Map()

export function answerReplies(messages: readonly Message[], prev: AnswerReplies = NO_ANSWER_REPLIES): AnswerReplies {
  const replies = new Map<string, Message>()
  for (const m of messages) {
    const of = m.answersAsk
    if (of?.kind === 'choice') replies.set(of.questionId, m)
  }
  return replies.size === prev.size && [...replies].every(([q, r]) => prev.get(q)?.id === r.id) ? prev : replies
}

export function cardOf(m: Message, reply: Message | undefined): PublicAsk | undefined {
  const ask = m.ask
  if (ask?.kind !== 'choice') return undefined
  if (ask.answer || !reply) return ask
  // The server posts a picked option's exact text as the reply (parseAnswer in server/src/asks.ts).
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

export function questionOf(messages: readonly Message[], quoted: QuotedSummary | undefined): { messageId: string; question: string } | undefined {
  if (!quoted) return undefined
  const row = messages.find((m) => m.id === quoted.id)
  // The server's quoted.question carries no kind, so an unloaded quote of a secret or agent card reads as a question.
  if (!row) return quoted.question ? { messageId: quoted.id, question: quoted.question } : undefined
  if (row.ask) return row.ask.kind === 'choice' ? { messageId: row.id, question: row.ask.question } : undefined
  const of = row.answersAsk
  if (of?.kind !== 'choice') return undefined
  const question = messages.find((m) => m.id === of.questionId)?.ask?.question ?? quoted.question
  return question ? { messageId: of.questionId, question } : undefined
}

export function unsentAnswer(answeredBy: string, me: string | null, lost: string | null, draft: string): string | null {
  if (answeredBy === me) return null
  return lost ?? (draft.trim() || null)
}

export function waitingQuestion(messages: readonly Message[], talk: RoomTalk, present: (agentId: string) => boolean): PublicAsk | undefined {
  const latest = new Map<string, { ask: PublicAsk; at: number }>()
  for (const m of messages) {
    const ask = m.ask
    if (ask?.kind !== 'choice' || !present(ask.agentId)) continue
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

export function roomPill(
  waitingId: string | null, openAsks = 0, firstOpenAsk?: string,
): { messageId: string; open: number | null } | null {
  if (waitingId) return { messageId: waitingId, open: null }
  return openAsks > 0 && firstOpenAsk ? { messageId: firstOpenAsk, open: openAsks } : null
}

export interface RoomTalk {
  quoted: ReadonlySet<string>
  heard: ReadonlyMap<string, number>
}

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
