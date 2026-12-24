import { createHash } from 'node:crypto'

/** `mascot` is what an agent's avatar wears (shared/mascot.ts). Null: nobody
 *  dressed it. `avatar_kind` says which avatar the agent shows, 'mascot' or
 *  'portrait'. Both stay when people switch between them, so a portrait that was
 *  paid for and a mascot that was picked are there to go back to.
 *
 *  An agent that has a portrait keeps showing it. */
export const AGENT_MASCOT_SQL = `
ALTER TABLE participants
  ADD COLUMN mascot JSONB,
  ADD COLUMN avatar_kind TEXT NOT NULL DEFAULT 'mascot';

UPDATE participants SET avatar_kind = 'portrait' WHERE kind = 'agent' AND avatar_url <> '';
`

export function agentMascotChecksum(): string {
  return createHash('sha256').update(AGENT_MASCOT_SQL).digest('hex')
}
