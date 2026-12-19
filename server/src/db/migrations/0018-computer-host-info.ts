import { createHash } from 'node:crypto'

export const COMPUTER_HOST_INFO_SQL = `
ALTER TABLE computers ADD COLUMN host_info JSONB;
`

export function computerHostInfoChecksum(): string {
  return createHash('sha256').update(COMPUTER_HOST_INFO_SQL).digest('hex')
}
