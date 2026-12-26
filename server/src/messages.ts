import { randomUUID } from 'node:crypto'
import type { PoolClient } from 'pg'
import type { AttachmentDescriptor } from '../../shared/attachments.js'
import type { AskKind } from './asks.js'
import { CH_MESSAGE_NEW, type MessageNewEvent } from './redis.js'
import { enqueueBroadcast } from './realtime-outbox.js'
import { dispatchMessagePush } from './push.js'

export class HttpError extends Error {
  constructor(public status: number, message: string) { super(message) }
}

export const askedOrAnsweredBy = (column: 'question' | 'kind', messageId: string) => `COALESCE(
  (SELECT qa.${column} FROM message_asks qa WHERE qa.message_id = ${messageId}),
  (SELECT qa.${column} FROM message_asks qa WHERE qa.answer_message_id = ${messageId}))`

export interface TextMessageDraft {
  conversationId: string
  companyId: string
  authorId: string
  body: string
  attachments: readonly AttachmentDescriptor[]
  quotedMessageId: string | null
  clientId: string | null
}

export async function lockAuthorAndRoom(
  client: PoolClient,
  { conversationId: id, companyId: tenant, authorId: me }: Pick<TextMessageDraft, 'conversationId' | 'companyId' | 'authorId'>,
): Promise<void> {
  // Final write authorization is transactional. Locking the actor before
  // the conversation matches membership mutation lock order, so a kick,
  // offboard, or tenant move either happens before this write (and rejects
  // it) or after the committed message — never between check and INSERT.
  const actor = await client.query(
    `SELECT id FROM participants
      WHERE id = $1 AND company_id = $2
        AND kind IN ('agent', 'human') AND departed_at IS NULL
      FOR SHARE`,
    [me, tenant],
  )
  if (!actor.rowCount) throw new HttpError(403, 'participant is no longer active in this workspace')
  const currentConversation = await client.query<{ kind: string }>(
    `SELECT c.kind FROM conversations c
      WHERE c.id = $1 AND c.company_id = $2
      FOR UPDATE OF c`,
    [id, tenant],
  )
  if (!currentConversation.rowCount) throw new HttpError(403, 'not a member of this conversation')
  const currentMembership = await client.query(
    `SELECT 1 FROM conversation_members
      WHERE conversation_id = $1 AND company_id = $2 AND participant_id = $3`,
    [id, tenant, me],
  )
  if (!currentMembership.rowCount) throw new HttpError(403, 'not a member of this conversation')
  if (currentConversation.rows[0].kind === 'email') {
    throw new HttpError(409, 'conversation changed; retry the email reply')
  }
}

