import type { PoolClient } from 'pg'
import { APPROVED, REJECTED } from '../../shared/agentChange.js'
import type { AgentChangeRequest } from './agentChanges.js'
import { pool } from './db/pool.js'
import {
  HttpError, afterTextMessageCommitted, announceTextMessage, insertTextMessage, lockAuthorAndRoom,
  type TextMessageDraft,
} from './messages.js'
import { CH_ASKS } from './redis.js'
import { enqueueBroadcast, nudgeRealtimeOutbox, type Queryable } from './realtime-outbox.js'
import { redact } from './redact.js'

export type AskKind = 'choice' | 'secret' | 'agent'

export interface PublicAsk {
  messageId: string
  conversationId: string
  agentId: string
  kind: AskKind
  question: string
  options: string[]
  createdAt: string
  answer: { by: string; at: string; option: number | null; text: string | null; messageId: string } | null
  dismissed: { by: string; at: string; reason: string | null } | null
  takenAt: string | null
  rev: number
}

export interface OpenAskCounts {
  members: number
  deciders: number
  firstMember: string | null
  firstDecider: string | null
}

export interface OpenQuestion {
  messageId: string
  conversationId: string
  createdAt: Date
  question: string
  options: string[]
}

export const MAX_ANSWER = 4000
export const MAX_QUESTION = 280
export const MAX_OPTION = 120
export const MAX_OPTIONS = 8
export const MAX_REASON = 200

export const PUBLIC_ASK = `jsonb_build_object(
  'messageId', a.message_id,
  'conversationId', a.conversation_id,
  'agentId', a.agent_id,
  'kind', a.kind,
  'question', a.question,
  'options', a.options,
  'createdAt', a.created_at,
  'answer', CASE WHEN a.answered_at IS NULL THEN NULL ELSE jsonb_build_object(
    'by', a.answered_by, 'at', a.answered_at, 'option', a.answer_option,
    'text', a.answer_text, 'messageId', a.answer_message_id) END,
  'dismissed', CASE WHEN a.dismissed_at IS NULL THEN NULL ELSE jsonb_build_object(
    'by', a.dismissed_by, 'at', a.dismissed_at, 'reason', a.dismissed_reason) END,
  'takenAt', a.taken_at,
  'rev', a.rev
)`

export const ASK_ROW_COLUMNS = `CASE WHEN a.message_id IS NULL THEN NULL ELSE ${PUBLIC_ASK} END AS "ask",
  CASE WHEN q.message_id IS NULL THEN NULL
       ELSE jsonb_build_object('questionId', q.message_id, 'kind', q.kind) END AS "answersAsk"`

export const ASK_ROW_JOINS = `LEFT JOIN message_asks a ON a.message_id = m.id
  LEFT JOIN message_asks q ON q.answer_message_id = m.id`

export const OPEN_ASK_COUNTS_SQL = `
SELECT a.conversation_id AS "conversationId",
       (COUNT(*) FILTER (WHERE a.kind IN ('choice', 'secret')))::int AS members,
       COUNT(*)::int AS deciders,
       (array_agg(a.message_id ORDER BY a.created_at, a.message_id)
          FILTER (WHERE a.kind IN ('choice', 'secret')))[1] AS "firstMember",
       (array_agg(a.message_id ORDER BY a.created_at, a.message_id))[1] AS "firstDecider"
  FROM message_asks a
  JOIN conversation_members cm
    ON cm.conversation_id = a.conversation_id
   AND cm.company_id = a.company_id
   AND cm.participant_id = a.agent_id
  JOIN participants p
    ON p.id = a.agent_id
   AND p.company_id = a.company_id
   AND p.kind = 'agent'
   AND p.departed_at IS NULL
 WHERE a.conversation_id = ANY($1::text[])
   AND a.answered_at IS NULL
   AND a.dismissed_at IS NULL
 GROUP BY a.conversation_id`

export async function openCounts(db: Queryable, conversationId: string): Promise<OpenAskCounts> {
  const { rows: [open] } = await db.query<OpenAskCounts>(OPEN_ASK_COUNTS_SQL, [[conversationId]])
  return {
    members: open?.members ?? 0,
    deciders: open?.deciders ?? 0,
    firstMember: open?.firstMember ?? null,
    firstDecider: open?.firstDecider ?? null,
  }
}

export const OPEN_QUESTION_COLUMNS = `a.message_id AS "messageId", a.conversation_id AS "conversationId",
       a.created_at AS "createdAt", a.question, a.options`

export const OPEN_QUESTION_ROWS = `FROM message_asks a
  JOIN conversation_members cm
    ON cm.conversation_id = a.conversation_id
   AND cm.company_id = a.company_id
   AND cm.participant_id = a.agent_id
 WHERE a.kind = 'choice' AND a.answered_at IS NULL AND a.dismissed_at IS NULL`

