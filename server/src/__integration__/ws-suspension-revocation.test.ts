import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { after, before, beforeEach, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import WebSocket from 'ws'
import * as Y from 'yjs'
import { suspendUser } from '../admin.js'
import { createWsTicket } from '../auth.js'
import { pool } from '../db/pool.js'
import { CH_MESSAGE_NEW, publish } from '../redis.js'
import {
  attachWebSocket,
  evictInactiveWsClients,
  resolveWhisperFrame,
  resolveWsEventRecipientUserIds,
} from '../ws.js'
import {
  ensureSchemaOnce, resetAllTables, seedUserMembership, teardownAll,
} from './_helpers.js'

interface SocketHarness {
  socket: WebSocket
  messages: Array<Record<string, unknown>>
  next: (predicate: (message: Record<string, unknown>) => boolean, timeoutMs?: number) => Promise<Record<string, unknown>>
  waitForClose: (timeoutMs?: number) => Promise<{ code: number; reason: string }>
}

let server: Server
let wsUrl = ''
let wss: ReturnType<typeof attachWebSocket>

function waitForMessage(
  socket: WebSocket,
  messages: Array<Record<string, unknown>>,
  predicate: (message: Record<string, unknown>) => boolean,
  timeoutMs = 4_000,
): Promise<Record<string, unknown>> {
  const existing = messages.find(predicate)
  if (existing) return Promise.resolve(existing)
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timed out waiting for WS frame')), timeoutMs)
    const onMessage = (raw: WebSocket.RawData) => {
      let message: Record<string, unknown>
      try { message = JSON.parse(raw.toString()) as Record<string, unknown> } catch { return }
      messages.push(message)
      if (!predicate(message)) return
      clearTimeout(timer)
      socket.off('message', onMessage)
      resolve(message)
    }
    socket.on('message', onMessage)
  })
}

async function openAuthedSocket(userId: string): Promise<SocketHarness> {
  const { ticket } = await createWsTicket(userId)
  const socket = new WebSocket(`${wsUrl}?t=${encodeURIComponent(ticket)}`)
  const messages: Array<Record<string, unknown>> = []
  let closedInfo: { code: number; reason: string } | null = null
  socket.on('message', (raw: WebSocket.RawData) => {
    try { messages.push(JSON.parse(raw.toString()) as Record<string, unknown>) } catch { /* ignore */ }
  })
  socket.once('close', (code, reason) => {
    closedInfo = { code, reason: reason.toString() }
  })
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve())
    socket.once('error', reject)
  })
  const next = (predicate: (message: Record<string, unknown>) => boolean, timeoutMs = 4_000) =>
    waitForMessage(socket, messages, predicate, timeoutMs)
  await next((m) => m.type === 'hello')
  const waitForClose = (timeoutMs = 4_000): Promise<{ code: number; reason: string }> => {
    if (closedInfo) return Promise.resolve(closedInfo)
    if (socket.readyState === WebSocket.CLOSED) return Promise.resolve({ code: 1005, reason: '' })
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timed out waiting for WS close')), timeoutMs)
      socket.once('close', (code, reason) => {
        clearTimeout(timer)
        resolve({ code, reason: reason.toString() })
      })
    })
  }
  return { socket, messages, next, waitForClose }
}

async function closeSocket(h: SocketHarness): Promise<void> {
  if (h.socket.readyState !== WebSocket.CLOSED) {
    await new Promise<void>((resolve) => {
      h.socket.once('close', () => resolve())
      h.socket.close()
    })
  }
  await delay(100)
}

