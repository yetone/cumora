import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto'
import { MAX_SECRET_BYTES, SECRET_TAKE_WINDOW_MS, SECRET_TTL_MS, secretState } from '../../shared/askSecret.js'
import { findAsk, inAskTransaction, openCounts, postAnswer, PUBLIC_ASK, type PublicAsk, replyDraft } from './asks.js'
import { pool } from './db/pool.js'
import { DEV_AGENT_RUNTIME_SECRET, env } from './env.js'
import { afterTextMessageCommitted, HttpError } from './messages.js'
import { enqueueBroadcast, type Queryable } from './realtime-outbox.js'
import { CH_ASKS, redis } from './redis.js'

export const ASK_SECRET_KEY_PREFIX = 'attachments/ask-secret/'
export const MIN_SECRET_DAEMON = '0.18.10'

export type SecretCode =
  | 'secrets_disabled' | 'not_found' | 'wrong_kind' | 'not_asker' | 'departed' | 'not_member'
  | 'cloud_computer' | 'old_daemon' | 'unsandboxed' | 'not_sent' | 'expired'
  | 'empty' | 'too_long' | 'decided' | 'agent_left'

export class SecretError extends HttpError {
  constructor(status: number, public code: SecretCode, message: string, public ask?: PublicAsk) { super(status, message) }

  get body() {
    return { error: this.message, code: this.code, ...(this.ask ? { ask: this.ask } : {}) }
  }
}

export const secretsDisabled = () => new SecretError(503, 'secrets_disabled', 'secret requests are disabled on this server')
const expired = () => new SecretError(410, 'expired', 'this secret expired or was already taken')
const missing = () => new SecretError(404, 'not_found', 'no such secret request')
const wrongKind = () => new SecretError(400, 'wrong_kind', 'that card is not a secret request')

export const askSecretAttachmentKey = (messageId: string) => `${ASK_SECRET_KEY_PREFIX}${messageId}`
const entryKey = (messageId: string) => `cumora:ask-secret:${messageId}`

export function secretsEnabled(): boolean {
  return env.AGENT_RUNTIME_SECRET !== DEV_AGENT_RUNTIME_SECRET
}

function sealingKey(): Buffer {
  if (!secretsEnabled()) throw secretsDisabled()
  return createHmac('sha256', env.AGENT_RUNTIME_SECRET).update('cumora:ask-secret').digest()
}

export function sealSecret(value: string, messageId: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', sealingKey(), iv).setAAD(Buffer.from(messageId))
  const text = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), text]).toString('base64')
}

export function openSecret(sealed: string, messageId: string): Buffer | null {
  const key = sealingKey()
  const raw = Buffer.from(sealed, 'base64')
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12)).setAAD(Buffer.from(messageId))
    decipher.setAuthTag(raw.subarray(12, 28))
    return Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()])
  } catch {
    return null
  }
}

const DELETE_IF_SAME = `if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) end
return 0`

/** Seals `value` for the card `messageId` and stores it for the asking agent,
 *  replacing any stale entry. Call it inside the send transaction, with that
 *  transaction's client, once the card's row is locked and found open. If the
 *  transaction does not commit, await the returned undo: it deletes this
 *  entry only, never one a later send wrote. */
export async function storeSentSecret(
  client: Queryable, messageId: string, value: string,
): Promise<() => Promise<void>> {
  const sealed = sealSecret(value, messageId)
  const { rowCount } = await client.query(
    `SELECT 1 FROM message_asks
      WHERE message_id = $1 AND kind = 'secret' AND answered_at IS NULL
      FOR UPDATE`,
    [messageId],
  )
  if (!rowCount) throw new Error(`ask ${messageId} is not an open secret request`)
  await redis.set(entryKey(messageId), sealed, 'PX', SECRET_TTL_MS)
  return async () => { await redis.eval(DELETE_IF_SAME, 1, entryKey(messageId), sealed) }
}

function secretValue(input: unknown): string {
  const given = (input as { value?: unknown } | null)?.value
  const trimmed = typeof given === 'string' ? given.trim() : ''
  if (!trimmed) throw new SecretError(400, 'empty', 'the secret is empty')
  const value = trimmed.includes('\n') ? `${trimmed}\n` : trimmed
  if (Buffer.byteLength(value) > MAX_SECRET_BYTES) {
    throw new SecretError(400, 'too_long', `the secret must be at most ${MAX_SECRET_BYTES} bytes`)
  }
  return value
}

