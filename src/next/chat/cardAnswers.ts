import type { AgentChangeCode, AgentChangeRefusal, SecretCode } from '@/api/client'
import type { MessageKey } from '@/lib/i18n'
import type { Message, PublicAsk, QuotedSummary } from '@/types'
import { APPROVED, REJECTED } from '../../../shared/agentChange'
import { createdAt, TALK_KINDS } from './model'

const REFUSALS: Record<AgentChangeCode, MessageKey> = {
  wrong_kind: 'agentChange.wrongKind',
  too_long: 'agentChange.tooLong',
  not_decider: 'agentChange.onlyAdmins',
  not_found: 'agentChange.notFound',
  decided: 'agentChange.decidedFirst',
  rejected_while_applying: 'agentChange.appliedAfterReject',
  changed: 'agentChange.changed',
  no_computer: 'agentChange.noComputer',
  gone: 'agentChange.gone',
  editor_refused: 'agentChange.editorRefused',
}

const FIELDS: Partial<Record<string, MessageKey>> = {
  name: 'agentChange.fieldName',
  style: 'agentChange.fieldStyle',
  engine: 'agentChange.fieldEngine',
  model: 'agentChange.fieldModel',
}

/** Why an agent request's call was refused, in the reader's language; the
 *  generic failure when the server sent no code it knows. */
export function refusalText(
  t: (key: MessageKey, vars?: Record<string, string>) => string, locale: string, refusal: AgentChangeRefusal | null,
): string {
  const key = refusal && REFUSALS[refusal.code]
  if (!refusal || !key) return t('agentChange.failed')
  if (refusal.code !== 'changed') return t(key)
  const fields = refusal.fields.map((f) => { const name = FIELDS[f]; return name ? t(name) : f })
  return t(key, { fields: new Intl.ListFormat(locale).format(fields) })
}

const SECRET_REFUSALS: Record<Exclude<SecretCode, 'decided'>, MessageKey> = {
  wrong_kind: 'secret.wrongKind',
  empty: 'secret.empty',
  too_long: 'secret.tooLong',
  not_found: 'secret.notFound',
  agent_left: 'secret.left',
  secrets_disabled: 'secret.disabled',
}

/** Why a secret was not sent, from the refusal's `code`; the generic failure
 *  for a code this build does not know, or none (a dropped connection, a
 *  proxy's error page). */
export function secretRefusal(code: unknown): MessageKey {
  return typeof code === 'string' && Object.hasOwn(SECRET_REFUSALS, code) ? SECRET_REFUSALS[code as keyof typeof SECRET_REFUSALS] : 'ask.failed'
}

export function isAnswer(m: Message): boolean {
  return m.answersAsk !== undefined
}

export type AnswerReplies = ReadonlyMap<string, Message>

export const NO_ANSWER_REPLIES: AnswerReplies = new Map()

/** Each card's answer reply, by its question. The first one wins: a request
 *  rejected while an approval applied also gets the approver's reply, after
 *  the one that closed it. */
export function answerReplies(messages: readonly Message[], prev: AnswerReplies = NO_ANSWER_REPLIES): AnswerReplies {
  const replies = new Map<string, Message>()
  for (const m of messages) {
    const of = m.answersAsk
    if (of && isAnswer(m) && !replies.has(of.questionId)) replies.set(of.questionId, m)
  }
  return replies.size === prev.size && [...replies].every(([q, r]) => prev.get(q)?.id === r.id) ? prev : replies
}

// The server's reply text: a picked option's exact text (parseAnswer in
// server/src/asks.ts), and "Rejected." or "Rejected. <reason>" for a rejected agent request.
const REJECTED_REPLY = /^Rejected\.(?: (.+))?$/s

function pickOf(ask: PublicAsk, body: string): { option: number | null; text: string | null } {
  if (ask.kind === 'secret') return { option: null, text: null }
  if (ask.kind === 'agent') {
    const rejected = REJECTED_REPLY.exec(body)
    return rejected ? { option: REJECTED, text: rejected[1] ?? null } : { option: APPROVED, text: body }
  }
  const option = ask.options.indexOf(body)
  return option < 0 ? { option: null, text: body } : { option, text: null }
}

export function cardOf(m: Message, reply: Message | undefined): PublicAsk | undefined {
  const ask = m.ask
  if (!ask || ask.answer || !reply) return ask
  return { ...ask, answer: { by: reply.authorId, at: createdAt(reply).toISOString(), ...pickOf(ask, reply.body), messageId: reply.id } }
}

export function questionOf(messages: readonly Message[], quoted: QuotedSummary | undefined): { messageId: string; question: string } | undefined {
  if (!quoted) return undefined
  const row = messages.find((m) => m.id === quoted.id)
  if (!row) return quoted.question && quoted.questionKind === 'choice' ? { messageId: quoted.id, question: quoted.question } : undefined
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
