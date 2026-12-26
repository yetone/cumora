/**
 * End-to-end PG16 + Redis + WebSocket durability regressions for collaborative
 * Yjs documents:
 *
 *  1. Human WS commit-before-broadcast: a rolled-back DB save leaves zero ghost
 *     text in peers, surfaces `doc.error`, keeps the sender unsaved, and blocks
 *     `@mention` wakes until the edit actually commits.
 *  2. Agent `applyAgentEdit` commit-before-broadcast: rolling back the caller's
 *     transaction leaves zero ghost text in open rooms or peers; committing
 *     delivers via the transactional outbox.
 *  3. `doc.ack` reconnect idempotency (including across compaction) and
 *     conflict rejection when an `updateId` is reused with different bytes.
 *  4. Load-race merging: committed updates arriving while a room is hydrating
 *     merge into `initialState` instead of being dropped.
 *  5. Redis reconnect catch-up: emitting `ready` on the subscriber reloads open
 *     rooms and fans out edits committed while pub/sub was disconnected.
 *  6. Read-only open purity: `readDocumentText`, `subscribe`, and opening a
 *     `createDocumentSession` write zero rows to `document_updates`.
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { after, afterEach, before, beforeEach, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { Client } from 'pg'
import WebSocket from 'ws'
import * as Y from 'yjs'
import { createWsTicket } from '../auth.js'
import { pool } from '../db/pool.js'
import { markdownToYXml, proseMirrorNodeToYXml } from '../documents/markdown.js'
import { compactDocument } from '../documents/persistence.js'
import {
  applyAgentEdit,
  applyCommittedUpdate,
  bootDocumentBus,
  evictDocumentRoom,
  readDocumentText,
  subscribe as roomSubscribe,
  unsubscribe as roomUnsubscribe,
} from '../documents/rooms.js'
import { drainRealtimeOutbox } from '../realtime-outbox.js'
import { CH_DOC_UPDATE, sub } from '../redis.js'
import { attachWebSocket } from '../ws.js'
import {
  ensureSchemaOnce,
  resetAllTables,
  seedUserMembership,
  teardownAll,
} from './_helpers.js'

type Frame = Record<string, unknown>

interface SocketHarness {
  socket: WebSocket
  messages: Frame[]
}

let server: Server
let wsUrl = ''
let wss: ReturnType<typeof attachWebSocket>
const openSockets = new Set<SocketHarness>()
const createdDocIds = new Set<string>()

function databaseUrl(): string {
  const url = process.env.INTEGRATION_DATABASE_URL ?? process.env.DATABASE_URL
  assert.ok(url, 'integration database URL is required')
  return url
}

async function waitForFrame(
  harness: SocketHarness,
  predicate: (frame: Frame) => boolean,
  label: string,
  timeoutMs = 5_000,
  fromIndex = 0,
): Promise<Frame> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const found = harness.messages.slice(fromIndex).find(predicate)
    if (found) return found
    await delay(10)
  }
  throw new Error(`timed out waiting for ${label}`)
}

async function openSocket(userId: string): Promise<SocketHarness> {
  const { ticket } = await createWsTicket(userId)
  const socket = new WebSocket(`${wsUrl}?t=${encodeURIComponent(ticket)}`)
  const harness: SocketHarness = { socket, messages: [] }
  socket.on('message', (raw) => {
    try {
      const parsed: unknown = JSON.parse(raw.toString())
      if (parsed && typeof parsed === 'object') harness.messages.push(parsed as Frame)
    } catch { /* ignore */ }
  })
  openSockets.add(harness)
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve())
    socket.once('error', reject)
  })
  await waitForFrame(harness, (f) => f.type === 'hello', `${userId} hello`)
  return harness
}

async function openDocSocket(userId: string, documentId: string): Promise<SocketHarness> {
  const harness = await openSocket(userId)
  harness.socket.send(JSON.stringify({ type: 'doc.subscribe', documentId, replaySupported: true }))
  const sync = await waitForFrame(
    harness,
    (f) => f.type === 'doc.sync' && f.documentId === documentId,
    `${userId} doc.sync`,
  )
  assert.equal(sync.durableAckSupported, true)
  return harness
}