/** A person in the room sends the secret that card `messageId` asks for.
 *  Only its sealed form is kept (storeSentSecret), and the reply quoting the
 *  card says it was sent, never what it is. A dismissed card still takes it. */
export async function sendSecret(
  action: { messageId: string; companyId: string; personId: string },
  input: unknown,
): Promise<{ ask: PublicAsk; replyId: string }> {
  const asMissing = (e: unknown) => e instanceof HttpError && !(e instanceof SecretError) && e.status === 404 ? missing() : e
  const { ask: target } = await findAsk(action).catch((e: unknown) => { throw asMissing(e) })
  if (target.kind !== 'secret') throw wrongKind()
  if (!secretsEnabled()) throw secretsDisabled()
  const value = secretValue(input)
  const draft = replyDraft(action, target.conversationId,
    `🔑 Sent securely. @${target.agentId} takes it with cumora secret take ${target.messageId}.`)
  let undo = async () => {}
  const sent = await inAskTransaction(action, target.conversationId, async (client, locked) => {
    if (locked.answer) throw new SecretError(409, 'decided', 'someone sent it first', locked)
    const { rowCount: asking } = await client.query(
      `SELECT 1 FROM conversation_members cm
         JOIN participants p ON p.id = cm.participant_id AND p.company_id = cm.company_id
        WHERE cm.conversation_id = $1 AND cm.company_id = $2 AND cm.participant_id = $3 AND p.departed_at IS NULL`,
      [locked.conversationId, action.companyId, locked.agentId],
    )
    if (!asking) throw new SecretError(410, 'agent_left', 'the agent that asked has left this room')
    undo = await storeSentSecret(client, locked.messageId, value)
    return postAnswer(client, action, draft, { option: null, text: null })
  }).catch(async (e: unknown) => {
    await undo().catch((failed: unknown) => {
      console.error(`[ask-secret] ${action.messageId}: could not delete the entry of a send that did not commit: ${
        failed instanceof Error ? failed.message : String(failed)}`)
    })
    throw asMissing(e)
  })
  afterTextMessageCommitted(draft, sent.replyId, { push: false })
  return sent
}

