import { createHash } from 'node:crypto'

/** Fill in and correct the grants of files that are older than their grant.
 *
 * 0013 read grants from messages that stored a key. It skipped files known only
 * by a URL (agent replies), document images, and the `attachments/` files of
 * outbound mail. Every place that names a file is a claim by its workspace:
 * - A grant written at upload time (after 0013 ran) or a received mail proves
 *   the claim. Several workspaces can receive the same mail, and all keep it.
 * - Any other claim has a time. A message, a sent mail and a document update
 *   have an exact one. A document snapshot merges its updates, so its claim lies
 *   between the creation of the document and the snapshot. A 0013 grant whose
 *   message is gone has no known time.
 *
 * Without proof, the workspace whose claim is certainly the oldest holds the
 * file. If the order is unknown, every claim becomes `revoked`, and an operator
 * who knows the owner can set one back to `active`.
 *
 * Yjs stores an attribute string as plain bytes, so documents are searched
 * without decoding them. The byte after a string can look like part of the file
 * extension, which the regexp_replace removes. */
export const ATTACHMENT_OWNERSHIP_SQL = `
WITH claim AS (
  SELECT COALESCE(
           NULLIF(file->>'key', ''),
           substring(file->>'url' from '(?:^|/)((?:email-)?attachments/[0-9a-f-]{32,36}(?:\\.[^/?#]+)?)(?:[?#]|$)')
         ) AS storage_key,
         m.company_id, FALSE AS proven, m.created_at AS earliest, m.created_at AS latest
    FROM messages m
   CROSS JOIN LATERAL jsonb_array_elements(
     CASE WHEN jsonb_typeof(m.attachments) = 'array' THEN m.attachments
          WHEN m.attachment IS NOT NULL THEN jsonb_build_array(m.attachment)
          ELSE '[]'::jsonb END
   ) file
  UNION ALL
  SELECT ea.storage_key, ea.company_id, em.direction = 'in', ea.created_at, ea.created_at
    FROM email_attachments ea
    JOIN email_messages em ON em.message_id = ea.message_id
  UNION ALL
  SELECT regexp_replace(found[1], '\\.(png|jpeg|jpg|gif|webp|svg)[a-z0-9]+$', '.\\1'),
         body.company_id, FALSE, body.earliest, body.latest
    FROM (
      SELECT d.company_id, u.update_bytes AS bytes, u.created_at AS earliest, u.created_at AS latest
        FROM document_updates u JOIN documents d ON d.id = u.document_id
      UNION ALL
      SELECT d.company_id, s.state_bytes, d.created_at, s.updated_at
        FROM document_snapshots s JOIN documents d ON d.id = s.document_id
    ) body
   CROSS JOIN LATERAL regexp_matches(
     encode(body.bytes, 'escape'),
     '((?:email-)?attachments/(?:[0-9a-f]{32}|[0-9a-f-]{36})(?:\\.[a-z0-9]+)?)', 'g'
   ) found
   WHERE position('attachments/'::bytea in body.bytes) > 0
  UNION ALL
  SELECT g.storage_key, g.company_id, g.created_at > history.applied_at, NULL, NULL
    FROM attachment_grants g
    JOIN schema_migrations history ON history.version = 13
   WHERE g.status = 'active'
), holder AS (
  SELECT claim.storage_key, claim.company_id, bool_or(claim.proven) AS proven,
         COALESCE(min(claim.earliest), '-infinity') AS earliest,
         COALESCE(min(claim.latest), 'infinity') AS latest
    FROM claim
    JOIN companies ON companies.id = claim.company_id
   WHERE claim.storage_key LIKE 'attachments/%' OR claim.storage_key LIKE 'email-attachments/%'
   GROUP BY claim.storage_key, claim.company_id
)
INSERT INTO attachment_grants (storage_key, company_id, status)
SELECT holder.storage_key, holder.company_id,
       CASE WHEN holder.proven OR count(rival.company_id) = 0 THEN 'active' ELSE 'revoked' END
  FROM holder
  LEFT JOIN holder rival
    ON rival.storage_key = holder.storage_key
   AND rival.company_id <> holder.company_id
   AND (rival.proven OR rival.earliest <= holder.latest)
 GROUP BY holder.storage_key, holder.company_id, holder.proven
ON CONFLICT (storage_key, company_id) DO UPDATE SET status = EXCLUDED.status
  WHERE attachment_grants.status = 'active' AND EXCLUDED.status = 'revoked';
`

export function attachmentOwnershipChecksum(): string {
  return createHash('sha256').update(ATTACHMENT_OWNERSHIP_SQL).digest('hex')
}