async function closeSocket(harness: SocketHarness): Promise<void> {
  openSockets.delete(harness)
  if (harness.socket.readyState === WebSocket.CLOSED) return
  await new Promise<void>((resolve) => {
    harness.socket.once('close', () => resolve())
    harness.socket.close()
  })
}

async function seedFixture() {
  const suffix = randomUUID().replace(/-/g, '').slice(0, 10)
  const companyId = `co-dur-${suffix}`
  const documentId = `doc_${suffix}000000`
  const authorId = `u-author-${suffix}`
  const peerId = `u-peer-${suffix}`
  const agentId = `agent-${suffix}`

  await pool.query(
    `INSERT INTO companies (id, name, slug, owner_user_id) VALUES ($1, 'Durability', $2, $3)`,
    [companyId, companyId, authorId],
  )
  await seedUserMembership(authorId, companyId)
  await seedUserMembership(peerId, companyId)
  await pool.query(
    `INSERT INTO participants (id, company_id, kind, name, initial, avatar_bg, status)
     VALUES ($1, $2, 'agent', 'Nova', 'N', '#6366f1', 'avail')`,
    [agentId, companyId],
  )
  await pool.query(
    `INSERT INTO documents (id, company_id, title, created_by) VALUES ($1, $2, 'Durability doc', $3)`,
    [documentId, companyId, authorId],
  )
  createdDocIds.add(documentId)
  return { companyId, documentId, authorId, peerId, agentId }
}

function encodeDocText(text: string): Uint8Array {
  const doc = new Y.Doc()
  try {
    doc.getText('content').insert(0, text)
    return Y.encodeStateAsUpdate(doc)
  } finally {
    doc.destroy()
  }
}

async function waitForCondition(predicate: () => Promise<boolean> | boolean, label: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await delay(15)
  }
  throw new Error(`timed out waiting for ${label}`)
}

before(async () => {
  await ensureSchemaOnce()
  bootDocumentBus()
  server = createServer()
  wss = attachWebSocket(server)
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      assert.ok(address && typeof address === 'object')
      wsUrl = `ws://127.0.0.1:${address.port}/ws`
      resolve()
    })
  })
})

beforeEach(async () => {
  await resetAllTables()
})

afterEach(async () => {
  await pool.query(`DROP TRIGGER IF EXISTS fail_doc_updates_insert ON document_updates`).catch(() => {})
  await pool.query(`DROP FUNCTION IF EXISTS fail_doc_updates_insert_fn()`).catch(() => {})
  for (const id of createdDocIds) evictDocumentRoom(id)
  createdDocIds.clear()
  await Promise.allSettled([...openSockets].map(closeSocket))
  const deadline = Date.now() + 5_000
  while (wss.clients.size > 0 || pool.waitingCount > 0 || pool.idleCount !== pool.totalCount) {
    if (Date.now() >= deadline) break
    await delay(10)
  }
})

after(async () => {
  await Promise.allSettled([...openSockets].map(closeSocket))
  await delay(250)
  for (const socket of wss.clients) socket.terminate()
  await new Promise<void>((resolve) => wss.close(() => resolve()))
  await teardownAll(server)
})

