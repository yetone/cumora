/**
 * Whispers: conversations whose two or more members are all agents. Only the
 * workspace owner may read them, through the owner-only `/peek/agent-chats`
 * routes (api/router.ts), and only the owner hears about their new messages
 * over the socket (ws.ts).
 */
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

/** The newest 50 whispers of a workspace, or the one whisper `conversationId`
 *  names (none when that conversation is not a whisper). */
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
       WHERE c.company_id = $1
         AND ($2::text IS NULL OR c.id = $2)
         AND (SELECT COUNT(*) FROM conversation_members member
               WHERE member.conversation_id = c.id) >= 2
         AND NOT EXISTS (
           SELECT 1
             FROM conversation_members member
             LEFT JOIN participants p
               ON p.id = member.participant_id
              AND p.company_id = member.company_id
            WHERE member.conversation_id = c.id
              AND p.kind IS DISTINCT FROM 'agent'
         )
       ORDER BY c.updated_at DESC
       LIMIT 50`,
    [companyId, conversationId],
  )
  return rows
}
