/**
 * Browser-side Y.Doc session for a single collaborative document.
 *
 * One YDocSession per opened document. It owns a Y.Doc + Awareness
 * instance and bridges them to the existing WsClient: outbound updates
 * carry an idempotency `updateId` and stay pending until the server
 * confirms PostgreSQL persistence with `doc.ack` (falling back to
 * send-confirmed semantics only when talking to an older server whose
 * `doc.sync` omits `durableAckSupported: true`).
 *
 * New `@mention` notifications are authored exclusively by the session
 * that inserted them and are emitted only after the frame containing
 * the mention is durably acknowledged.
 */
import * as Y from 'yjs'
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate, removeAwarenessStates } from 'y-protocols/awareness'
import type { WsEvent } from '@/api/client'
import {
  applyServerSyncAndDiffPending,
  applyServerSyncAndGetLocalReplay,
  replayFitsDocFrame,
} from './yjsSync'

function bytesToB64(bytes: Uint8Array): string {
  let binary = ''
  const chunk = 0x8000
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
  }
  return btoa(binary)
}

function b64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64)
  const out = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i)
  return out
}

const SEND_RETRY_MS = 500
const ACK_RETRY_MS = 5_000
const TERMINAL_DOC_ERROR_CODES = new Set([
  'access_denied',
  'update_id_conflict',
  'invalid_update',
  'invalid_update_id',
])

export interface YDocSession {
  doc: Y.Doc
  awareness: Awareness
  /** Resolves after the server has sent its initial state and any local
   *  edits queued up to that point have been durably acknowledged. */
  synced: Promise<void>
  /** True while local edits have not yet been durably acknowledged. */
  hasPendingUpdates: () => boolean
  /** Tear down listeners + flush an awareness-clear so other clients
   *  drop the local cursor immediately. */
  destroy: () => void
}

export interface OpenDocumentOptions {
  documentId: string
  /** Free-form identity stamped on awareness so peers can render
   *  "<name> is editing". Typically the user's display name. */
  user: { id: string; name: string; color: string }
  /** Called with an Error when sync or persistence fails, and with null
   *  once all pending local edits are confirmed saved. */
  onSyncState?: (error: Error | null) => void
  /** Called whenever whether local edits are awaiting durable confirmation changes. */
  onPendingChange?: (pending: boolean) => void
  /** Called if a post-ack `@mention` notification frame could not be sent. */
  onMentionError?: () => void
}

export interface DocumentTransport {
  send(payload: unknown): boolean
  isOpen(): boolean
  connect(): Promise<void>
  on(listener: (event: WsEvent) => void): () => void
}

interface InFlightUpdate {
  type: 'doc.update'
  documentId: string
  updateId: string
  updateB64: string
}