test('[integration] DB save failure leaves zero ghost text in peers, surfaces doc.error, and recovers cleanly on retry with the same updateId', async () => {
  const { documentId, authorId, peerId, agentId } = await seedFixture()
  const author = await openDocSocket(authorId, documentId)
  const peer = await openDocSocket(peerId, documentId)
  const peerCursor = peer.messages.length

  // Inject a PostgreSQL failure on document_updates inserts to force rollback.
  await pool.query(`
    CREATE OR REPLACE FUNCTION fail_doc_updates_insert_fn() RETURNS trigger AS $$
    BEGIN
      RAISE EXCEPTION 'simulated document write failure';
    END;
    $$ LANGUAGE plpgsql;
    CREATE TRIGGER fail_doc_updates_insert
      BEFORE INSERT ON document_updates
      FOR EACH ROW EXECUTE FUNCTION fail_doc_updates_insert_fn();
  `)

  const updateId = `upd-fail-${randomUUID()}`
  const draftDoc = new Y.Doc()
  draftDoc.transact(() => {
    const frag = draftDoc.getXmlFragment('default')
    const p = new Y.XmlElement('paragraph')
    const text = new Y.XmlText()
    text.insert(0, 'Unsaved draft for ')
    const mention = new Y.XmlElement('mention')
    mention.setAttribute('id', agentId)
    p.insert(0, [text, mention])
    frag.insert(0, [p])
  })
  const updateB64 = Buffer.from(Y.encodeStateAsUpdate(draftDoc)).toString('base64')
  draftDoc.destroy()

  author.socket.send(JSON.stringify({ type: 'doc.update', documentId, updateId, updateB64 }))
  const errFrame = await waitForFrame(
    author,
    (f) => f.type === 'doc.error' && f.updateId === updateId,
    'author doc.error on rollback',
  )
  assert.equal(errFrame.code, 'save_failed')

  // Give any buggy broadcast time to leak — peer must see ZERO ghost text.
  await delay(150)
  assert.equal(
    peer.messages.slice(peerCursor).some((f) => f.type === 'doc.update'),
    false,
    'peer received a doc.update frame from a rolled-back save',
  )
  assert.equal(
    author.messages.some((f) => f.type === 'doc.ack' && f.updateId === updateId),
    false,
    'author received doc.ack despite rollback',
  )

  const updatesWhileFailed = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM document_updates WHERE document_id = $1`,
    [documentId],
  )
  const receiptsWhileFailed = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM document_update_receipts WHERE document_id = $1`,
    [documentId],
  )
  assert.equal(updatesWhileFailed.rows[0]?.n, 0)
  assert.equal(receiptsWhileFailed.rows[0]?.n, 0)

  // Heal the DB and reconnect author — retrying the exact same updateId commits,
  // peer receives the update, and author receives durable doc.ack.
  await pool.query(`DROP TRIGGER fail_doc_updates_insert ON document_updates`)
  await closeSocket(author)
  const authorReconnected = await openDocSocket(authorId, documentId)
  authorReconnected.socket.send(JSON.stringify({ type: 'doc.update', documentId, updateId, updateB64 }))

  const ack = await waitForFrame(
    authorReconnected,
    (f) => f.type === 'doc.ack' && f.updateId === updateId,
    'author durable doc.ack after recovery',
  )
  assert.equal(ack.durable, true)

  const peerUpdate = await waitForFrame(
    peer,
    (f) => f.type === 'doc.update' && f.documentId === documentId,
    'peer receiving committed edit',
    5_000,
    peerCursor,
  )
  const peerDoc = new Y.Doc()
  Y.applyUpdate(peerDoc, Buffer.from(String(peerUpdate.updateB64), 'base64'))
  assert.match(peerDoc.getXmlFragment('default').toString(), /Unsaved draft for/)
  peerDoc.destroy()

  // Post-ack mention notification persists exactly one mention from the author.
  authorReconnected.socket.send(JSON.stringify({
    type: 'doc.mention.notify',
    documentId,
    mentionedIds: [agentId],
  }))
  await waitForCondition(async () => {
    const { rows } = await pool.query<{ n: number }>(
      `SELECT COUNT(*)::int AS n FROM document_mentions WHERE document_id = $1`,
      [documentId],
    )
    return (rows[0]?.n ?? 0) === 1
  }, 'post-ack author mention row')
  const mentionRows = await pool.query<{ mentioner_id: string; mentioned_id: string }>(
    `SELECT mentioner_id, mentioned_id FROM document_mentions WHERE document_id = $1`,
    [documentId],
  )
  assert.deepEqual(mentionRows.rows, [{ mentioner_id: authorId, mentioned_id: agentId }])
})

