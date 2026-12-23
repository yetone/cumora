import { normalizeAttachments } from '../../../shared/attachments.js'
import { freshenMessageAttachments, storedAttachmentKey } from '../storage.js'
import { isGrantableAttachmentKey, type AttachmentGrantQueryable } from './grants.js'

interface MessageRow {
  id: string
  attachment?: unknown
  attachments?: unknown
}

/** Re-sign the files of loaded message rows in place, so old messages keep
 *  opening after their first signature expires. Only a file that the message's
 *  own workspace holds is signed; any other keeps its stored URL and loses its
 *  `key`. One grant query covers the whole list. */
export async function refreshMessageAttachments(
  db: AttachmentGrantQueryable,
  rows: readonly MessageRow[],
): Promise<void> {
  const files = rows.flatMap((row) => normalizeAttachments(row.attachments ?? row.attachment)
    .map((attachment) => ({ messageId: row.id, key: storedAttachmentKey(attachment) }))
    .filter((file): file is { messageId: string; key: string } => file.key !== null && isGrantableAttachmentKey(file.key)))
  const granted = new Set<string>()
  if (files.length > 0) {
    const result = await db.query<{ message_id: string; storage_key: string }>(
      `SELECT file.message_id, file.storage_key
         FROM unnest($1::text[], $2::text[]) AS file(message_id, storage_key)
         JOIN messages m ON m.id = file.message_id
         JOIN attachment_grants g
           ON g.storage_key = file.storage_key AND g.company_id = m.company_id AND g.status = 'active'`,
      [files.map((file) => file.messageId), files.map((file) => file.key)],
    )
    for (const row of result.rows) granted.add(`${row.message_id}\0${row.storage_key}`)
  }
  await Promise.all(rows.map(async (row) => {
    const stored = row.attachments ?? row.attachment
    if (!stored) return
    Object.assign(row, await freshenMessageAttachments(
      stored,
      (key) => !isGrantableAttachmentKey(key) || granted.has(`${row.id}\0${key}`),
    ))
  }))
}