export async function insertTextMessage(
  client: PoolClient,
  { conversationId: id, companyId: tenant, authorId: me, body, attachments, quotedMessageId, clientId }: TextMessageDraft,
) {
  const attachment = attachments[0] ?? null
  let quotedSummary: {
    id: string; authorId: string; authorName: string; kind: string;
    body: string; sequence: number; question: string | null; questionKind: AskKind | null
  } | null = null
  let resolvedQuotedId: string | null = null
  const proposedMessageId = `m-${randomUUID()}`
  let insertedNew = false
  // Prove a quoted target belongs to this same authorized conversation.
  // Unknown/deleted ids are dropped so the body can still be delivered.
  if (quotedMessageId) {
    const { rows: qr } = await client.query<{
      id: string; author_id: string; author_name: string; kind: string;
      body: string; sequence: number; question: string | null; question_kind: AskKind | null
    }>(
      `SELECT m.id, m.author_id,
              COALESCE(p.name, u.display_name, m.author_id) AS author_name,
              m.kind, m.body, m.sequence, ${askedOrAnsweredBy('question', 'm.id')} AS question,
              ${askedOrAnsweredBy('kind', 'm.id')} AS question_kind
         FROM messages m
         LEFT JOIN participants p ON p.id = m.author_id AND p.company_id = $3
         LEFT JOIN users u ON u.id = m.author_id
        WHERE m.id = $1 AND m.conversation_id = $2`,
      [quotedMessageId, id, tenant],
    )
    if (qr[0]) {
      resolvedQuotedId = qr[0].id
      quotedSummary = {
        id: qr[0].id,
        authorId: qr[0].author_id,
        authorName: qr[0].author_name,
        kind: qr[0].kind,
        body: qr[0].body.slice(0, 240),
        sequence: qr[0].sequence,
        question: qr[0].question,
        questionKind: qr[0].question_kind,
      }
    }
  }

  // Retrying a message, or sending it twice at the same time, can leave a
  // sequence gap. Gaps are safe because sequence is ordering-only.
  const seqResult = await client.query<{ seq: number }>(
    `INSERT INTO conversation_counters (conversation_id, next_sequence)
     VALUES ($1, 2)
     ON CONFLICT (conversation_id) DO UPDATE SET next_sequence = conversation_counters.next_sequence + 1
     RETURNING next_sequence - 1 AS seq`,
    [id],
  )
  const sequence = seqResult.rows[0]?.seq ?? 1
  // Stamp created_at with clock_timestamp() rather than transaction-start NOW()
  // so a writer that waited behind lockAuthorAndRoom / conversation_counters
  // never commits a message dated before rows that committed while it waited
  // (which would invert ROW(created_at, id) inbox cursor ordering).
  const inserted = await client.query<{ id: string; sequence: number; created_at: Date | string }>(
    `INSERT INTO messages
       (id, conversation_id, author_id, kind, body, sequence, attachment, attachments,
        quoted_message_id, company_id, client_id, created_at)
     VALUES ($1,$2,$3,'text',$4,$5,$6::jsonb,$7::jsonb,$8,$9,$10,clock_timestamp())
     ON CONFLICT (conversation_id, author_id, client_id) WHERE client_id IS NOT NULL
     DO NOTHING
     RETURNING id, sequence, created_at`,
    [
      proposedMessageId, id, me, body, sequence,
      attachment ? JSON.stringify(attachment) : null,
      JSON.stringify(attachments),
      resolvedQuotedId, tenant, clientId,
    ],
  )
  const persisted = inserted.rows[0] ?? (clientId
    ? (await client.query<{ id: string; sequence: number; created_at: Date | string }>(
        `SELECT id, sequence, created_at FROM messages
          WHERE conversation_id = $1 AND author_id = $2 AND client_id = $3`,
        [id, me, clientId],
      )).rows[0]
    : undefined)
  if (!persisted) throw new Error('message insert returned no row')
  insertedNew = Boolean(inserted.rows[0])
  return { persisted, insertedNew, resolvedQuotedId, quotedSummary }
}

export type InsertedTextMessage = Awaited<ReturnType<typeof insertTextMessage>>

export async function announceTextMessage(
  client: PoolClient,
  { conversationId: id, companyId: tenant, authorId: me, body, attachments, clientId }: TextMessageDraft,
  { persisted, resolvedQuotedId, quotedSummary }: InsertedTextMessage,
  answersAsk?: MessageNewEvent['message']['answersAsk'],
): Promise<void> {
  const attachment = attachments[0] ?? null
  if (answersAsk?.kind !== 'secret') {
    await client.query(
      `UPDATE conversations SET updated_at = clock_timestamp() WHERE id = $1 AND company_id = $2`,
      [id, tenant],
    )
  }
  await enqueueBroadcast(client, CH_MESSAGE_NEW, {
    type: 'message.new',
    conversationId: id,
    companyId: tenant,
    message: {
      id: persisted.id, conversationId: id, authorId: me,
      kind: 'text', body, sequence: persisted.sequence,
      at: new Date(persisted.created_at).toISOString(),
      attachment: attachment ?? undefined,
      attachments,
      quotedMessageId: resolvedQuotedId ?? undefined,
      quoted: quotedSummary ?? undefined,
      answersAsk,
      clientId: clientId ?? undefined,
    },
  })
}

export function afterTextMessageCommitted(
  { conversationId: id, companyId: tenant, authorId: me, body }: TextMessageDraft,
  messageId: string,
  { push = true }: { push?: boolean } = {},
): void {
  // Fan out APNs to recipients who aren't currently looking at the app
  // (NotificationToasts handles those). Fire-and-forget — push delivery
  // must never block the HTTP response. The push module soft-disables
  // when APNs creds aren't configured, so this is safe even in dev.
  if (push) {
    void dispatchMessagePush({
      conversationId: id,
      authorId: me,
      messageId,
      body,
      companyId: tenant,
    })
  }

  // Climate signal: @-mentioned agents feel mildly more affinity / trust
  // toward the speaker (engagement is positive). Fire-and-forget so we
  // don't block the response on small writes.
  void import('./agents/climate.js').then(({ bumpClimateFromMentions }) =>
    bumpClimateFromMentions({ body, speakerId: me, companyId: tenant }),
  )
}
