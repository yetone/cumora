import { pool } from './db/pool.js'

export interface WhisperRow {
  id: string
  kind: string
  title: string
  members: string[]
  agentA: string | null
  agentB: string | null
  about: string | null
  createdAt: Date
  updatedAt: Date
  msgCount: number
}

export const WHISPER_MESSAGE_COLUMNS = `id, conversation_id AS "conversationId", author_id AS "authorId",
            kind, body, sequence, tool, created_at AS "createdAt"`

export async function listWhispers(companyId: string, conversationId: string | null = null): Promise<WhisperRow[]> {
  const { rows } = await pool.query<WhisperRow>(
    `SELECT c.id,
            c.kind,
            c.title,
            c.members,
            (SELECT member.participant_id
               FROM conversation_members member
              WHERE member.conversation_id = c.id
              ORDER BY member.ordinal
              LIMIT 1) AS "agentA",
            (SELECT member.participant_id
               FROM conversation_members member
              WHERE member.conversation_id = c.id
              ORDER BY member.ordinal
              OFFSET 1 LIMIT 1) AS "agentB",
            c.topic AS about,
            c.created_at AS "createdAt",
            c.updated_at AS "updatedAt",
            (SELECT COUNT(*)::int FROM messages WHERE conversation_id = c.id) AS "msgCount"
       FROM conversations c
       JOIN companies co ON co.id = c.company_id
       WHERE c.company_id = $1
         AND ($2::text IS NULL OR c.id = $2)
         AND (SELECT COUNT(*) FROM conversation_members member
               WHERE member.conversation_id = c.id)
             >= CASE WHEN c.id = co.all_hands_conversation_id THEN 1 ELSE 2 END
         AND NOT EXISTS (
           SELECT 1
             FROM conversation_members member
             LEFT JOIN participants p
               ON p.id = member.participant_id
              AND p.company_id = member.company_id
            WHERE member.conversation_id = c.id
              AND p.kind IS DISTINCT FROM 'agent'
         )
       ORDER BY (c.id = co.all_hands_conversation_id) IS TRUE DESC, c.updated_at DESC
       LIMIT 50`,
    [companyId, conversationId],
  )
  return rows
}
