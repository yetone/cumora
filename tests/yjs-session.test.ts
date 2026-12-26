import assert from 'node:assert/strict'
import { test } from 'node:test'
import * as Y from 'yjs'
import type { WsEvent } from '../src/api/client'
import { createDocumentSession, type DocumentTransport } from '../src/lib/yjsSession'

const documentId = 'test-document'
const options = { documentId, user: { id: 'user', name: 'User', color: '#123456' } }

class Transport implements DocumentTransport {
  server = new Y.Doc()
  open = true
  subscribed = false
  failUpdates = false
  dropUpdates = false
  failSubscribe = false
  sent: Array<{ type: string; updateB64?: string }> = []
  listeners = new Set<(event: WsEvent) => void>()

  async connect() {}
  isOpen() { return this.open }
  on(listener: (event: WsEvent) => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  send(payload: unknown) {
    const frame = payload as { type: string; updateB64?: string }
    this.sent.push(frame)
    if (!this.open) return false
    if (frame.type === 'doc.subscribe') {
      if (this.failSubscribe) return false
      this.subscribed = true
    }
    if (frame.type === 'doc.unsubscribe') this.subscribed = false
    if (frame.type === 'doc.update') {
      if (this.failUpdates) return false
      if (this.subscribed && !this.dropUpdates) {
        Y.applyUpdate(this.server, Buffer.from(frame.updateB64!, 'base64'))
      }
    }
    return true
  }
  emit(event: WsEvent) { this.listeners.forEach((listener) => { listener(event) }) }
  disconnect() { this.open = false; this.subscribed = false }
  hello() {
    this.open = true
    this.emit({ type: 'hello' } as WsEvent)
  }
  snapshot() {
    assert.ok(this.subscribed)
    this.emit({ type: 'doc.sync', documentId, originId: 'server',
      stateB64: Buffer.from(Y.encodeStateAsUpdate(this.server)).toString('base64') })
  }
}

for (const dropUpdates of [false, true]) {
  test(`offline edit, reconnect, continue, reopen (silent loss: ${dropUpdates})`, async (t) => {
    const transport = new Transport()
    transport.server.getText('content').insert(0, 'A')
    const session = createDocumentSession(options, transport)
    t.after(() => { session.destroy(); transport.server.destroy() })
    await Promise.resolve()
    transport.snapshot()
    await session.synced

    if (dropUpdates) transport.dropUpdates = true
    else transport.disconnect()
    session.doc.getText('content').insert(1, 'B')
    assert.equal(transport.server.getText('content').toString(), 'A')

    transport.disconnect()
    transport.dropUpdates = false
    transport.hello()
    transport.snapshot()
    session.doc.getText('content').insert(2, 'C')
    assert.equal(session.doc.getText('content').toString(), 'ABC')
    assert.equal(transport.server.getText('content').toString(), 'ABC')

    session.destroy()
    const reopened = createDocumentSession(options, transport)
    t.after(() => reopened.destroy())
    await Promise.resolve()
    transport.snapshot()
    await reopened.synced
    assert.equal(reopened.doc.getText('content').toString(), 'ABC')
  })
}

test('failed replay retries without another edit or reconnect and does not signal success early', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const transport = new Transport()
  const states: Array<Error | null> = []
  const session = createDocumentSession({ ...options, onSyncState: (error) => states.push(error) }, transport)
  t.after(() => { session.destroy(); transport.server.destroy() })
  await Promise.resolve()
  session.doc.getText('content').insert(0, 'A')
  transport.failUpdates = true
  transport.snapshot()
  let synced = false
  void session.synced.then(() => { synced = true })
  await Promise.resolve()
  assert.equal(synced, false)
  assert.deepEqual(states, [])
  transport.failUpdates = false
  t.mock.timers.tick(500)
  await session.synced
  assert.deepEqual(states, [null])
  assert.equal(transport.server.getText('content').toString(), 'A')
})

test('failed live updates retain Yjs dependencies when later edits are sent', async (t) => {
  const transport = new Transport()
  const session = createDocumentSession(options, transport)
  t.after(() => { session.destroy(); transport.server.destroy() })
  await Promise.resolve()
  transport.snapshot()
  transport.failUpdates = true
  session.doc.getText('content').insert(0, 'B')
  transport.failUpdates = false
  session.doc.getText('content').insert(1, 'C')
  assert.equal(transport.server.getText('content').toString(), 'BC')
})

