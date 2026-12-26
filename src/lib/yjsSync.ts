import * as Y from 'yjs'

/** The server's WebSocket maxPayload. Replay checks the serialized envelope,
 * including base64/JSON framing, instead of guessing a raw Yjs byte budget. */
export const DOC_WS_MAX_PAYLOAD_BYTES = 4 * 1024 * 1024

export function replayFitsDocFrame(update: Uint8Array, documentId: string, updateId?: string): boolean {
  const base64Bytes = Math.ceil(update.byteLength / 3) * 4
  const envelope: Record<string, unknown> = {
    type: 'doc.update',
    documentId,
    updateB64: '',
  }
  if (updateId !== undefined) envelope.updateId = updateId
  const envelopeBytes = new TextEncoder().encode(JSON.stringify(envelope)).byteLength
  return envelopeBytes + base64Bytes <= DOC_WS_MAX_PAYLOAD_BYTES
}

/** Apply a server snapshot and return local state that the snapshot did not
 * contain. Used for legacy servers that do not support durable update IDs.
 * Yjs may encode a no-op as a non-empty update; callers must inspect
 * byteLength rather than assume an empty state is zero bytes. */
export function applyServerSyncAndGetLocalReplay(doc: Y.Doc, serverState: Uint8Array): Uint8Array {
  const localUpdate = Y.encodeStateAsUpdate(doc)
  const serverVector = Y.encodeStateVectorFromUpdate(serverState)
  const replay = Y.diffUpdate(localUpdate, serverVector)
  Y.applyUpdate(doc, serverState, 'remote')
  return replay
}

/** Apply a server snapshot and shrink only queued unsent local edits against
 * the snapshot's state vector. Diffing the entire local Y.Doc would echo
 * remote deletes (state vectors omit delete sets) and send empty no-op frames
 * for read-only viewers. */
export function applyServerSyncAndDiffPending(
  doc: Y.Doc,
  serverState: Uint8Array,
  queued: Uint8Array | null,
): Uint8Array | null {
  Y.applyUpdate(doc, serverState, 'remote')
  if (!queued) return null
  return Y.diffUpdate(queued, Y.encodeStateVectorFromUpdate(serverState))
}