test('[integration] applyAgentEdit rollback leaves zero ghost text in open rooms/peers and commit delivers via outbox', async () => {
  const { companyId, documentId, peerId, agentId } = await seedFixture()
  const peer = await openDocSocket(peerId, documentId)
  const peerCursor = peer.messages.length

  // Start a transaction, apply an agent edit, then ROLLBACK.
  const rollbackClient = await pool.connect()
  try {
    await rollbackClient.query('BEGIN')
    await applyAgentEdit(documentId, companyId, agentId, [{ kind: 'append', text: 'GHOST AGENT TEXT' }], rollbackClient)
    await rollbackClient.query('ROLLBACK')
  } finally {
    rollbackClient.release()
  }

  await drainRealtimeOutbox()
  await delay(150)

  assert.equal(
    peer.messages.slice(peerCursor).some((f) => f.type === 'doc.update'),
    false,
    'peer received uncommitted agent edit after rollback',
  )
  assert.equal(await readDocumentText(documentId, companyId), '')

  // A fresh subscriber must also see empty state (open room was never poisoned).
  const lateViewer = await openDocSocket(peerId, documentId)
  const lateSync = lateViewer.messages.find((f) => f.type === 'doc.sync' && f.documentId === documentId)
  assert.ok(lateSync && typeof lateSync.stateB64 === 'string')
  const lateDoc = new Y.Doc()
  Y.applyUpdate(lateDoc, Buffer.from(lateSync.stateB64, 'base64'))
  assert.equal(lateDoc.getXmlFragment('default').length, 0)
  lateDoc.destroy()

  // Now commit an agent edit on a raw transaction — outbox delivers to peers after COMMIT.
  const commitClient = await pool.connect()
  try {
    await commitClient.query('BEGIN')
    await applyAgentEdit(documentId, companyId, agentId, [{ kind: 'append', text: 'COMMITTED AGENT TEXT' }], commitClient)
    await commitClient.query('COMMIT')
  } finally {
    commitClient.release()
  }

  const outboxRows = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM realtime_outbox WHERE channel = $1`,
    [CH_DOC_UPDATE],
  )
  assert.equal(outboxRows.rows[0]?.n, 1)

  await drainRealtimeOutbox()
  const delivered = await waitForFrame(
    peer,
    (f) => f.type === 'doc.update' && f.documentId === documentId,
    'peer receiving committed agent edit via outbox',
    5_000,
    peerCursor,
  )
  const peerDoc = new Y.Doc()
  Y.applyUpdate(peerDoc, Buffer.from(String(delivered.updateB64), 'base64'))
  assert.match(peerDoc.getXmlFragment('default').toString(), /COMMITTED AGENT TEXT/)
  peerDoc.destroy()
})

test('[integration] duplicate replay of (documentId, authorId, updateId) is idempotent across reconnect and compaction, and rejects conflicting payload reuse', async () => {
  const { documentId, authorId, peerId } = await seedFixture()
  const author = await openDocSocket(authorId, documentId)
  const peer = await openDocSocket(peerId, documentId)

  const updateId = `upd-${randomUUID()}`
  const payload1 = Buffer.from(encodeDocText('hello durable world')).toString('base64')
  const payload2 = Buffer.from(encodeDocText('conflicting bytes')).toString('base64')

  // First send commits 1 row and returns durable doc.ack.
  author.socket.send(JSON.stringify({ type: 'doc.update', documentId, updateId, updateB64: payload1 }))
  const ack1 = await waitForFrame(
    author,
    (f) => f.type === 'doc.ack' && f.updateId === updateId,
    'first doc.ack',
  )
  assert.equal(ack1.durable, true)
  await waitForFrame(peer, (f) => f.type === 'doc.update' && f.documentId === documentId, 'peer update')

  const countAfterFirst = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM document_updates WHERE document_id = $1`,
    [documentId],
  )
  assert.equal(countAfterFirst.rows[0]?.n, 1)

  // Reconnect author and replay exact same updateId + payload1 -> 0 new rows, still acked.
  await closeSocket(author)
  const authorReconnected = await openDocSocket(authorId, documentId)
  const peerCountBeforeReplay = peer.messages.filter((f) => f.type === 'doc.update').length

  authorReconnected.socket.send(JSON.stringify({ type: 'doc.update', documentId, updateId, updateB64: payload1 }))
  const ack2 = await waitForFrame(
    authorReconnected,
    (f) => f.type === 'doc.ack' && f.updateId === updateId,
    'duplicate replay doc.ack',
  )
  assert.equal(ack2.durable, true)
  await delay(100)

  const countAfterReplay = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM document_updates WHERE document_id = $1`,
    [documentId],
  )
  assert.equal(countAfterReplay.rows[0]?.n, 1)
  assert.equal(peer.messages.filter((f) => f.type === 'doc.update').length, peerCountBeforeReplay)

  // Compact document_updates into document_snapshots, then replay again — receipts survive compaction!
  assert.equal(await compactDocument(pool, documentId), true)
  const countAfterCompact = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM document_updates WHERE document_id = $1`,
    [documentId],
  )
  assert.equal(countAfterCompact.rows[0]?.n, 0)

  const ackCursor = authorReconnected.messages.length
  authorReconnected.socket.send(JSON.stringify({ type: 'doc.update', documentId, updateId, updateB64: payload1 }))
  await waitForFrame(
    authorReconnected,
    (f) => f.type === 'doc.ack' && f.updateId === updateId,
    'post-compaction duplicate doc.ack',
    5_000,
    ackCursor,
  )
  const countAfterPostCompactReplay = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM document_updates WHERE document_id = $1`,
    [documentId],
  )
  assert.equal(countAfterPostCompactReplay.rows[0]?.n, 0)

  // Reusing the same updateId with DIFFERENT bytes must be rejected with update_id_conflict.
  const errCursor = authorReconnected.messages.length
  authorReconnected.socket.send(JSON.stringify({ type: 'doc.update', documentId, updateId, updateB64: payload2 }))
  const conflict = await waitForFrame(
    authorReconnected,
    (f) => f.type === 'doc.error' && f.updateId === updateId,
    'update_id_conflict doc.error',
    5_000,
    errCursor,
  )
  assert.equal(conflict.code, 'update_id_conflict')
  const countAfterConflict = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM document_updates WHERE document_id = $1`,
    [documentId],
  )
  assert.equal(countAfterConflict.rows[0]?.n, 0)
})