test('reconnect merges offline deletion, remote edits, and edits while awaiting snapshot', async (t) => {
  const transport = new Transport()
  transport.server.getText('content').insert(0, 'AB')
  const session = createDocumentSession(options, transport)
  t.after(() => { session.destroy(); transport.server.destroy() })
  await Promise.resolve()
  transport.snapshot()
  transport.disconnect()
  session.doc.getText('content').delete(1, 1)
  transport.server.getText('content').insert(2, 'R')
  transport.hello()
  const before = transport.sent.length
  session.doc.getText('content').insert(1, 'C')
  assert.equal(transport.sent.length, before)
  transport.snapshot()
  const result = session.doc.getText('content').toString()
  assert.ok(result.includes('A') && result.includes('C') && result.includes('R'))
  assert.ok(!result.includes('B'))
  assert.equal(transport.server.getText('content').toString(), result)
})

test('failed subscription retries; destroying a session cancels retry and deferred connect', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const transport = new Transport()
  transport.failSubscribe = true
  const session = createDocumentSession(options, transport)
  t.after(() => transport.server.destroy())
  await Promise.resolve()
  assert.equal(transport.subscribed, false)
  transport.failSubscribe = false
  t.mock.timers.tick(500)
  assert.equal(transport.subscribed, true)
  transport.failUpdates = true
  transport.snapshot()
  session.destroy()
  const count = transport.sent.length
  t.mock.timers.tick(1000)
  assert.equal(transport.sent.length, count)
  const immediatelyClosed = createDocumentSession(options, transport)
  immediatelyClosed.destroy()
  const closedCount = transport.sent.length
  await Promise.resolve()
  assert.equal(transport.sent.length, closedCount)
})

class DurableTransport implements DocumentTransport {
  server = new Y.Doc()
  open = true
  subscribed = false
  autoAck = false
  dropUpdates = false
  sent: Array<{ type: string; documentId?: string; updateId?: string; updateB64?: string; mentionedIds?: string[] }> = []
  listeners = new Set<(event: WsEvent) => void>()

