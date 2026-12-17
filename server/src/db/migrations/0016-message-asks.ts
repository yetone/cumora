import { createHash } from 'node:crypto'

export const MESSAGE_ASKS_SQL = `
CREATE TABLE message_asks (
  message_id        TEXT PRIMARY KEY,
  company_id        TEXT NOT NULL,
  conversation_id   TEXT NOT NULL,
  agent_id          TEXT NOT NULL,
  kind              TEXT NOT NULL CHECK (kind IN ('choice', 'secret', 'agent')),
  question          TEXT NOT NULL,
  options           JSONB NOT NULL DEFAULT '[]'::jsonb,
  change_request    JSONB,
  created_at        TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  answered_by       TEXT,
  answered_at       TIMESTAMP WITH TIME ZONE,
  answer_option     INTEGER,
  answer_text       TEXT,
  answer_message_id TEXT,
  taken_at          TIMESTAMP WITH TIME ZONE,
  dismissed_by      TEXT,
  dismissed_at      TIMESTAMP WITH TIME ZONE,
  dismissed_reason  TEXT,
  rev               INTEGER NOT NULL DEFAULT 0,
  CONSTRAINT message_asks_conversation_fk
    FOREIGN KEY (conversation_id, company_id)
    REFERENCES conversations(id, company_id)
    ON UPDATE CASCADE ON DELETE CASCADE,
  CONSTRAINT message_asks_request_kind CHECK ((kind = 'agent') = (change_request IS NOT NULL)),
  CONSTRAINT message_asks_answer_whole CHECK ((answered_at IS NULL) = (answered_by IS NULL))
);
CREATE UNIQUE INDEX message_asks_answer_message_key
  ON message_asks(answer_message_id) WHERE answer_message_id IS NOT NULL;
CREATE INDEX idx_message_asks_open_room
  ON message_asks(conversation_id) WHERE answered_at IS NULL AND dismissed_at IS NULL;
CREATE INDEX idx_message_asks_open_agent
  ON message_asks(company_id, agent_id, created_at)
  WHERE kind = 'choice' AND answered_at IS NULL AND dismissed_at IS NULL;
`

export function messageAsksChecksum(): string {
  return createHash('sha256').update(MESSAGE_ASKS_SQL).digest('hex')
}
