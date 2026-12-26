import { createHash } from 'node:crypto'

// NULL retains legacy timestamp cursors. Agents retain their own timestamp/id pair.
export const HUMAN_READ_SEQUENCE_SQL = `
ALTER TABLE conversation_reads ADD COLUMN last_read_sequence INTEGER;
`

export function humanReadSequenceChecksum(): string {
  return createHash('sha256').update(HUMAN_READ_SEQUENCE_SQL).digest('hex')
}