test('[integration] committed updates arriving while a room is loading merge into initialState instead of being dropped', async () => {
  const { companyId, documentId, authorId } = await seedFixture()

  // Seed initial committed state U1 in DB.
  const baseDoc = new Y.Doc()
  baseDoc.getText('content').insert(0, 'BASE:')
  const u1 = Y.encodeStateAsUpdate(baseDoc)
  await pool.query(
    `INSERT INTO document_updates (document_id, author_id, update_bytes) VALUES ($1, $2, $3)`,
    [documentId, authorId, Buffer.from(u1)],
  )
  // Prepare a dependent second update U2 that will arrive while the room is loading U1.
  let u2: Uint8Array | null = null
  baseDoc.on('update', (u) => { u2 = u })
  baseDoc.getText('content').insert(5, 'MIDLOAD')
  baseDoc.destroy()
  assert.ok(u2)

  const barrier = new Client({ connectionString: databaseUrl() })
  const observer = new Client({ connectionString: databaseUrl() })
  await Promise.all([barrier.connect(), observer.connect()])
  const subscriber = { originId: 'load-race-sub', onUpdate: () => {}, onAwareness: () => {} }
  try {
    await barrier.query('BEGIN')
    await barrier.query('LOCK TABLE document_snapshots IN ACCESS EXCLUSIVE MODE')

    // Start subscribing — hydration blocks on document_snapshots lock.
    const subscribePromise = roomSubscribe(documentId, companyId, subscriber)
    await waitForCondition(async () => {
      const { rows } = await observer.query<{ n: number }>(
        `SELECT COUNT(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database()
            AND wait_event_type = 'Lock'
            AND query ILIKE '%FROM document_snapshots%'`,
      )
      return (rows[0]?.n ?? 0) >= 1
    }, 'blocked hydration query')

    // Deliver U2 while room hydration is still blocked!
    applyCommittedUpdate({
      type: 'doc.update',
      companyId,
      documentId,
      authorId,
      originId: 'remote-peer',
      updateB64: Buffer.from(u2).toString('base64'),
    })

    await barrier.query('COMMIT')
    const { initialState } = await subscribePromise
    const hydrated = new Y.Doc()
    Y.applyUpdate(hydrated, initialState)
    assert.equal(hydrated.getText('content').toString(), 'BASE:MIDLOAD')
    hydrated.destroy()
  } finally {
    roomUnsubscribe(documentId, subscriber)
    await barrier.query('ROLLBACK').catch(() => {})
    await Promise.allSettled([barrier.end(), observer.end()])
  }
})