export async function openQuestions(
  db: Queryable, companyId: string, agentId: string, conversationId: string | null,
): Promise<OpenQuestion[]> {
  const { rows } = await db.query<OpenQuestion>(
    `SELECT ${OPEN_QUESTION_COLUMNS}
       ${OPEN_QUESTION_ROWS}
        AND a.company_id = $1 AND a.agent_id = $2
        AND ($3::text IS NULL OR a.conversation_id = $3)
      ORDER BY a.created_at, a.message_id`,
    [companyId, agentId, conversationId],
  )
  return rows
}

export function parseAnswer(
  body: unknown,
  options: readonly string[],
): { body: string; pick: { option: number | null; text: string | null } } {
  const { option, text } = (body ?? {}) as { option?: unknown; text?: unknown }
  let index = option
  if (typeof text === 'string') {
    const words = text.trim()
    if (!words || words.length > MAX_ANSWER) throw new HttpError(400, `text must be 1 to ${MAX_ANSWER} characters`)
    index = options.findIndex((o) => o.toLowerCase() === words.toLowerCase())
    if (index === -1) return { body: words, pick: { option: null, text: words } }
  }
  if (typeof index === 'number' && Number.isInteger(index) && index >= 0 && index < options.length) {
    return { body: options[index], pick: { option: index, text: null } }
  }
  throw new HttpError(400, 'option must be the index of one of the options')
}

interface AskAction {
  messageId: string
  companyId: string
  personId: string
}

export class AskConflict extends HttpError {
  constructor(message: string, public ask: PublicAsk) { super(409, message) }
}

const notFound = () => new HttpError(404, 'not found')

export async function findAsk(
  { messageId, companyId, personId }: AskAction,
): Promise<{ ask: PublicAsk; changeRequest: AgentChangeRequest | null }> {
  const { rows } = await pool.query<{ ask: PublicAsk; changeRequest: AgentChangeRequest | null }>(
    `SELECT ${PUBLIC_ASK} AS ask, a.change_request AS "changeRequest"
       FROM message_asks a
       JOIN conversation_members cm
         ON cm.conversation_id = a.conversation_id
        AND cm.company_id = a.company_id
        AND cm.participant_id = $3
      WHERE a.message_id = $1 AND a.company_id = $2`,
    [messageId, companyId, personId],
  )
  if (!rows[0]) throw notFound()
  return rows[0]
}

export async function inAskTransaction<T>(
  { messageId, companyId, personId }: AskAction,
  conversationId: string,
  write: (client: PoolClient, locked: PublicAsk) => Promise<T>,
): Promise<T> {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await lockAuthorAndRoom(client, { conversationId, companyId, authorId: personId }).catch((e: unknown) => {
      throw e instanceof HttpError && e.status === 403 ? notFound() : e
    })
    const { rows } = await client.query<{ ask: PublicAsk }>(
      `SELECT ${PUBLIC_ASK} AS ask
         FROM message_asks a
        WHERE a.message_id = $1 AND a.company_id = $2 AND a.conversation_id = $3
        FOR UPDATE`,
      [messageId, companyId, conversationId],
    )
    if (!rows[0]) throw notFound()
    const result = await write(client, rows[0].ask)
    await client.query('COMMIT')
    nudgeRealtimeOutbox()
    return result
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    client.release()
  }
}

async function announceAsk(client: PoolClient, companyId: string, ask: PublicAsk): Promise<void> {
  await enqueueBroadcast(client, CH_ASKS, {
    type: 'ask.updated',
    companyId,
    conversationId: ask.conversationId,
    messageId: ask.messageId,
    ask,
    open: await openCounts(client, ask.conversationId),
  })
}

export async function createAsk(
  client: PoolClient,
  { messageId, companyId, conversationId, agentId, question, options, changeRequest }: {
    messageId: string; companyId: string; conversationId: string; agentId: string; question: string; options: string[]
    changeRequest?: AgentChangeRequest
  },
): Promise<PublicAsk> {
  const { rows } = await client.query<{ ask: PublicAsk }>(
    `INSERT INTO message_asks AS a (message_id, company_id, conversation_id, agent_id, kind, question, options, change_request)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)
     RETURNING ${PUBLIC_ASK} AS ask`,
    [messageId, companyId, conversationId, agentId, changeRequest ? 'agent' : 'choice', question, JSON.stringify(options),
      changeRequest ? JSON.stringify(changeRequest) : null],
  )
  const { ask } = rows[0]
  await announceAsk(client, companyId, ask)
  return ask
}