export function createDocumentSession(opts: OpenDocumentOptions, ws: DocumentTransport): YDocSession {
  const { documentId, user } = opts
  const doc = new Y.Doc()
  // The default ProseMirror fragment TipTap binds to, plus the legacy plain
  // Y.Text key used in unit tests.
  const content = doc.getXmlFragment('default')
  doc.getText('content')

  const awareness = new Awareness(doc)
  awareness.setLocalState({ user: { id: user.id, name: user.name, color: user.color } })

  let resolveSynced: () => void = () => { /* assigned below */ }
  const synced = new Promise<void>((r) => { resolveSynced = r })

  const seenMentions = new Set<string>()
  const pendingMentions = new Map<string, Y.XmlElement>()
  let sentMentions: Array<[string, Y.XmlElement]> = []

  let destroyed = false
  let blocked = false
  let receivedSnapshot = false
  let durableAck = false
  let dirty = false
  let pendingUpdate: Uint8Array | null = null
  let inFlight: InFlightUpdate | null = null
  let retryTimer: ReturnType<typeof setTimeout> | undefined

  const warnOnUnload = (event: BeforeUnloadEvent) => {
    event.preventDefault()
    event.returnValue = ''
  }

  const setDirty = (value: boolean) => {
    if (dirty === value) return
    dirty = value
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      if (value) window.addEventListener('beforeunload', warnOnUnload)
      else window.removeEventListener('beforeunload', warnOnUnload)
    }
    opts.onPendingChange?.(value)
  }

  const cancelRetry = () => {
    if (retryTimer !== undefined) {
      clearTimeout(retryTimer)
      retryTimer = undefined
    }
  }

  const scheduleRetry = (delayMs: number) => {
    if (destroyed || blocked || retryTimer !== undefined) return
    retryTimer = setTimeout(() => {
      retryTimer = undefined
      if (destroyed || blocked || !ws.isOpen()) return // hello resumes after reconnect.
      if (receivedSnapshot) flushPending()
      else subscribe()
    }, delayMs)
  }

  const markSaved = () => {
    setDirty(false)
    opts.onSyncState?.(null)
    resolveSynced()
  }

  const flushConfirmedMentions = () => {
    const mentionedIds: string[] = []
    for (const [id, node] of sentMentions) {
      if (pendingMentions.get(id) !== node) continue // replaced by a later edit
      pendingMentions.delete(id)
      if (node.getAttribute('id') !== id) continue // deleted before commit
      seenMentions.add(id)
      mentionedIds.push(id)
    }
    sentMentions = []
    if (mentionedIds.length > 0 && !ws.send({ type: 'doc.mention.notify', documentId, mentionedIds })) {
      opts.onMentionError?.()
    }
  }

  const flushPending = () => {
    if (destroyed || blocked || !receivedSnapshot) return
    const retrying = inFlight !== null
    if (!inFlight && pendingUpdate) {
      const updateId = crypto.randomUUID()
      if (!replayFitsDocFrame(pendingUpdate, documentId, updateId)) {
        opts.onSyncState?.(new Error('document replay exceeds the sync frame limit'))
        return
      }
      inFlight = {
        type: 'doc.update',
        documentId,
        updateId,
        updateB64: bytesToB64(pendingUpdate),
      }
      pendingUpdate = null
      sentMentions = [...pendingMentions]
    }
    if (!inFlight) return

    // Once accepted by the socket in durable-ack mode, keep the exact frame
    // (updateId + updateB64) until `doc.ack` confirms PostgreSQL COMMIT so
    // retries across reconnects hit `document_update_receipts` idempotently.
    if (!ws.send(inFlight)) {
      if (!retrying) {
        const unsent = b64ToBytes(inFlight.updateB64)
        inFlight = null
        sentMentions = []
        pendingUpdate = pendingUpdate ? Y.mergeUpdates([unsent, pendingUpdate]) : unsent
      }
      scheduleRetry(SEND_RETRY_MS)
      return
    }

    if (durableAck) {
      scheduleRetry(ACK_RETRY_MS)
      return
    }

    // Legacy server fallback (no `durableAckSupported` on `doc.sync`).
    inFlight = null
    flushConfirmedMentions()
    if (pendingUpdate) flushPending()
    else markSaved()
  }

  // Outbound: capture local edits and XML mention insertions. Origin `remote`
  // means the update came from the server — never echo it or notify mentions.
  const handleUpdate = (
    update: Uint8Array,
    origin: unknown,
    _doc: Y.Doc,
    transaction: Y.Transaction,
  ) => {
    if ([...transaction.changed.keys()].some((target) => target instanceof Y.XmlFragment)) {
      for (const node of content.querySelectorAll('mention')) {
        if (!(node instanceof Y.XmlElement)) continue
        const id = node.getAttribute('id')
        if (typeof id !== 'string' || !id) continue
        if (seenMentions.has(id) || pendingMentions.get(id)?.getAttribute('id') === id) continue
        if (origin === 'remote' || origin instanceof Y.UndoManager) seenMentions.add(id)
        else pendingMentions.set(id, node)
      }
    }
    if (origin === 'remote' || blocked) return
    pendingUpdate = pendingUpdate ? Y.mergeUpdates([pendingUpdate, update]) : update
    setDirty(true)
    if (!receivedSnapshot) return
    if (!inFlight) flushPending()
  }
  doc.on('update', handleUpdate)

  const handleAwarenessChange = (
    changes: { added: number[]; updated: number[]; removed: number[] },
    origin: unknown,
  ) => {
    if (origin === 'remote' || blocked) return
    const clients = [...changes.added, ...changes.updated, ...changes.removed]
    if (!clients.length) return
    const update = encodeAwarenessUpdate(awareness, clients)
    ws.send({
      type: 'doc.awareness',
      documentId,
      updateB64: bytesToB64(update),
    })
  }
  awareness.on('update', handleAwarenessChange)

  const subscribe = () => {
    if (destroyed || blocked) return
    if (ws.isOpen()) {
      if (!ws.send({ type: 'doc.subscribe', documentId, replaySupported: true })) {
        scheduleRetry(SEND_RETRY_MS)
      }
    }
  }

  const onWsEvent = (e: WsEvent) => {
    if (destroyed || blocked) return
    if (e.type === 'hello') {
      cancelRetry()
      receivedSnapshot = false
      // Reconnected — re-subscribe and re-broadcast our awareness so
      // peers refresh our cursor on the new socket.
      subscribe()
      const clientId = doc.clientID
      const update = encodeAwarenessUpdate(awareness, [clientId])
      ws.send({
        type: 'doc.awareness',
        documentId,
        updateB64: bytesToB64(update),
      })
      return
    }
    if (e.type === 'doc.error' && e.documentId === documentId) {
      if (e.updateId !== undefined && e.updateId !== inFlight?.updateId) return
      cancelRetry()
      const terminal = e.code !== undefined && TERMINAL_DOC_ERROR_CODES.has(e.code)
      if (terminal) {
        receivedSnapshot = false
        blocked = true
      } else if (e.updateId !== undefined) {
        // The server keeps the socket open and subscribed for transient save
        // errors on modern clients. Surface the error immediately and retry
        // the exact same updateId automatically without waiting for reconnect.
        scheduleRetry(ACK_RETRY_MS)
      } else {
        receivedSnapshot = false
      }
      opts.onSyncState?.(new Error(e.error))
      return
    }
    if (e.type === 'doc.sync' && e.documentId === documentId) {
      cancelRetry()
      durableAck = e.durableAckSupported === true
      const serverState = b64ToBytes(e.stateB64)
      if (durableAck) {
        pendingUpdate = applyServerSyncAndDiffPending(doc, serverState, pendingUpdate)
        receivedSnapshot = true
        if (inFlight || pendingUpdate) flushPending()
        else markSaved()
      } else {
        const replay = applyServerSyncAndGetLocalReplay(doc, serverState)
        receivedSnapshot = true
        pendingUpdate = replay
        flushPending()
      }
      return
    }
    if (
      e.type === 'doc.ack'
      && e.documentId === documentId
      && receivedSnapshot
      && e.durable === true
      && inFlight
      && inFlight.updateId === e.updateId
    ) {
      cancelRetry()
      inFlight = null
      flushConfirmedMentions()
      if (pendingUpdate) flushPending()
      else markSaved()
      return
    }
    if (e.type === 'doc.update' && e.documentId === documentId) {
      Y.applyUpdate(doc, b64ToBytes(e.updateB64), 'remote')
      return
    }
    if (e.type === 'doc.awareness' && e.documentId === documentId) {
      applyAwarenessUpdate(awareness, b64ToBytes(e.updateB64), 'remote')
      return
    }
  }

  const off = ws.on(onWsEvent)
  // Kick off the connection if it isn't already open, then send subscribe.
  void ws.connect().then(() => subscribe())

  return {
    doc,
    awareness,
    synced,
    hasPendingUpdates: () => dirty,
    destroy() {
      if (destroyed) return
      destroyed = true
      cancelRetry()
      setDirty(false)
      off()
      doc.off('update', handleUpdate)
      awareness.off('update', handleAwarenessChange)
      // Clear local awareness so peers see us leave.
      removeAwarenessStates(awareness, [doc.clientID], 'local')
      if (ws.isOpen()) {
        ws.send({ type: 'doc.unsubscribe', documentId })
      }
      awareness.destroy()
      doc.destroy()
    },
  }
}

/** Awareness peer state as broadcast by openDocument. */
export interface AwarenessPeer {
  clientId: number
  user: { id: string; name: string; color: string }
}

export function readPeers(awareness: Awareness, selfClientId: number): AwarenessPeer[] {
  const peers: AwarenessPeer[] = []
  awareness.getStates().forEach((state, clientId) => {
    if (clientId === selfClientId) return
    const u = (state as { user?: { id: string; name: string; color: string } }).user
    if (!u) return
    peers.push({ clientId, user: u })
  })
  return peers
}