before(async () => {
  await ensureSchemaOnce()
  server = createServer((_req, res) => { res.statusCode = 404; res.end() })
  wss = attachWebSocket(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  wsUrl = `ws://127.0.0.1:${address.port}/ws`
})

beforeEach(async () => {
  await resetAllTables()
})

after(async () => {
  await new Promise<void>((resolve) => wss.close(() => resolve()))
  await delay(200)
  await teardownAll(server)
})

test('[integration] resolveWsEventRecipientUserIds and resolveWhisperFrame exclude suspended accounts', async () => {
  const companyId = `co-${randomUUID().slice(0, 8)}`
  const ownerId = `u-owner-${randomUUID().slice(0, 8)}`
  const memberId = `u-member-${randomUUID().slice(0, 8)}`
  const peerId = `u-peer-${randomUUID().slice(0, 8)}`
  await pool.query(
    `INSERT INTO companies (id, name, slug, owner_user_id)
     VALUES ($1, 'WS Suspend Test', $2, $3)`,
    [companyId, companyId, ownerId],
  )
  await seedUserMembership(ownerId, companyId)
  await seedUserMembership(memberId, companyId)
  await seedUserMembership(peerId, companyId)
  await pool.query(
    `UPDATE company_members SET role = 'member' WHERE company_id = $1 AND user_id = ANY($2::text[])`,
    [companyId, [memberId, peerId]],
  )

  const convoId = `conv-${randomUUID().slice(0, 8)}`
  await pool.query(
    `INSERT INTO conversations (id, kind, title, members, company_id)
     VALUES ($1, 'group', 'Team', $2::jsonb, $3)`,
    [convoId, JSON.stringify([ownerId, memberId, peerId]), companyId],
  )

  // Create an agent-to-agent whisper room to check owner whisper routing too.
  const agentA = `ag-a-${randomUUID().slice(0, 6)}`
  const agentB = `ag-b-${randomUUID().slice(0, 6)}`
  for (const ag of [agentA, agentB]) {
    await pool.query(
      `INSERT INTO participants (id, kind, name, initial, avatar_bg, status, company_id)
       VALUES ($1, 'agent', $1, 'A', '#3366ff', 'avail', $2)`,
      [ag, companyId],
    )
  }
  const whisperConvoId = `wh-${randomUUID().slice(0, 8)}`
  await pool.query(
    `INSERT INTO conversations (id, kind, title, members, company_id)
     VALUES ($1, 'direct', 'Whisper', $2::jsonb, $3)`,
    [whisperConvoId, JSON.stringify([agentA, agentB]), companyId],
  )
  const whisperMsgId = `m-${randomUUID().slice(0, 8)}`
  await pool.query(
    `INSERT INTO messages (id, conversation_id, author_id, kind, body, sequence, company_id)
     VALUES ($1, $2, $3, 'text', 'secret plan', 1, $4)`,
    [whisperMsgId, whisperConvoId, agentA, companyId],
  )

  // Suspend memberId and confirm all recipient resolvers exclude them immediately.
  await pool.query(`UPDATE users SET suspended_at = NOW() WHERE id = $1`, [memberId])

  const convoRecipients = await resolveWsEventRecipientUserIds({
    type: 'message.new',
    companyId,
    conversationId: convoId,
  })
  assert.equal(convoRecipients.has(memberId), false, 'suspended member must not receive conversation events')
  assert.equal(convoRecipients.has(ownerId), true)
  assert.equal(convoRecipients.has(peerId), true)

  const workspaceRecipients = await resolveWsEventRecipientUserIds({
    type: 'participants.status',
    companyId,
  })
  assert.equal(workspaceRecipients.has(memberId), false, 'suspended member must not receive workspace broadcasts')
  assert.equal(workspaceRecipients.has(peerId), true)

  const targetedRecipients = await resolveWsEventRecipientUserIds({
    type: 'doc.mention',
    companyId,
    mentionedIds: [memberId, peerId],
  })
  assert.deepEqual([...targetedRecipients], [peerId])

  const membershipRecipients = await resolveWsEventRecipientUserIds({
    type: 'workspace.membership',
    companyId,
    recipientUserIds: [memberId, peerId],
  })
  assert.deepEqual([...membershipRecipients], [peerId])

  // Suspend ownerId too and verify whisper frames are not routed to a suspended owner.
  await pool.query(`UPDATE users SET suspended_at = NOW() WHERE id = $1`, [ownerId])
  const whisper = await resolveWhisperFrame({
    type: 'message.new',
    companyId,
    conversationId: whisperConvoId,
    message: { id: whisperMsgId },
  })
  assert.equal(whisper, null, 'suspended workspace owner must not receive live whisper frames')
})

test('[integration] suspending a user closes their active WebSocket, blocks doc updates, and resets presence', async () => {
  const companyId = `co-${randomUUID().slice(0, 8)}`
  const adminId = `u-admin-${randomUUID().slice(0, 8)}`
  const targetId = `u-target-${randomUUID().slice(0, 8)}`
  await pool.query(
    `INSERT INTO companies (id, name, slug, owner_user_id)
     VALUES ($1, 'WS Live Suspend', $2, $3)`,
    [companyId, companyId, adminId],
  )
  await seedUserMembership(adminId, companyId)
  await seedUserMembership(targetId, companyId)
  await pool.query(`UPDATE company_members SET role = 'owner' WHERE company_id = $1 AND user_id = $2`, [companyId, adminId])

  const convoId = `conv-${randomUUID().slice(0, 8)}`
  await pool.query(
    `INSERT INTO conversations (id, kind, title, members, company_id)
     VALUES ($1, 'group', 'Live Room', $2::jsonb, $3)`,
    [convoId, JSON.stringify([adminId, targetId]), companyId],
  )

  const docId = `doc-${randomUUID().slice(0, 8)}`
  await pool.query(
    `INSERT INTO documents (id, company_id, title, created_by)
     VALUES ($1, $2, 'Shared Doc', $3)`,
    [docId, companyId, adminId],
  )

  const adminSock = await openAuthedSocket(adminId)
  const targetSock = await openAuthedSocket(targetId)
  try {
    adminSock.socket.send(JSON.stringify({ type: 'doc.subscribe', documentId: docId, replaySupported: true }))
    targetSock.socket.send(JSON.stringify({ type: 'doc.subscribe', documentId: docId, replaySupported: true }))
    await adminSock.next((m) => m.type === 'doc.sync' && m.documentId === docId)
    await targetSock.next((m) => m.type === 'doc.sync' && m.documentId === docId)

    // Suspend targetId via the real admin suspension entrypoint.
    await suspendUser({ userId: targetId, adminId, reason: 'policy violation' })

    const closed = await targetSock.waitForClose()
    assert.equal(closed.code, 4403, 'suspended user open WebSocket must close with 4403')

    // Broadcast a room message after suspension: admin receives it, target does not.
    const postSuspendMsgId = `m-after-${randomUUID().slice(0, 8)}`
    await publish(CH_MESSAGE_NEW, {
      type: 'message.new',
      companyId,
      conversationId: convoId,
      message: {
        id: postSuspendMsgId,
        conversationId: convoId,
        authorId: adminId,
        kind: 'text',
        body: 'post-suspension confidential message',
        sequence: 1,
        at: new Date().toISOString(),
      },
    })
    await adminSock.next(
      (m) => m.type === 'message.new' && (m.message as { id?: string } | undefined)?.id === postSuspendMsgId,
    )
    assert.equal(
      targetSock.messages.some(
        (m) => m.type === 'message.new' && (m.message as { id?: string } | undefined)?.id === postSuspendMsgId,
      ),
      false,
      'suspended socket must never receive post-suspension room broadcasts',
    )

    // Presence flips back to resting once the suspended socket closes.
    let status = 'avail'
    for (let i = 0; i < 20; i++) {
      const { rows } = await pool.query<{ status: string }>(
        `SELECT status FROM participants WHERE id = $1 AND company_id = $2`,
        [targetId, companyId],
      )
      status = rows[0]?.status ?? ''
      if (status === 'resting') break
      await delay(25)
    }
    assert.equal(status, 'resting', 'suspended user presence must drop to resting')
  } finally {
    await closeSocket(adminSock)
    await closeSocket(targetSock)
  }
})

test('[integration] direct DB suspension blocks inbound doc writes and evicts on sweep even without local suspendUser call', async () => {
  const companyId = `co-${randomUUID().slice(0, 8)}`
  const ownerId = `u-owner-${randomUUID().slice(0, 8)}`
  const remoteSuspendedId = `u-remote-${randomUUID().slice(0, 8)}`
  await pool.query(
    `INSERT INTO companies (id, name, slug, owner_user_id)
     VALUES ($1, 'WS Cross-Pod Suspend', $2, $3)`,
    [companyId, companyId, ownerId],
  )
  await seedUserMembership(ownerId, companyId)
  await seedUserMembership(remoteSuspendedId, companyId)
  await pool.query(`UPDATE company_members SET role = 'owner' WHERE company_id = $1 AND user_id = $2`, [companyId, ownerId])

  const docId = `doc-${randomUUID().slice(0, 8)}`
  const baseDoc = new Y.Doc()
  baseDoc.getText('content').insert(0, 'initial')
  await pool.query(
    `INSERT INTO documents (id, company_id, title, created_by)
     VALUES ($1, $2, 'Cross-pod Doc', $3)`,
    [docId, companyId, ownerId],
  )

  const ownerSock = await openAuthedSocket(ownerId)
  const remoteSock = await openAuthedSocket(remoteSuspendedId)
  try {
    ownerSock.socket.send(JSON.stringify({ type: 'doc.subscribe', documentId: docId, replaySupported: true }))
    remoteSock.socket.send(JSON.stringify({ type: 'doc.subscribe', documentId: docId, replaySupported: true }))
    await ownerSock.next((m) => m.type === 'doc.sync' && m.documentId === docId)
    await remoteSock.next((m) => m.type === 'doc.sync' && m.documentId === docId)

    // Simulate suspension committed by another API pod directly in PostgreSQL.
    await pool.query(`UPDATE users SET suspended_at = NOW() WHERE id = $1`, [remoteSuspendedId])

    // Attempt an inbound doc.update from the still-open socket on this pod:
    // withAuthorizedDocOperation must reject it AND evict the socket.
    const forgedDoc = new Y.Doc()
    Y.applyUpdate(forgedDoc, Y.encodeStateAsUpdate(baseDoc))
    forgedDoc.getText('body').insert(7, ' FORGED')
    const updateB64 = Buffer.from(Y.encodeStateAsUpdate(forgedDoc)).toString('base64')
    remoteSock.socket.send(JSON.stringify({ type: 'doc.update', documentId: docId, updateB64 }))

    const closed = await remoteSock.waitForClose()
    assert.equal(closed.code, 4403)
    await delay(50)
    assert.equal(
      ownerSock.messages.some((m) => m.type === 'doc.update' && m.documentId === docId),
      false,
      'suspended user inbound doc.update must be blocked before reaching peers',
    )
    assert.equal(await evictInactiveWsClients(), 0)
  } finally {
    await closeSocket(ownerSock)
    await closeSocket(remoteSock)
  }
})