  async connect() {}
  isOpen() { return this.open }
  on(listener: (event: WsEvent) => void) {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  send(payload: unknown) {
    const frame = payload as { type: string; documentId?: string; updateId?: string; updateB64?: string; mentionedIds?: string[] }
    this.sent.push(frame)
    if (!this.open) return false
    if (frame.type === 'doc.subscribe') this.subscribed = true
    if (frame.type === 'doc.unsubscribe') this.subscribed = false
    if (frame.type === 'doc.update' && this.subscribed && !this.dropUpdates) {
      Y.applyUpdate(this.server, Buffer.from(frame.updateB64!, 'base64'))
      if (this.autoAck && frame.updateId) {
        this.ack(frame.updateId)
      }
    }
    return true
  }
  emit(event: WsEvent) { this.listeners.forEach((listener) => { listener(event) }) }
  disconnect() { this.open = false; this.subscribed = false }
  hello() {
    this.open = true
    this.emit({ type: 'hello', instanceId: 'test', ts: Date.now() })
  }
  snapshot() {
    assert.ok(this.subscribed)
    this.emit({
      type: 'doc.sync',
      documentId,
      originId: 'server',
      durableAckSupported: true,
      stateB64: Buffer.from(Y.encodeStateAsUpdate(this.server)).toString('base64'),
    })
  }
  ack(updateId: string) {
    this.emit({ type: 'doc.ack', documentId, updateId, durable: true })
  }
}

function insertMention(doc: Y.Doc, mentionId: string): Y.XmlElement {
  const fragment = doc.getXmlFragment('default')
  const paragraph = new Y.XmlElement('paragraph')
  const mention = new Y.XmlElement('mention')
  mention.setAttribute('id', mentionId)
  paragraph.insert(0, [mention])
  fragment.insert(fragment.length, [paragraph])
  return mention
}

test('durable-ack mode sends zero updates on read-only open and waits for doc.ack before marking saved', async (t) => {
  const transport = new DurableTransport()
  transport.server.getText('content').insert(0, 'initial')
  const pendingStates: boolean[] = []
  const syncStates: Array<Error | null> = []
  const session = createDocumentSession({
    ...options,
    onPendingChange: (pending) => pendingStates.push(pending),
    onSyncState: (error) => syncStates.push(error),
  }, transport)
  t.after(() => { session.destroy(); transport.server.destroy() })

  await Promise.resolve()
  transport.snapshot()
  await session.synced

  // Opening a document without local edits must emit zero doc.update frames.
  assert.equal(transport.sent.filter((f) => f.type === 'doc.update').length, 0)
  assert.equal(session.hasPendingUpdates(), false)

  session.doc.getText('content').insert(7, ' edit')
  const updates = transport.sent.filter((f) => f.type === 'doc.update')
  assert.equal(updates.length, 1)
  assert.ok(updates[0].updateId)
  // Still unsaved until doc.ack arrives.
  assert.equal(session.hasPendingUpdates(), true)
  assert.deepEqual(pendingStates, [true])

  transport.ack(updates[0].updateId!)
  assert.equal(session.hasPendingUpdates(), false)
  assert.deepEqual(pendingStates, [true, false])
  assert.equal(syncStates.at(-1), null)
})

test('durable-ack mode resends the exact updateId across reconnect and surfaces doc.error without marking saved', async (t) => {
  const transport = new DurableTransport()
  const syncStates: Array<Error | null> = []
  const session = createDocumentSession({
    ...options,
    onSyncState: (error) => syncStates.push(error),
  }, transport)
  t.after(() => { session.destroy(); transport.server.destroy() })

  await Promise.resolve()
  transport.snapshot()
  await session.synced

  // Simulate an edit whose ACK is lost during a disconnect.
  transport.dropUpdates = true
  session.doc.getText('content').insert(0, 'draft')
  const firstSend = transport.sent.find((f) => f.type === 'doc.update')
  assert.ok(firstSend?.updateId)
  assert.equal(session.hasPendingUpdates(), true)

  // Server save error keeps the edit unsaved and surfaces the error.
  transport.emit({
    type: 'doc.error',
    documentId,
    updateId: firstSend.updateId,
    code: 'save_failed',
    error: 'failed to save document update',
  })
  assert.equal(session.hasPendingUpdates(), true)
  assert.match(syncStates.at(-1)?.message ?? '', /failed to save/)

  // Reconnect replays the exact same updateId + bytes until durably acked.
  transport.disconnect()
  transport.dropUpdates = false
  transport.hello()
  transport.snapshot()
  const updateFrames = transport.sent.filter((f) => f.type === 'doc.update')
  assert.equal(updateFrames.length, 2)
  assert.equal(updateFrames[1].updateId, firstSend.updateId)
  assert.equal(updateFrames[1].updateB64, firstSend.updateB64)
  assert.equal(session.hasPendingUpdates(), true)

  transport.ack(firstSend.updateId)
  assert.equal(session.hasPendingUpdates(), false)
  assert.equal(syncStates.at(-1), null)
  assert.equal(transport.server.getText('content').toString(), 'draft')
})

test('@mention notifications fire only after doc.ack, only from the author, and never if deleted before ack', async (t) => {
  const authorTransport = new DurableTransport()
  const readerTransport = new DurableTransport()

  // Seed an existing mention before either client opens the doc.
  insertMention(authorTransport.server, 'existing-agent')
  Y.applyUpdate(readerTransport.server, Y.encodeStateAsUpdate(authorTransport.server))

  const author = createDocumentSession(options, authorTransport)
  const reader = createDocumentSession({
    documentId,
    user: { id: 'reader', name: 'Reader', color: '#654321' },
  }, readerTransport)
  t.after(() => {
    author.destroy()
    reader.destroy()
    authorTransport.server.destroy()
    readerTransport.server.destroy()
  })

  await Promise.resolve()
  authorTransport.snapshot()
  readerTransport.snapshot()
  await Promise.all([author.synced, reader.synced])

  // Neither session notifies for mentions already present in the initial snapshot.
  assert.equal(authorTransport.sent.filter((f) => f.type === 'doc.mention.notify').length, 0)
  assert.equal(readerTransport.sent.filter((f) => f.type === 'doc.mention.notify').length, 0)

  // Author inserts @agent-live. No notification before doc.ack!
  insertMention(author.doc, 'agent-live')
  const firstUpdate = authorTransport.sent.find((f) => f.type === 'doc.update')
  assert.ok(firstUpdate?.updateId)
  assert.equal(authorTransport.sent.filter((f) => f.type === 'doc.mention.notify').length, 0)

  // Reader receives the remote update containing @agent-live — passive reader must NOT notify.
  readerTransport.emit({
    type: 'doc.update',
    documentId,
    originId: 'author-origin',
    updateB64: firstUpdate.updateB64!,
  })
  assert.equal(readerTransport.sent.filter((f) => f.type === 'doc.mention.notify').length, 0)

  // Once author's update is durably acknowledged, author emits exactly one mention notification.
  authorTransport.ack(firstUpdate.updateId)
  const authorMentions = authorTransport.sent.filter((f) => f.type === 'doc.mention.notify')
  assert.equal(authorMentions.length, 1)
  assert.deepEqual(authorMentions[0].mentionedIds, ['agent-live'])

  // Author inserts @agent-retracted, then deletes it before doc.ack arrives.
  const retracted = insertMention(author.doc, 'agent-retracted')
  const secondUpdate = authorTransport.sent.filter((f) => f.type === 'doc.update').at(-1)
  assert.ok(secondUpdate?.updateId)
  const fragment = author.doc.getXmlFragment('default')
  // Remove the paragraph containing the retracted mention before ack.
  for (let i = fragment.length - 1; i >= 0; i--) {
    const child = fragment.get(i)
    if (child instanceof Y.XmlElement && child.toArray().includes(retracted)) {
      fragment.delete(i, 1)
    }
  }
  authorTransport.ack(secondUpdate.updateId)
  assert.equal(authorTransport.sent.filter((f) => f.type === 'doc.mention.notify').length, 1)
})

test('transient save_failed retries on an open socket without disconnect and drains queued edits once acked', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const transport = new DurableTransport()
  const syncStates: Array<Error | null> = []
  const session = createDocumentSession({
    ...options,
    onSyncState: (error) => syncStates.push(error),
  }, transport)
  t.after(() => { session.destroy(); transport.server.destroy() })

  await Promise.resolve()
  transport.snapshot()
  await session.synced

  // First edit fails transiently on the server while the socket stays open.
  transport.dropUpdates = true
  session.doc.getText('content').insert(0, 'A')
  const firstFrame = transport.sent.find((f) => f.type === 'doc.update')
  assert.ok(firstFrame?.updateId)

  transport.emit({
    type: 'doc.error',
    documentId,
    updateId: firstFrame.updateId,
    code: 'save_failed',
    error: 'failed to save document update',
  })
  assert.equal(session.hasPendingUpdates(), true)
  assert.match(syncStates.at(-1)?.message ?? '', /failed to save/)

  // User continues typing while the first frame is awaiting retry.
  session.doc.getText('content').insert(1, 'B')
  assert.equal(transport.sent.filter((f) => f.type === 'doc.update').length, 1)

  // DB recovers; advancing the timer retries the exact same updateId without reconnecting.
  transport.dropUpdates = false
  t.mock.timers.tick(5_000)
  const afterRetry = transport.sent.filter((f) => f.type === 'doc.update')
  assert.equal(afterRetry.length, 2)
  assert.equal(afterRetry[1].updateId, firstFrame.updateId)
  assert.equal(afterRetry[1].updateB64, firstFrame.updateB64)

  // Acking frame 1 flushes frame 2 ('B'); acking frame 2 marks everything saved.
  transport.ack(firstFrame.updateId)
  const afterFlush = transport.sent.filter((f) => f.type === 'doc.update')
  assert.equal(afterFlush.length, 3)
  assert.ok(afterFlush[2].updateId && afterFlush[2].updateId !== firstFrame.updateId)
  assert.equal(session.hasPendingUpdates(), true)

  transport.ack(afterFlush[2].updateId)
  assert.equal(session.hasPendingUpdates(), false)
  assert.equal(syncStates.at(-1), null)
  assert.equal(transport.server.getText('content').toString(), 'AB')
})
