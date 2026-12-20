import { createHash } from 'node:crypto'

/** Add live and terminal inspection telemetry to `coding_sessions`.
 *  All columns are nullable with no default so PostgreSQL uses its instant
 *  metadata-only ADD COLUMN path without rewriting the table. */
export const CODING_SESSION_TELEMETRY_SQL = `
ALTER TABLE coding_sessions
  ADD COLUMN started_at TIMESTAMPTZ,
  ADD COLUMN finished_at TIMESTAMPTZ,
  ADD COLUMN last_activity_at TIMESTAMPTZ,
  ADD COLUMN current_command TEXT,
  ADD COLUMN recent_output TEXT,
  ADD COLUMN exit_reason TEXT,
  ADD COLUMN stderr TEXT;
`

export function codingSessionTelemetryChecksum(): string {
  return createHash('sha256').update(CODING_SESSION_TELEMETRY_SQL).digest('hex')
}
