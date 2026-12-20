import { createHash } from 'node:crypto'

export const CODING_SESSION_CONTROL_SQL = `
ALTER TABLE coding_sessions
  ADD COLUMN end_reason TEXT CHECK (end_reason IN ('graceful_stop', 'force_kill', 'timeout', 'cancelled'));

ALTER TABLE coding_work
  ADD COLUMN cancel_mode TEXT CHECK (cancel_mode IN ('graceful', 'force')),
  ADD COLUMN cancel_requested_at TIMESTAMPTZ;

ALTER TABLE computers
  ADD COLUMN coding_idle_timeout_sec INTEGER CHECK (coding_idle_timeout_sec IS NULL OR coding_idle_timeout_sec BETWEEN 60 AND 86400),
  ADD COLUMN coding_max_runtime_sec INTEGER CHECK (coding_max_runtime_sec IS NULL OR coding_max_runtime_sec BETWEEN 60 AND 86400);
`

export function codingSessionControlChecksum(): string {
  return createHash('sha256').update(CODING_SESSION_CONTROL_SQL).digest('hex')
}
