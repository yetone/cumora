import { createHash } from 'node:crypto'

/** Per-workspace opt-in allowing regular workspace members (role = 'member') to
 *  create, edit, assign, fire, and re-hire agents without granting broader
 *  workspace administration or host-computer security privileges. */
export const MEMBERS_CAN_MANAGE_AGENTS_SQL = `
ALTER TABLE companies
  ADD COLUMN members_can_manage_agents BOOLEAN NOT NULL DEFAULT FALSE;
`

export function membersCanManageAgentsChecksum(): string {
  return createHash('sha256').update(MEMBERS_CAN_MANAGE_AGENTS_SQL).digest('hex')
}
