import { createHash } from 'node:crypto'

/** Schema for pure-Cumora Coding Machines (BYOA Claude/Codex worktrees + T3 Code MCP).
 *
 *  Why `ALTER TABLE computers ADD COLUMN` sits at the end: acquiring an
 *  AccessExclusiveLock on the hot `computers` table last minimizes lock hold
 *  duration across the new table creations under lock_timeout='5s'.
 *
 *  Why `coding_trust` keys on (company_id, conversation_id, agent_id,
 *  computer_id, project_key, project_binding) and records `granted_by` +
 *  `computer_credential_hash`: prevents cross-room escalation, prevents a
 *  re-registered repository or re-paired computer from silently inheriting
 *  push/PR standing approval, invalidates grants if the grantor loses
 *  owner/admin role, and cascades cleanly on room/agent/computer deletion.
 *
 *  Why `coding_sessions.version` exists: replaces `xmin` CAS in T3 polling so
 *  unrelated updates (`wake_pending`, `VACUUM FREEZE`) never drop transitions. */
export const CODING_SESSIONS_SQL = `
CREATE TABLE coding_servers (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  url TEXT NOT NULL,
  sealed_token TEXT NOT NULL,
  UNIQUE (id, company_id)
);
CREATE INDEX idx_coding_servers_company ON coding_servers(company_id);

CREATE TABLE coding_sessions (
  id TEXT PRIMARY KEY,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  computer_id TEXT REFERENCES computers(id) ON DELETE CASCADE,
  server_id TEXT,
  project_key TEXT NOT NULL,
  project_binding TEXT,
  title TEXT NOT NULL,
  engine TEXT CHECK (engine IN ('claude', 'codex')),
  standing TEXT NOT NULL CHECK (standing IN ('queued', 'running', 'waiting', 'completed', 'failed', 'closed')),
  branch TEXT,
  head_sha TEXT,
  resume_id TEXT,
  thread_id TEXT,
  detail TEXT,
  last_polled_at TIMESTAMPTZ,
  link TEXT,
  version BIGINT NOT NULL DEFAULT 0,
  wake_pending BOOLEAN NOT NULL DEFAULT false,
  wake_after TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  FOREIGN KEY (conversation_id, company_id) REFERENCES conversations(id, company_id) ON DELETE CASCADE,
  FOREIGN KEY (server_id, company_id) REFERENCES coding_servers(id, company_id) ON DELETE CASCADE,
  CHECK ((computer_id IS NOT NULL) = (engine IS NOT NULL)),
  CHECK ((computer_id IS NOT NULL) = (project_binding IS NOT NULL)),
  CHECK ((computer_id IS NOT NULL) <> (server_id IS NOT NULL))
);
CREATE INDEX idx_coding_sessions_room ON coding_sessions(conversation_id, company_id, updated_at DESC);
CREATE INDEX idx_coding_sessions_company ON coding_sessions(company_id);
CREATE INDEX idx_coding_sessions_computer ON coding_sessions(computer_id);
CREATE INDEX idx_coding_sessions_server ON coding_sessions(server_id);
CREATE INDEX idx_coding_sessions_t3_poll
  ON coding_sessions(last_polled_at NULLS FIRST)
  WHERE server_id IS NOT NULL AND thread_id IS NOT NULL AND standing <> 'closed';
CREATE INDEX idx_coding_sessions_wake
  ON coding_sessions(wake_after)
  WHERE wake_pending;

CREATE TABLE coding_publish_requests (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES coding_sessions(id) ON DELETE CASCADE,
  message_id TEXT UNIQUE REFERENCES message_asks(message_id) ON DELETE CASCADE DEFERRABLE INITIALLY DEFERRED,
  action TEXT NOT NULL CHECK (action IN ('push', 'pr', 'delete_branch')),
  approved_head_sha TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending', 'queued', 'running', 'completed', 'rejected', 'failed', 'stale')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_coding_publish_session ON coding_publish_requests(session_id);
CREATE UNIQUE INDEX idx_coding_publish_active ON coding_publish_requests(session_id)
  WHERE state IN ('pending', 'queued', 'running');

CREATE TABLE coding_work (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES coding_sessions(id) ON DELETE CASCADE,
  publish_id TEXT REFERENCES coding_publish_requests(id) ON DELETE CASCADE,
  operation JSONB NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('queued', 'running', 'completed', 'failed')),
  claimed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX idx_coding_work_session ON coding_work(session_id);
CREATE UNIQUE INDEX idx_coding_work_publish_once ON coding_work(publish_id) WHERE publish_id IS NOT NULL;
CREATE UNIQUE INDEX idx_coding_work_active ON coding_work(session_id) WHERE state IN ('queued', 'running');
CREATE INDEX idx_coding_work_pending ON coding_work(state, created_at) WHERE state IN ('queued', 'running');

CREATE TABLE coding_trust (
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  computer_id TEXT NOT NULL REFERENCES computers(id) ON DELETE CASCADE,
  project_key TEXT NOT NULL,
  project_binding TEXT NOT NULL,
  computer_credential_hash TEXT NOT NULL,
  granted_by TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, conversation_id, agent_id, computer_id, project_key, project_binding),
  FOREIGN KEY (conversation_id, company_id) REFERENCES conversations(id, company_id) ON DELETE CASCADE,
  FOREIGN KEY (agent_id, company_id) REFERENCES participants(id, company_id) ON DELETE CASCADE
);
CREATE INDEX idx_coding_trust_lookup ON coding_trust(company_id, conversation_id, agent_id);

ALTER TABLE computers ADD COLUMN coding_projects JSONB NOT NULL DEFAULT '[]'::jsonb;
`

export function codingSessionsChecksum(): string {
  return createHash('sha256').update(CODING_SESSIONS_SQL).digest('hex')
}