function replyDraft(action: AskAction, conversationId: string, body: string): TextMessageDraft {
  return {
    conversationId,
    companyId: action.companyId,
    authorId: action.personId,
    body,
    attachments: [],
    quotedMessageId: action.messageId,
    clientId: null,
  }
}

async function insertReply(client: PoolClient, action: AskAction, draft: TextMessageDraft) {
  const written = await insertTextMessage(client, draft)
  if (written.resolvedQuotedId !== action.messageId) {
    throw new Error(`the answer to ${action.messageId} did not quote it`)
  }
  return written
}

async function postAnswer(
  client: PoolClient,
  action: AskAction,
  draft: TextMessageDraft,
  pick: { option: number | null; text: string | null },
): Promise<{ ask: PublicAsk; replyId: string }> {
  const written = await insertReply(client, action, draft)
  const { rows } = await client.query<{ ask: PublicAsk }>(
    `UPDATE message_asks a
        SET answered_by = $2, answered_at = NOW(), answer_option = $3, answer_text = $4,
            answer_message_id = $5, rev = a.rev + 1
      WHERE a.message_id = $1
      RETURNING ${PUBLIC_ASK} AS ask`,
    [action.messageId, action.personId, pick.option, pick.text, written.persisted.id],
  )
  const { ask } = rows[0]
  await announceAsk(client, action.companyId, ask)
  await announceTextMessage(client, draft, written, { questionId: ask.messageId, kind: ask.kind })
  return { ask, replyId: written.persisted.id }
}

export async function answerAsk(
  action: AskAction & { input: unknown },
): Promise<{ ask: PublicAsk; replyId: string }> {
  const { ask: target } = await findAsk(action)
  if (target.kind !== 'choice') throw new HttpError(400, `${target.kind} cards do not take an answer`)
  const reply = parseAnswer(action.input, target.options)
  const draft = replyDraft(action, target.conversationId, reply.body)
  const answered = await inAskTransaction(action, target.conversationId, async (client, locked) => {
    if (locked.answer) throw new AskConflict('someone answered first', locked)
    return postAnswer(client, action, draft, reply.pick)
  })
  afterTextMessageCommitted(draft, answered.replyId)
  return answered
}

export async function decideAgentAsk(
  action: AskAction,
  conversationId: string,
  decision: { body: string; option: typeof APPROVED | typeof REJECTED; text: string | null },
): Promise<{ ask: PublicAsk; replyId: string; rejectedFirst: boolean }> {
  const draft = replyDraft(action, conversationId, decision.body)
  const decided = await inAskTransaction(action, conversationId, async (client, locked) => {
    if (!locked.answer) return { ...await postAnswer(client, action, draft, decision), rejectedFirst: false }
    if (decision.option !== APPROVED || locked.answer.option !== REJECTED) {
      throw new AskConflict('it was approved or rejected first', locked)
    }
    const written = await insertReply(client, action, draft)
    await announceTextMessage(client, draft, written)
    return { ask: locked, replyId: written.persisted.id, rejectedFirst: true }
  })
  afterTextMessageCommitted(draft, decided.replyId)
  return decided
}

export async function dismissAsk(action: AskAction): Promise<{ ask: PublicAsk }> {
  const { ask: target } = await findAsk(action)
  if (target.kind !== 'choice') throw new HttpError(400, `${target.kind} cards cannot be dismissed`)
  return inAskTransaction(action, target.conversationId, async (client, locked) => {
    if (locked.answer || locked.dismissed) throw new AskConflict('it was answered or dismissed first', locked)
    return { ask: await markDismissed(client, action, null) }
  })
}

export async function closeAsk(
  { messageId, companyId, agentId, reason }: { messageId: string; companyId: string; agentId: string; reason: string | null },
): Promise<{ ask: PublicAsk; closed: boolean }> {
  const action = { messageId, companyId, personId: agentId }
  const { ask: target } = await findAsk(action)
  return inAskTransaction(action, target.conversationId, async (client, locked) => {
    if (locked.kind !== 'choice' || locked.agentId !== agentId) throw notFound()
    if (locked.answer || locked.dismissed) return { ask: locked, closed: false }
    return { ask: await markDismissed(client, action, reason === null ? null : redact(reason)), closed: true }
  })
}

async function markDismissed(client: PoolClient, action: AskAction, reason: string | null): Promise<PublicAsk> {
  const { rows } = await client.query<{ ask: PublicAsk }>(
    `UPDATE message_asks a
        SET dismissed_by = $2, dismissed_at = NOW(), dismissed_reason = $3, rev = a.rev + 1
      WHERE a.message_id = $1
      RETURNING ${PUBLIC_ASK} AS ask`,
    [action.messageId, action.personId, reason],
  )
  const { ask } = rows[0]
  await announceAsk(client, action.companyId, ask)
  return ask
}