test('[integration] Redis reconnect reloads open rooms and pushes missed committed edits to subscribers', async () => {
  const { documentId, authorId, peerId } = await seedFixture()
  const peer = await openDocSocket(peerId, documentId)
  const cursor = peer.messages.length

  // Simulate another server committing directly to PostgreSQL while this server's
  // Redis pub/sub connection missed the message.
  const missedBytes = encodeDocText('MISSED DURING REDIS OUTAGE')
  await pool.query(
    `INSERT INTO document_updates (document_id, author_id, update_bytes) VALUES ($1, $2, $3)`,
    [documentId, authorId, Buffer.from(missedBytes)],
  )

  // Emit Redis `ready` (reconnect event) — bootDocumentBus must re-subscribe & reload open rooms.
  sub.emit('ready')

  const caughtUp = await waitForFrame(
    peer,
    (f) => f.type === 'doc.update' && f.documentId === documentId,
    'peer catch-up delta after Redis reconnect',
    5_000,
    cursor,
  )
  const peerDoc = new Y.Doc()
  Y.applyUpdate(peerDoc, Buffer.from(String(caughtUp.updateB64), 'base64'))
  assert.equal(peerDoc.getText('content').toString(), 'MISSED DURING REDIS OUTAGE')
  peerDoc.destroy()
})

test('[integration] opening or reading a document performs zero writes to document_updates', async () => {
  const { companyId, documentId, authorId, peerId } = await seedFixture()

  // Seed a document containing markdown image syntax AND a native image missing
  // storageKey (both previously triggered unsolicited writes during open/read).
  const seedDoc = new Y.Doc()
  const fragment = seedDoc.getXmlFragment('default')
  const mdParagraph = new Y.XmlElement('paragraph')
  const mdText = new Y.XmlText()
  mdText.insert(0, '![chart](/uploads/attachments/chart.png)')
  mdParagraph.insert(0, [mdText])
  const nativeImage = proseMirrorNodeToYXml({
    type: 'image',
    attrs: { src: '/uploads/attachments/raw.png', alt: 'raw', title: null },
  })
  fragment.push([mdParagraph, nativeImage, ...markdownToYXml('Read-only paragraph')])
  await pool.query(
    `INSERT INTO document_updates (document_id, author_id, update_bytes) VALUES ($1, $2, $3)`,
    [documentId, authorId, Buffer.from(Y.encodeStateAsUpdate(seedDoc))],
  )
  seedDoc.destroy()

  const beforeUpdates = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM document_updates WHERE document_id = $1`,
    [documentId],
  )
  const beforeOutbox = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM realtime_outbox WHERE channel = $1`,
    [CH_DOC_UPDATE],
  )

  // 1. Plain-text read
  const body = await readDocumentText(documentId, companyId)
  assert.match(body, /Read-only paragraph/)

  // 2. Direct room subscribe
  const probeSub = { originId: 'readonly-probe', onUpdate: () => {}, onAwareness: () => {} }
  await roomSubscribe(documentId, companyId, probeSub)
  roomUnsubscribe(documentId, probeSub)

  // 3. Full WS doc.subscribe + doc.sync round-trip
  const viewer = await openDocSocket(peerId, documentId)
  await delay(150)
  await closeSocket(viewer)

  const afterUpdates = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM document_updates WHERE document_id = $1`,
    [documentId],
  )
  const afterOutbox = await pool.query<{ n: number }>(
    `SELECT COUNT(*)::int AS n FROM realtime_outbox WHERE channel = $1`,
    [CH_DOC_UPDATE],
  )
  assert.equal(afterUpdates.rows[0]?.n, beforeUpdates.rows[0]?.n, 'read/open mutated document_updates')
  assert.equal(afterOutbox.rows[0]?.n, beforeOutbox.rows[0]?.n, 'read/open enqueued CH_DOC_UPDATE')
})
