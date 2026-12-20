import { createHash } from 'node:crypto'

export const CODING_EPHEMERAL_AND_NETWORK_SQL = `
ALTER TABLE coding_sessions
  ADD COLUMN repo_url TEXT;

ALTER TABLE computers
  ADD COLUMN network_enabled BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN network_active BOOLEAN NOT NULL DEFAULT false;
`

export function codingEphemeralAndNetworkChecksum(): string {
  return createHash('sha256').update(CODING_EPHEMERAL_AND_NETWORK_SQL).digest('hex')
}
