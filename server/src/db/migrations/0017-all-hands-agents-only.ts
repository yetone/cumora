import { createHash } from 'node:crypto'
import type { PoolClient } from 'pg'

/**
 * Migration 0017: people leave every workspace's Everyone room.
 *
 * Everyone (`companies.all_hands_conversation_id`) becomes agents-only, which
 * is what the Whispers tab lists, so the workspace owner reads it there.
 * Every removed membership row is kept in `all_hands_people_0017`; messages,
 * read cursors and mutes stay where they are.
 *
 * Keep these strings immutable after release. The manifest stores their
 * SHA-256, and the boot sweep reuses the move for anyone an older pod added
 * while this release rolled out.
 */
export const ALL_HANDS_PEOPLE_ARCHIVE_SQL = `
CREATE TABLE all_hands_people_0017 (
  conversation_id TEXT NOT NULL,
  company_id      TEXT NOT NULL,
  participant_id  TEXT NOT NULL,
  ordinal         INTEGER NOT NULL,
  joined_at       TIMESTAMP WITH TIME ZONE NOT NULL,
  removed_at      TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  PRIMARY KEY (conversation_id, participant_id),
  CONSTRAINT all_hands_people_0017_conversation_fk
    FOREIGN KEY (conversation_id, company_id)
    REFERENCES conversations(id, company_id)
    ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT all_hands_people_0017_participant_fk
    FOREIGN KEY (participant_id, company_id)
    REFERENCES participants(id, company_id)
    ON UPDATE RESTRICT ON DELETE CASCADE
);
`

// Lock the rooms first, in id order, as membership changes do: a concurrent
// join could otherwise write back a members projection computed before this
// delete, and the projection trigger would turn that write into members again.
// Archive and delete are one statement, so no row is deleted unarchived.
export const MOVE_ALL_HANDS_PEOPLE_SQL = `
WITH rooms AS (
  SELECT c.id, c.company_id
    FROM companies co
    JOIN conversations c
      ON c.id = co.all_hands_conversation_id
     AND c.company_id = co.id
   WHERE EXISTS (
     SELECT 1
       FROM conversation_members member
       JOIN participants p
         ON p.id = member.participant_id
        AND p.company_id = member.company_id
      WHERE member.conversation_id = c.id
        AND member.company_id = c.company_id
        AND p.kind <> 'agent'
   )
   ORDER BY c.id
     FOR UPDATE OF c
), removed AS (
  DELETE FROM conversation_members member
   USING rooms, participants p
   WHERE member.conversation_id = rooms.id
     AND member.company_id = rooms.company_id
     AND p.id = member.participant_id
     AND p.company_id = member.company_id
     AND p.kind <> 'agent'
  RETURNING member.conversation_id, member.company_id, member.participant_id,
            member.ordinal, member.joined_at
), archived AS (
  INSERT INTO all_hands_people_0017 (
    conversation_id, company_id, participant_id, ordinal, joined_at
  )
  SELECT conversation_id, company_id, participant_id, ordinal, joined_at
    FROM removed
  ON CONFLICT (conversation_id, participant_id) DO UPDATE
     SET ordinal = EXCLUDED.ordinal,
         joined_at = EXCLUDED.joined_at,
         removed_at = EXCLUDED.removed_at
)
SELECT conversation_id FROM removed
`

/** Puts archived people back at the end of their room, because an agent that
 *  joined since may hold their old ordinal. Skips anyone who has left the
 *  workspace and keeps their row. Ship it with a revert of the code that keeps
 *  people out, or the boot sweep moves them out again. */
export const RESTORE_ALL_HANDS_PEOPLE_SQL = `
WITH rooms AS (
  SELECT c.id
    FROM conversations c
   WHERE c.id IN (SELECT conversation_id FROM all_hands_people_0017)
   ORDER BY c.id
     FOR UPDATE OF c
), restored AS (
  DELETE FROM all_hands_people_0017 archived
   USING rooms, participants p
   WHERE archived.conversation_id = rooms.id
     AND p.id = archived.participant_id
     AND p.company_id = archived.company_id
     AND p.departed_at IS NULL
  RETURNING archived.conversation_id, archived.company_id,
            archived.participant_id, archived.ordinal, archived.joined_at
)
INSERT INTO conversation_members (
  conversation_id, company_id, participant_id, ordinal, joined_at
)
SELECT r.conversation_id, r.company_id, r.participant_id,
       COALESCE(
         (SELECT MAX(existing.ordinal) FROM conversation_members existing
           WHERE existing.conversation_id = r.conversation_id),
         -1
       ) + (ROW_NUMBER() OVER (PARTITION BY r.conversation_id ORDER BY r.ordinal))::integer,
       r.joined_at
  FROM restored r
ON CONFLICT (conversation_id, participant_id) DO NOTHING
RETURNING conversation_id
`

const REFRESH_ROOMS_SQL = `
SELECT refresh_conversation_members_projection(room.id)
  FROM unnest($1::text[]) AS room(id)
`

type Client = Pick<PoolClient, 'query'>

async function refreshed(client: Client, rows: Array<{ conversation_id: string }>): Promise<{ people: number; rooms: number }> {
  const rooms = [...new Set(rows.map((row) => row.conversation_id))]
  if (rooms.length > 0) await client.query(REFRESH_ROOMS_SQL, [rooms])
  return { people: rows.length, rooms: rooms.length }
}

/** Run inside a transaction. */
export async function moveAllHandsPeople(client: Client): Promise<{ people: number; rooms: number }> {
  const { rows } = await client.query<{ conversation_id: string }>(MOVE_ALL_HANDS_PEOPLE_SQL)
  return refreshed(client, rows)
}

/** Run inside a transaction. */
export async function restoreAllHandsPeople(client: Client): Promise<{ people: number; rooms: number }> {
  const { rows } = await client.query<{ conversation_id: string }>(RESTORE_ALL_HANDS_PEOPLE_SQL)
  return refreshed(client, rows)
}

export function allHandsAgentsOnlyChecksum(): string {
  return createHash('sha256')
    .update(ALL_HANDS_PEOPLE_ARCHIVE_SQL + MOVE_ALL_HANDS_PEOPLE_SQL + REFRESH_ROOMS_SQL)
    .digest('hex')
}
