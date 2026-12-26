import { createHash } from 'node:crypto'

/**
 * Migration 0025: idempotent receipts for client-originated document updates.
 *
 * Keep this string immutable after release. The manifest stores its SHA-256,
 * and both the migration owner and application startup verify that identity.
 *
 * `document_updates` rows are deleted by periodic compaction (`compactDocument`),
 * so idempotency cannot rely on a unique index over `document_updates` alone:
 * a late retry after compaction would miss the compacted row. A dedicated
 * receipts table keyed by `(document_id, author_id, client_update_id)` survives
 * compaction and rejects conflicting payload reuse under the same update ID.
 */
export const DOCUMENT_UPDATE_RECEIPTS_SQL = `
ALTER TABLE document_updates
  ADD COLUMN IF NOT EXISTS client_update_id TEXT;

CREATE TABLE IF NOT EXISTS document_update_receipts (
  document_id      TEXT NOT NULL,
  author_id        TEXT NOT NULL,
  client_update_id TEXT NOT NULL,
  update_sha256    TEXT NOT NULL,
  created_at       TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  PRIMARY KEY (document_id, author_id, client_update_id),
  CONSTRAINT document_update_receipts_document_fk
    FOREIGN KEY (document_id)
    REFERENCES documents(id)
    ON DELETE CASCADE
);
`

export function documentUpdateReceiptsChecksum(): string {
  return createHash('sha256').update(DOCUMENT_UPDATE_RECEIPTS_SQL).digest('hex')
}