function atLeast(version: string | null, minimum: string): boolean {
  const parts = (v: string | null) => v?.match(/^(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number) ?? null
  const have = parts(version)
  const need = parts(minimum)!
  if (!have) return false
  for (let i = 0; i < 3; i++) if (have[i] !== need[i]) return have[i] > need[i]
  return true
}

/** Why this agent's computer may not hold a secret, or null if it may: only
 *  a BYOA daemon of MIN_SECRET_DAEMON or later, not in unsandboxed mode. */
export async function computerRefusal(db: Queryable, companyId: string, agentId: string): Promise<SecretError | null> {
  const { rows: [computer] } = await db.query<{
    kind: string | null; daemon_version: string | null; unsandboxed_active: boolean | null
  }>(
    `SELECT c.kind, c.daemon_version, c.unsandboxed_active
       FROM participants p
       LEFT JOIN computers c
         ON c.id = p.computer_id AND c.company_id = p.company_id AND c.revoked_at IS NULL
      WHERE p.id = $1 AND p.company_id = $2 AND p.kind = 'agent'`,
    [agentId, companyId],
  )
  if (!computer?.kind || computer.kind === 'cloud') {
    return new SecretError(403, 'cloud_computer', 'secrets reach only agents on a computer of their own')
  }
  if (!atLeast(computer.daemon_version, MIN_SECRET_DAEMON)) {
    return new SecretError(403, 'old_daemon', `secrets need cumora ${MIN_SECRET_DAEMON} or later on the agent's computer`)
  }
  if (computer.unsandboxed_active) {
    return new SecretError(403, 'unsandboxed', 'secrets do not reach an agent whose computer runs unsandboxed')
  }
  return null
}

/** Why `agentId` may not take the secret sent to card `messageId` now, or null
 *  if it may. Pass a transaction's client to decide inside that transaction. */
export async function takeRefusal(
  db: Queryable,
  { companyId, agentId, messageId }: { companyId: string; agentId: string; messageId: string },
  now = Date.now(),
): Promise<SecretError | null> {
  const { rows: [row] } = await db.query<{ ask: PublicAsk; departed: boolean; member: boolean }>(
    `SELECT ${PUBLIC_ASK} AS ask,
            (p.id IS NULL OR p.departed_at IS NOT NULL) AS departed,
            EXISTS (SELECT 1 FROM conversation_members cm
                     WHERE cm.conversation_id = a.conversation_id
                       AND cm.company_id = a.company_id
                       AND cm.participant_id = $3) AS member
       FROM message_asks a
       LEFT JOIN participants p ON p.id = $3 AND p.company_id = a.company_id AND p.kind = 'agent'
      WHERE a.message_id = $1 AND a.company_id = $2`,
    [messageId, companyId, agentId],
  )
  if (!row) return missing()
  const { ask } = row
  if (ask.kind !== 'secret') return wrongKind()
  if (ask.agentId !== agentId) return new SecretError(403, 'not_asker', 'only the agent that asked can take this secret')
  if (row.departed) return new SecretError(403, 'departed', 'this agent has left the workspace')
  if (!row.member) return new SecretError(403, 'not_member', 'this agent has left the room')
  const computer = await computerRefusal(db, companyId, agentId)
  if (computer) return computer
  const state = secretState(ask, now)
  if (state === 'open') return new SecretError(409, 'not_sent', 'nobody has sent this secret yet')
  if (state === 'expired') return expired()
  if (ask.takenAt && Date.parse(ask.takenAt) + SECRET_TAKE_WINDOW_MS <= now) return expired()
  return null
}

/** The runtime attachment route's work for `attachments/ask-secret/<messageId>`:
 *  the secret's bytes for an agent that may take it. `readFor` is the message
 *  the daemon reads attachments of; only a read for the card itself (the
 *  `messageId` of `secret take`'s attachmentReads entry) takes, never a read
 *  of another row that names the key. The first take marks the card taken;
 *  every take leaves the entry until SECRET_TAKE_WINDOW_MS after the first,
 *  so a failed download can retry. */
export async function takeSecret(
  { companyId, agentId, messageId, readFor }: {
    companyId: string; agentId: string; messageId: string; readFor: string | undefined
  },
): Promise<Buffer> {
  if (!secretsEnabled()) throw secretsDisabled()
  if (readFor !== messageId) throw missing()
  const { rows: [card] } = await pool.query<{ conversation_id: string }>(
    `SELECT conversation_id FROM message_asks WHERE message_id = $1 AND company_id = $2`,
    [messageId, companyId],
  )
  if (!card) throw missing()
  const conversationId = card.conversation_id
  const value = await inAskTransaction({ messageId, companyId, personId: agentId }, conversationId, async (client, locked) => {
    const refusal = await takeRefusal(client, { companyId, agentId, messageId })
    if (refusal) throw refusal
    const sealed = await redis.get(entryKey(messageId))
    const opened = sealed === null ? null : openSecret(sealed, messageId)
    if (!opened) throw expired()
    if (locked.takenAt) return opened
    const { rows: [{ ask }] } = await client.query<{ ask: PublicAsk }>(
      `UPDATE message_asks a SET taken_at = NOW(), rev = a.rev + 1
        WHERE a.message_id = $1
        RETURNING ${PUBLIC_ASK} AS ask`,
      [messageId],
    )
    await enqueueBroadcast(client, CH_ASKS, {
      type: 'ask.updated', companyId, conversationId, messageId, ask, open: await openCounts(client, conversationId),
    })
    return opened
  })
  // The time left is read off the database's clock, which wrote taken_at: this server's clock may differ from it.
  const { rows: [{ left }] } = await pool.query<{ left: string }>(
    `SELECT $2::bigint + (EXTRACT(EPOCH FROM taken_at - clock_timestamp()) * 1000)::bigint AS left
       FROM message_asks WHERE message_id = $1`,
    [messageId, SECRET_TAKE_WINDOW_MS],
  )
  await redis.pexpire(entryKey(messageId), Math.max(1, Number(left)))
  return value
}
