/**
 * In-process Y.Doc room manager.
 *
 * One Y.Doc per opened document is held in memory while at least one
 * local subscriber (a WS client) is attached. When the last subscriber
 * detaches we keep the room around for a short grace window so a refresh
 * or quick re-open doesn't pay the cold-load cost.
 *
 * Commit-before-broadcast invariant: edits are NEVER applied to an open
 * room or fanned out to peers until their PostgreSQL transaction commits
 * (`document_updates` + `document_update_receipts` + transactional outbox
 * `CH_DOC_UPDATE`). After COMMIT, the committing instance applies the
 * update locally for immediate fan-out, and every instance also receives
 * it via Redis (Yjs deduplicates already-applied updates as a no-op).
 * Opening or reading a document never writes to `document_updates`.
 */
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import * as Y from 'yjs'
import type { PoolClient } from 'pg'
import { pool } from '../db/pool.js'
import { compactDocument, readDocumentState } from './persistence.js'
import { enqueueBroadcast, withOutboxTransaction } from '../realtime-outbox.js'
import {
  redis, sub, publish,
  CH_DOC_UPDATE, CH_DOC_AWARENESS,
  type DocUpdateEvent, type DocAwarenessEvent,
} from '../redis.js'
import { env } from '../env.js'
import { normalizeStorageKey, storageKeyFromPublicUrl } from '../storage.js'
import {
  markdownToYXml,
  parseMarkdownImageBlock,
  proseMirrorNodeToYXml,
  type ProseMirrorJsonNode,
} from './markdown.js'

/** A subscriber attached to a room. Updates emitted by the local Y.Doc
 *  are pushed to every subscriber except the one whose `originId`
 *  matches — that's the originator's own echo. */
export interface DocSubscriber {
  originId: string
  /** Called for every committed Yjs update applied to the room. */
  onUpdate: (update: Uint8Array, originId: string) => void
  /** Called for every awareness update (cursors etc.) — never persisted. */
  onAwareness: (update: Uint8Array, originId: string) => void
}

export type DocumentUpdateErrorCode =
  | 'invalid_update_id'
  | 'invalid_update'
  | 'update_id_conflict'
  | 'not_found'

export class DocumentUpdateError extends Error {
  readonly code: DocumentUpdateErrorCode

  constructor(code: DocumentUpdateErrorCode, message: string) {
    super(message)
    this.name = 'DocumentUpdateError'
    this.code = code
  }
}

export interface PersistUpdateOptions {
  companyId?: string
  originId?: string
  updateId?: string
}

export interface PersistUpdateResult {
  inserted: boolean
  event: DocUpdateEvent | null
}

interface Room {
  documentId: string
  companyId: string
  doc: Y.Doc
  subs: Set<DocSubscriber>
  /** Updates since last snapshot — drives the compaction threshold. */
  updatesSinceSnapshot: number
  compacting: boolean
  /** Set during cold-load to coalesce concurrent waiters. */
  loaded: Promise<void>
}

const COMPACT_AFTER_UPDATES = 200
const ROOM_GRACE_MS = 60_000
const CLIENT_UPDATE_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/

const rooms = new Map<string, Room>()
/** Pending eviction timers, keyed by documentId — cleared when a fresh
 *  subscriber re-attaches inside the grace window. */
const evictions = new Map<string, NodeJS.Timeout>()
const reloadingRooms = new WeakSet<Room>()

/** Stable per-process id used as fallback origin when none is provided. */
const INSTANCE_ORIGIN = `instance:${env.INSTANCE_ID}`

export function validateClientUpdateId(updateId: unknown): string | undefined {
  if (updateId === undefined) return undefined
  if (typeof updateId !== 'string' || !CLIENT_UPDATE_ID_RE.test(updateId)) {
    throw new DocumentUpdateError('invalid_update_id', 'invalid document update ID')
  }
  return updateId
}

export function validateYjsUpdate(bytes: Uint8Array): void {
  if (bytes.byteLength === 0) {
    throw new DocumentUpdateError('invalid_update', 'empty document update payload')
  }
  const probe = new Y.Doc()
  try {
    Y.applyUpdate(probe, bytes)
  } catch {
    throw new DocumentUpdateError('invalid_update', 'invalid document update payload')
  } finally {
    probe.destroy()
  }
}

/** Persist one update and enqueue its transactional `CH_DOC_UPDATE` outbox
 *  event inside the caller's PostgreSQL transaction. When `updateId` is set,
 *  `document_update_receipts` deduplicates retries across reconnects and
 *  compactions, and rejects conflicting payload reuse under the same ID. */
export async function persistUpdateWith(
  client: PoolClient,
  documentId: string,
  authorId: string,
  bytes: Uint8Array,
  options: PersistUpdateOptions = {},
): Promise<PersistUpdateResult> {
  const updateId = validateClientUpdateId(options.updateId)
  if (updateId) {
    const checksum = createHash('sha256').update(bytes).digest('hex')
    const accepted = await client.query(
      `INSERT INTO document_update_receipts
         (document_id, author_id, client_update_id, update_sha256)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (document_id, author_id, client_update_id) DO NOTHING`,
      [documentId, authorId, updateId, checksum],
    )
    if (!accepted.rowCount) {
      const { rows } = await client.query<{ update_sha256: string }>(
        `SELECT update_sha256
           FROM document_update_receipts
          WHERE document_id = $1 AND author_id = $2 AND client_update_id = $3`,
        [documentId, authorId, updateId],
      )
      if (rows[0]?.update_sha256 !== checksum) {
        throw new DocumentUpdateError(
          'update_id_conflict',
          'document update ID reused with different bytes',
        )
      }
      return { inserted: false, event: null }
    }
  }

  let companyId = options.companyId
  if (!companyId) {
    const { rows } = await client.query<{ company_id: string }>(
      `SELECT company_id FROM documents WHERE id = $1`,
      [documentId],
    )
    if (!rows[0]) {
      throw new DocumentUpdateError('not_found', 'document is no longer available')
    }
    companyId = rows[0].company_id
  }

  await client.query(
    `INSERT INTO document_updates (document_id, author_id, update_bytes, client_update_id)
     VALUES ($1, $2, $3, $4)`,
    [documentId, authorId, Buffer.from(bytes), updateId ?? null],
  )

  const event: DocUpdateEvent = {
    type: 'doc.update',
    companyId,
    documentId,
    updateB64: Buffer.from(bytes).toString('base64'),
    originId: options.originId ?? `agent:${authorId}`,
    authorId,
  }
  await enqueueBroadcast(client, CH_DOC_UPDATE, event)
  return { inserted: true, event }
}

async function maybeCompact(room: Room): Promise<void> {
  if (room.compacting || room.updatesSinceSnapshot < COMPACT_AFTER_UPDATES) return
  room.compacting = true
  const updatesAtStart = room.updatesSinceSnapshot
  try {
    if (await compactDocument(pool, room.documentId)) {
      // Keep edits persisted while compaction was running in the next count.
      room.updatesSinceSnapshot -= updatesAtStart
    }
  } finally {
    room.compacting = false
  }
}

async function hydrateDoc(documentId: string, doc: Y.Doc, dbClient?: PoolClient): Promise<void> {
  const rows = await readDocumentState(dbClient ?? pool, documentId)
  if (doc.isDestroyed || rows.length === 0) return
  doc.transact(() => {
    for (const row of rows) Y.applyUpdate(doc, new Uint8Array(row.bytes))
  }, 'hydrate')
}

function roomKey(documentId: string): string {
  return documentId
}

function openRoom(documentId: string, companyId: string): Room {
  // Clear any pending eviction — we're reusing the warm room.
  const pending = evictions.get(documentId)
  if (pending) { clearTimeout(pending); evictions.delete(documentId) }

  const key = roomKey(documentId)
  const existing = rooms.get(key)
  if (existing) {
    if (existing.companyId !== companyId) {
      throw new Error('document workspace mismatch for open room')
    }
    return existing
  }

  const doc = new Y.Doc()
  const room: Room = {
    documentId,
    companyId,
    doc,
    subs: new Set(),
    updatesSinceSnapshot: 0,
    compacting: false,
    loaded: Promise.resolve(),
  }
  rooms.set(key, room)

  // Attached before hydration finishes:
  // - Committed updates arriving while `hydrateDoc` is in flight merge into
  //   `room.doc` instead of being dropped; waiting subscribers receive the
  //   merged state in `initialState`.
  // - Post-reconnect reloads emit only the delta of missed committed rows to
  //   already-attached subscribers without incrementing the compaction count.
  // - Persistence never runs here: every update reaching `room.doc` is already
  //   committed to PostgreSQL.
  doc.on('update', (update: Uint8Array, origin: unknown) => {
    const originId = typeof origin === 'string' ? origin : INSTANCE_ORIGIN
    if (originId !== 'hydrate') {
      room.updatesSinceSnapshot += 1
      void maybeCompact(room).catch((e) => console.warn('[docs] compact failed', e))
    }
    for (const s of room.subs) {
      if (s.originId === originId) continue
      try { s.onUpdate(update, originId) } catch (e) { console.warn('[docs] sub error', e) }
    }
  })

  room.loaded = hydrateDoc(documentId, doc).catch((error) => {
    // Never cache a rejected hydration promise. A transient DB timeout or a
    // corrupt row must fail the current waiters, but a later request should be
    // able to build a fresh room after the underlying problem is corrected.
    const timer = evictions.get(documentId)
    if (timer) { clearTimeout(timer); evictions.delete(documentId) }
    if (rooms.get(key) === room) rooms.delete(key)
    room.subs.clear()
    if (!room.doc.isDestroyed) room.doc.destroy()
    throw error
  })

  return room
}

/** Apply an already-committed `doc.update` event to the in-memory room (if open).
 *  Safe to call while a room is still loading or multiple times for the same
 *  update: Yjs CRDTs merge out-of-order updates and ignore duplicates. */
export function applyCommittedUpdate(event: DocUpdateEvent): void {
  const room = rooms.get(roomKey(event.documentId))
  if (!room || room.doc.isDestroyed) return
  if (event.companyId && room.companyId !== event.companyId) return
  const bytes = Buffer.from(event.updateB64, 'base64')
  const update = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  Y.applyUpdate(room.doc, update, event.originId)
}

/** Subscribe to live updates for a doc; returns the current encoded
 *  state so the caller can sync immediately. Strictly read-only. */
export async function subscribe(
  documentId: string,
  companyId: string,
  sub: DocSubscriber,
): Promise<{ initialState: Uint8Array }> {
  const room = openRoom(documentId, companyId)
  await room.loaded
  room.subs.add(sub)
  return { initialState: Y.encodeStateAsUpdate(room.doc) }
}

export function unsubscribe(documentId: string, sub: DocSubscriber): void {
  const room = rooms.get(roomKey(documentId))
  if (!room) return
  room.subs.delete(sub)
  if (room.subs.size === 0) {
    // Schedule an eviction so flapping reconnects don't churn cold loads.
    const t = setTimeout(() => {
      const current = rooms.get(roomKey(documentId))
      if (current === room && current.subs.size === 0) {
        rooms.delete(roomKey(documentId))
        evictions.delete(documentId)
        if (!current.doc.isDestroyed) current.doc.destroy()
      }
    }, ROOM_GRACE_MS)
    t.unref()
    evictions.set(documentId, t)
  }
}

/** Persist a client-originated Yjs update. When `dbClient` is provided, writes
 *  stay strictly inside the caller's transaction and the caller MUST invoke
 *  `applyCommittedUpdate(result.event)` only after `COMMIT` succeeds. When
 *  `dbClient` is omitted, this helper commits its own transaction before
 *  applying the update to the live room. */
export async function applyLocalUpdate(
  documentId: string,
  companyId: string,
  originId: string,
  authorId: string,
  update: Uint8Array,
  dbClient?: PoolClient,
  options?: { updateId?: string },
): Promise<PersistUpdateResult> {
  const updateId = validateClientUpdateId(options?.updateId)
  validateYjsUpdate(update)

  if (dbClient) {
    return persistUpdateWith(dbClient, documentId, authorId, update, {
      companyId,
      originId,
      updateId,
    })
  }

  const result = await withOutboxTransaction((client) =>
    persistUpdateWith(client, documentId, authorId, update, {
      companyId,
      originId,
      updateId,
    }))
  if (result.event) applyCommittedUpdate(result.event)
  return result
}

/** Awareness is ephemeral — no DB, just fan-out. */
export async function broadcastAwareness(
  documentId: string,
  companyId: string,
  originId: string,
  update: Uint8Array,
): Promise<void> {
  const room = rooms.get(roomKey(documentId))
  if (room) {
    for (const s of room.subs) {
      if (s.originId === originId) continue
      try { s.onAwareness(update, originId) } catch { /* ignore */ }
    }
  }
  await publish(CH_DOC_AWARENESS, {
    type: 'doc.awareness',
    companyId,
    documentId,
    updateB64: Buffer.from(update).toString('base64'),
    originId,
  }).catch(() => { /* swallow */ })
}

/* ============== ProseMirror-aware helpers ==============
 *
 * The editor binds TipTap's Collaboration extension to the default Yjs
 * XmlFragment (key = 'default'). Agent reads + edits go through the
 * same fragment so what the human sees IS what the agent sees — no
 * out-of-band "second body" to keep in sync. */
const PM_FRAGMENT_KEY = 'default'

function pmFragment(doc: Y.Doc): Y.XmlFragment {
  return doc.getXmlFragment(PM_FRAGMENT_KEY)
}

function imageElementFromNode(node: ProseMirrorJsonNode): Y.XmlElement | null {
  const yNode = proseMirrorNodeToYXml(node)
  return yNode instanceof Y.XmlElement ? yNode : null
}

function hrefFromDeltaAttributes(attrs: unknown): string | null {
  if (!attrs || typeof attrs !== 'object') return null
  const link = (attrs as { link?: unknown }).link
  if (!link || typeof link !== 'object') return null
  const href = (link as { href?: unknown }).href
  return typeof href === 'string' && href ? href : null
}

function paragraphTextSegments(el: Y.XmlElement): Array<{ text: string; href: string | null }> | null {
  const segments: Array<{ text: string; href: string | null }> = []
  for (let i = 0; i < el.length; i++) {
    const child = el.get(i) as Y.AbstractType<unknown>
    if (!(child instanceof Y.XmlText)) return null
    const delta = child.toDelta() as Array<{ insert?: unknown; attributes?: unknown }>
    for (const op of delta) {
      if (typeof op.insert !== 'string') return null
      segments.push({ text: op.insert, href: hrefFromDeltaAttributes(op.attributes) })
    }
  }
  return segments
}

function linkedImageParagraphNode(el: Y.XmlElement): ProseMirrorJsonNode | null {
  const segments = paragraphTextSegments(el)
  if (!segments || segments.length === 0) return null

  const chars: Array<{ ch: string; href: string | null }> = []
  for (const segment of segments) {
    for (const ch of segment.text) chars.push({ ch, href: segment.href })
  }

  let start = 0
  let end = chars.length - 1
  while (start <= end && !chars[start].ch.trim()) start++
  while (end >= start && !chars[end].ch.trim()) end--
  if (start > end || chars[start].ch !== '!' || chars[start].href) return null

  const firstLinked = chars[start + 1]
  if (!firstLinked?.href) return null
  const href = firstLinked.href
  let alt = ''
  for (let i = start + 1; i <= end; i++) {
    if (chars[i].href !== href) return null
    alt += chars[i].ch
  }
  if (!alt.trim()) return null
  return { type: 'image', attrs: { src: href, alt: alt.trim(), title: null } }
}

function paragraphImageNode(el: Y.XmlElement): ProseMirrorJsonNode | null {
  return parseMarkdownImageBlock(inlineText(el).trim()) ?? linkedImageParagraphNode(el)
}

function normalizeMarkdownImageParagraphChildren(parent: Y.XmlFragment | Y.XmlElement): number {
  let changed = 0
  for (let i = parent.length - 1; i >= 0; i--) {
    const child = parent.get(i) as Y.AbstractType<unknown>
    if (!(child instanceof Y.XmlElement)) continue

    const replacement = child.nodeName === 'paragraph' ? paragraphImageNode(child) : null
    if (replacement) {
      const yImage = imageElementFromNode(replacement)
      if (yImage) {
        parent.delete(i, 1)
        parent.insert(i, [yImage])
        changed++
      }
      continue
    }

    changed += normalizeMarkdownImageParagraphChildren(child)
  }
  return changed
}

function imageStorageKey(el: Y.XmlElement): string | null {
  return normalizeStorageKey(xmlAttrString(el, 'storageKey')) ??
    storageKeyFromPublicUrl(xmlAttrString(el, 'src'))
}

/** Walk a ProseMirror Y.XmlFragment depth-first, yielding every Y.XmlText
 *  leaf. Used for plain-text extraction and find-and-replace edits. */
function* iterXmlText(parent: Y.XmlFragment | Y.XmlElement): Generator<Y.XmlText> {
  const len = parent.length
  for (let i = 0; i < len; i++) {
    const child = parent.get(i) as Y.AbstractType<unknown>
    if (child instanceof Y.XmlText) {
      yield child
    } else if (child instanceof Y.XmlElement) {
      yield* iterXmlText(child)
    }
  }
}

/** Render the doc's ProseMirror content as plain text. Block elements
 *  (paragraph, heading, listItem…) are separated by a single newline so
 *  the result reads naturally without HTML markup. */
function inlineText(parent: Y.XmlFragment | Y.XmlElement): string {
  const buf: string[] = []
  for (const t of iterXmlText(parent)) buf.push(t.toString())
  return buf.join('')
}

function xmlAttrNumber(el: Y.XmlElement, key: string, fallback: number): number {
  const value = el.getAttribute(key)
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) ? n : fallback
}

function xmlAttrString(el: Y.XmlElement, key: string): string {
  const value = el.getAttribute(key)
  return typeof value === 'string' ? value : ''
}

/** Pure in-memory extraction of all storage keys referenced in a document.
 *  Checks native image nodes, markdown image paragraphs, link marks, and
 *  embedded attachment references without triggering any URL refresh or DB write. */
export function extractStorageKeysFromDoc(doc: Y.Doc): string[] {
  const keys = new Set<string>()
  const fragment = pmFragment(doc)

  function inspectString(val: string) {
    if (!val) return
    const direct = normalizeStorageKey(val) ?? storageKeyFromPublicUrl(val)
    if (direct) {
      keys.add(direct)
      return
    }
    const matches = val.matchAll(/(?:attachments|email-attachments|avatars)\/[A-Za-z0-9_.-]+/g)
    for (const m of matches) {
      const k = normalizeStorageKey(m[0])
      if (k) keys.add(k)
    }
  }

  function walk(parent: Y.XmlFragment | Y.XmlElement) {
    for (let i = 0; i < parent.length; i++) {
      const child = parent.get(i) as Y.AbstractType<unknown>
      if (child instanceof Y.XmlElement) {
        if (child.nodeName === 'image') {
          const key = imageStorageKey(child)
          if (key) {
            keys.add(key)
          } else {
            inspectString(xmlAttrString(child, 'src'))
          }
        } else if (child.nodeName === 'paragraph') {
          const replacement = paragraphImageNode(child)
          if (replacement && 'attrs' in replacement && replacement.attrs?.src) {
            inspectString(String(replacement.attrs.src))
          }
        }
        walk(child)
      } else if (child instanceof Y.XmlText) {
        const delta = child.toDelta() as Array<{ insert?: unknown; attributes?: unknown }>
        for (const op of delta) {
          const href = hrefFromDeltaAttributes(op.attributes)
          if (href) inspectString(href)
          if (typeof op.insert === 'string' && (op.insert.includes('attachments/') || op.insert.includes('avatars/'))) {
            inspectString(op.insert)
          }
        }
      }
    }
  }

  walk(fragment)
  return Array.from(keys)
}

/** Collect storage keys for a document. Reuses an active in-memory room if present,
 *  otherwise hydrates a temporary in-memory Y.Doc without adding to the room map,
 *  registering listeners, or refreshing presigned URLs. */
export async function collectDocumentStorageKeys(
  documentId: string,
  dbClient?: PoolClient,
): Promise<string[]> {
  const existing = rooms.get(roomKey(documentId))
  if (existing) {
    try {
      await existing.loaded
      return extractStorageKeysFromDoc(existing.doc)
    } catch {
      // Fall through to cold hydration if existing room threw
    }
  }

  const doc = new Y.Doc()
  try {
    await hydrateDoc(documentId, doc, dbClient)
    return extractStorageKeysFromDoc(doc)
  } finally {
    doc.destroy()
  }
}

/** Evict an in-memory document room immediately, e.g. upon document deletion. */
export function evictDocumentRoom(documentId: string): void {
  const pending = evictions.get(documentId)
  if (pending) {
    clearTimeout(pending)
    evictions.delete(documentId)
  }
  const room = rooms.get(roomKey(documentId))
  if (room) {
    rooms.delete(roomKey(documentId))
    room.subs.clear()
    room.doc.destroy()
  }
}

function escapeMarkdownImageText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/]/g, '\\]')
}

function imageToMarkdown(el: Y.XmlElement): string {
  const src = xmlAttrString(el, 'src')
  const alt = escapeMarkdownImageText(xmlAttrString(el, 'alt'))
  const title = xmlAttrString(el, 'title').replace(/\\/g, '\\\\').replace(/"/g, '\\"')
  if (!src) return alt || '[image]'
  return `![${alt}](${src}${title ? ` "${title}"` : ''})`
}

function elementToPlainLines(el: Y.XmlElement): string[] {
  switch (el.nodeName) {
    case 'paragraph':
      return [inlineText(el)]
    case 'heading':
      return [`${'#'.repeat(Math.max(1, Math.min(6, xmlAttrNumber(el, 'level', 1))))} ${inlineText(el)}`]
    case 'codeBlock': {
      const language = String(el.getAttribute('language') ?? '')
      return [`\`\`\`${language}`, inlineText(el), '```']
    }
    case 'blockquote':
      return elementChildrenToPlainLines(el).map((line) => line ? `> ${line}` : '>')
    case 'bulletList':
      return listToPlainLines(el, '-')
    case 'orderedList':
      return listToPlainLines(el, `${xmlAttrNumber(el, 'start', 1)}.`)
    case 'listItem':
      return elementChildrenToPlainLines(el)
    case 'horizontalRule':
      return ['---']
    case 'image':
      return [imageToMarkdown(el)]
    case 'table':
      return tableToPlainLines(el)
    default: {
      const childLines = elementChildrenToPlainLines(el)
      return childLines.length > 0 ? childLines : [inlineText(el)]
    }
  }
}

/** Serialize a ProseMirror table back to GFM so agents reading the doc
 *  (readDocumentText) see the same `| a | b |` markdown they authored,
 *  instead of one flattened line per cell. Pipes inside cells are escaped. */
function tableToPlainLines(table: Y.XmlElement): string[] {
  const lines: string[] = []
  for (let i = 0; i < table.length; i++) {
    const row = table.get(i) as Y.AbstractType<unknown>
    if (!(row instanceof Y.XmlElement) || row.nodeName !== 'tableRow') continue
    const cells: string[] = []
    for (let j = 0; j < row.length; j++) {
      const cell = row.get(j) as Y.AbstractType<unknown>
      if (!(cell instanceof Y.XmlElement)) continue
      cells.push(elementChildrenToPlainLines(cell).join(' ').replace(/\|/g, '\\|'))
    }
    lines.push(`| ${cells.join(' | ')} |`)
    if (lines.length === 1) lines.push(`|${' --- |'.repeat(cells.length)}`)
  }
  return lines
}

function elementChildrenToPlainLines(parent: Y.XmlElement): string[] {
  const lines: string[] = []
  for (let i = 0; i < parent.length; i++) {
    const child = parent.get(i) as Y.AbstractType<unknown>
    if (child instanceof Y.XmlElement) lines.push(...elementToPlainLines(child))
    else if (child instanceof Y.XmlText) lines.push(child.toString())
  }
  return lines
}

function listToPlainLines(list: Y.XmlElement, marker: string): string[] {
  const lines: string[] = []
  let index = marker.endsWith('.') ? Number.parseInt(marker, 10) || 1 : 0
  for (let i = 0; i < list.length; i++) {
    const child = list.get(i) as Y.AbstractType<unknown>
    if (!(child instanceof Y.XmlElement)) continue
    const itemLines = elementToPlainLines(child)
    const itemMarker = marker.endsWith('.') ? `${index++}.` : marker
    if (itemLines.length === 0) {
      lines.push(itemMarker)
      continue
    }
    lines.push(`${itemMarker} ${itemLines[0]}`)
    for (const line of itemLines.slice(1)) lines.push(`  ${line}`)
  }
  return lines
}

function fragmentToPlainText(fragment: Y.XmlFragment): string {
  const lines: string[] = []
  const len = fragment.length
  for (let i = 0; i < len; i++) {
    const child = fragment.get(i) as Y.AbstractType<unknown>
    if (child instanceof Y.XmlElement) {
      lines.push(...elementToPlainLines(child))
    } else if (child instanceof Y.XmlText) {
      lines.push(child.toString())
    }
  }
  return lines.join('\n')
}

/** Read-only access to the doc's current plain-text body. Used by REST
 *  bootstrap responses + agent tools that don't want to hold a WS
 *  session. Hydrates an isolated temporary Y.Doc so reads never mutate
 *  `document_updates` or leak an un-evicted room into memory. */
export async function readDocumentText(
  documentId: string,
  _companyId: string,
  dbClient?: PoolClient,
): Promise<string> {
  const doc = new Y.Doc()
  try {
    await hydrateDoc(documentId, doc, dbClient)
    return fragmentToPlainText(pmFragment(doc))
  } finally {
    doc.destroy()
  }
}

/** Append agent-authored prose to the document as native ProseMirror nodes.
 *  Agents naturally write markdown, while the human editor stores rich
 *  TipTap/Yjs structure. Convert at the insertion boundary so collaborators
 *  see headings, lists, quotes, code blocks, and inline marks instead of raw
 *  markdown punctuation. */
function insertAgentMarkdown(fragment: Y.XmlFragment, text: string, index?: number): void {
  const nodes = markdownToYXml(text)
  if (index === undefined) {
    fragment.push(nodes)
  } else {
    fragment.insert(index, nodes)
  }
}

/** Edit primitive for agents: ProseMirror-aware so the human's editor
 *  sees the change as a structured update rather than a raw byte
 *  rewrite. Three op kinds:
 *
 *   - `append`: markdown-authored blocks at the end of the doc.
 *   - `replace`: first occurrence of `find` → `replace` (text content
 *     only — marks on the matched range survive untouched).
 *   - `insertParagraph`: markdown-authored blocks prepended (index 0) or at the
 *     end depending on `at`.
 *
 *  Wrapped in a single Yjs transaction so observers see one update. */
/** Placement spec for the `image` agent op.
 *
 *  Two modes:
 *   - absolute: insert at the start or end of the document
 *   - anchored: find a block (paragraph / heading / list item) whose text
 *     contains `anchorText` and place the image relative to it
 *
 *  `replace` is the killer: agents can swap a previously-emitted but
 *  inert `![alt](url)` markdown paragraph for a real image node by
 *  passing the exact markdown text as the anchor. */
export type AgentImagePlacement =
  | { mode: 'start' | 'end' }
  | { mode: 'replace' | 'after' | 'before'; anchorText: string }

/** Explicit type guard for the anchored half of {@link AgentImagePlacement}.
 *  Some TS versions (including the one CI runs) don't narrow
 *  `placement.anchorText` after `mode === 'start' / 'end'` checks even
 *  though discriminated-union rules say they should. A user-defined
 *  predicate sidesteps the issue. */
export function isAnchoredImagePlacement(
  p: AgentImagePlacement,
): p is { mode: 'replace' | 'after' | 'before'; anchorText: string } {
  return p.mode === 'replace' || p.mode === 'after' || p.mode === 'before'
}

/** Walk the fragment top-to-bottom, return (index, element) of the first
 *  XmlElement whose flattened text content contains `needle`. Returns
 *  null when no block matches — caller decides whether to fall back. */
function findFirstBlockContaining(
  fragment: Y.XmlFragment,
  needle: string,
): { index: number; element: Y.XmlElement } | null {
  for (let i = 0; i < fragment.length; i++) {
    const child = fragment.get(i) as Y.AbstractType<unknown>
    if (!(child instanceof Y.XmlElement)) continue
    if (inlineText(child).includes(needle)) return { index: i, element: child }
  }
  return null
}

/** Match spec for the image-delete agent op. */
export type AgentImageDeleteMatch =
  | { by: 'src'; src: string }
  | { by: 'src-contains'; substring: string }
  | { by: 'alt'; alt: string }

/** Find every image element under `parent` (recursively) and return their
 *  (parent-index, element) pairs. Used by the image-delete op to locate
 *  matches without mutating mid-traversal. */
function collectImageBlocks(
  parent: Y.XmlFragment | Y.XmlElement,
): Array<{ container: Y.XmlFragment | Y.XmlElement; index: number; element: Y.XmlElement }> {
  const out: Array<{ container: Y.XmlFragment | Y.XmlElement; index: number; element: Y.XmlElement }> = []
  for (let i = 0; i < parent.length; i++) {
    const child = parent.get(i) as Y.AbstractType<unknown>
    if (!(child instanceof Y.XmlElement)) continue
    if (child.nodeName === 'image') out.push({ container: parent, index: i, element: child })
    else out.push(...collectImageBlocks(child))
  }
  return out
}

export async function applyAgentEdit(
  documentId: string,
  companyId: string,
  agentId: string,
  ops: Array<
    | { kind: 'append'; text: string }
    | { kind: 'replace'; find: string; replace: string }
    | { kind: 'insertParagraph'; at: 'start' | 'end'; text: string }
    | { kind: 'replaceBlock'; anchorText: string; text: string }
    | { kind: 'image'; src: string; alt: string | null; placement: AgentImagePlacement }
    | { kind: 'imageDelete'; match: AgentImageDeleteMatch }
  >,
  dbClient?: PoolClient,
  options?: { onCommit?: (fn: () => void) => void },
): Promise<{
  replaced: number
  imagePlaced: 'absolute' | 'anchor' | 'anchor-missed' | null
  imagesDeleted: number
  blocksReplaced: number
  deletedStorageKeys: string[]
}> {
  if (!dbClient) {
    const committed: Array<() => void> = []
    const result = await withOutboxTransaction((client) =>
      applyAgentEdit(documentId, companyId, agentId, ops, client, {
        onCommit: (fn) => committed.push(fn),
      }))
    for (const fn of committed) fn()
    return result
  }

  // Build the edit on an isolated scratch Y.Doc hydrated from the caller's
  // transaction so a rollback NEVER poisons an open in-memory room or leaks
  // uncommitted ghost text to connected peers.
  const scratch = new Y.Doc()
  let replaced = 0
  let imagePlaced: 'absolute' | 'anchor' | 'anchor-missed' | null = null
  let imagesDeleted = 0
  let blocksReplaced = 0
  const deletedStorageKeys: string[] = []
  const collected: Uint8Array[] = []
  try {
    await hydrateDoc(documentId, scratch, dbClient)
    scratch.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin !== 'hydrate') collected.push(update)
    })
    const fragment = pmFragment(scratch)
    let mutated = false
    scratch.transact(() => {
      for (const op of ops) {
        if (op.kind === 'append') {
          insertAgentMarkdown(fragment, op.text)
          mutated = true
        } else if (op.kind === 'insertParagraph') {
          if (op.at === 'end') {
            insertAgentMarkdown(fragment, op.text)
          } else {
            insertAgentMarkdown(fragment, op.text, 0)
          }
          mutated = true
        } else if (op.kind === 'replaceBlock') {
          // Structural swap: replace ONE whole block (the first containing
          // anchorText) with freshly-parsed markdown blocks. This is what
          // `replace` can't do — that op only edits text inside a block, so
          // e.g. a flattened markdown table stuck in a paragraph could never
          // be turned back into a real table without this. Anchor miss is a
          // no-op (mirrors the image-replace rule: never fall back to append).
          const hit = findFirstBlockContaining(fragment, op.anchorText)
          if (hit) {
            fragment.delete(hit.index, 1)
            insertAgentMarkdown(fragment, op.text, hit.index)
            blocksReplaced++
            mutated = true
          }
        } else if (op.kind === 'image') {
          // Direct image-block insert — bypasses the markdown parser
          // entirely so agents get a deterministic insert regardless of
          // how their model formatter wrapped the URL. Same Y.XmlElement
          // shape the markdown image branch emits, so the human's editor
          // doesn't care which path produced it.
          const yImage = imageElementFromNode({
            type: 'image',
            attrs: { src: op.src, alt: op.alt, title: null },
          })
          if (!yImage) continue
          const p = op.placement
          if (isAnchoredImagePlacement(p)) {
            const hit = findFirstBlockContaining(fragment, p.anchorText)
            if (!hit) {
              // Anchor not found — DO NOT fall back to end. Falling back
              // would mean every `--replace` miss silently re-appends a
              // duplicate image, which is how the doc collected the mess
              // it has now. Skip the op and let the CLI return an error
              // so the agent retries with a different snippet or fixes
              // the doc by hand.
              imagePlaced = 'anchor-missed'
            } else if (p.mode === 'replace') {
              fragment.delete(hit.index, 1)
              fragment.insert(hit.index, [yImage])
              imagePlaced = 'anchor'
              mutated = true
            } else if (p.mode === 'after') {
              fragment.insert(hit.index + 1, [yImage])
              imagePlaced = 'anchor'
              mutated = true
            } else /* before */ {
              fragment.insert(hit.index, [yImage])
              imagePlaced = 'anchor'
              mutated = true
            }
          } else {
            // Absolute placement (start / end).
            if (p.mode === 'start') fragment.insert(0, [yImage])
            else fragment.push([yImage])
            imagePlaced = 'absolute'
            mutated = true
          }
        } else if (op.kind === 'imageDelete') {
          // Walk every image node in the fragment and delete those whose
          // src / alt matches the supplied criterion. Iterate from end →
          // start to keep indices stable as we splice. Collected via
          // collectImageBlocks above (which recurses through container
          // blocks like blockquote / list) so we can also reach nested
          // illustrations.
          const all = collectImageBlocks(fragment)
          const matches = all.filter(({ element }) => {
            const src = xmlAttrString(element, 'src')
            const alt = xmlAttrString(element, 'alt')
            if (op.match.by === 'src') return src === op.match.src
            if (op.match.by === 'src-contains') return src.includes(op.match.substring)
            /* by alt */ return alt === op.match.alt
          })
          // Sort descending by index so we can delete in place without
          // shifting earlier indices. Group by container (rare for nested
          // images but possible).
          matches.sort((a, b) => b.index - a.index)
          for (const m of matches) {
            const key = imageStorageKey(m.element)
            if (key) deletedStorageKeys.push(key)
            m.container.delete(m.index, 1)
            imagesDeleted++
            mutated = true
          }
        } else if (op.kind === 'replace') {
          for (const t of iterXmlText(fragment)) {
            const s = t.toString()
            const idx = s.indexOf(op.find)
            if (idx >= 0) {
              t.delete(idx, op.find.length)
              if (op.replace.length > 0) t.insert(idx, op.replace)
              replaced++
              mutated = true
              break
            }
          }
        }
      }
      if (mutated) normalizeMarkdownImageParagraphChildren(fragment)
    }, 'agent-edit')
  } finally {
    scratch.destroy()
  }

  // Persist inside the caller's transaction alongside the transactional
  // CH_DOC_UPDATE outbox row. Local live-room delivery runs only once the
  // caller commits (or via Redis when the outbox drains post-commit).
  if (collected.length > 0) {
    const merged = collected.length === 1 ? collected[0] : Y.mergeUpdates(collected)
    const { event } = await persistUpdateWith(dbClient, documentId, agentId, merged, {
      companyId,
      originId: `agent:${agentId}`,
    })
    if (event && options?.onCommit) {
      options.onCommit(() => applyCommittedUpdate(event))
    }
  }

  return { replaced, imagePlaced, imagesDeleted, blocksReplaced, deletedStorageKeys }
}

async function reloadRoomWithBackoff(room: Room): Promise<void> {
  if (reloadingRooms.has(room)) return
  reloadingRooms.add(room)
  try {
    for (
      let wait = 1_000;
      rooms.get(roomKey(room.documentId)) === room && !room.doc.isDestroyed;
      wait = Math.min(30_000, wait * 2)
    ) {
      try {
        await room.loaded
        if (rooms.get(roomKey(room.documentId)) !== room || room.doc.isDestroyed) return
        await hydrateDoc(room.documentId, room.doc)
        return
      } catch (error) {
        console.warn(`[docs] could not reload room ${room.documentId} after redis reconnect`, error)
        await delay(wait, undefined, { ref: false })
      }
    }
  } finally {
    reloadingRooms.delete(room)
  }
}

/** Re-read committed state for every open room and fan out any delta missed
 *  while disconnected from Redis pub/sub. */
export async function reloadOpenDocumentRooms(): Promise<void> {
  await Promise.all([...rooms.values()].map(async (room) => {
    try {
      await room.loaded
      if (rooms.get(roomKey(room.documentId)) !== room || room.doc.isDestroyed) return
      await hydrateDoc(room.documentId, room.doc)
    } catch (error) {
      console.warn(`[docs] reload failed for ${room.documentId}`, error)
    }
  }))
}

/** Cross-instance bus bootstrap. Idempotent — safe to call from index.ts
 *  alongside the regular Redis subscriber. Re-subscribes on Redis reconnect
 *  and reloads open rooms so edits committed during an outage are never lost. */
let busBootstrapped = false
export function bootDocumentBus(): void {
  if (busBootstrapped) return
  busBootstrapped = true

  sub.on('message', (channel, payload) => {
    if (channel !== CH_DOC_UPDATE && channel !== CH_DOC_AWARENESS) return
    let parsed: DocUpdateEvent | DocAwarenessEvent
    try { parsed = JSON.parse(payload) } catch { return }

    if (channel === CH_DOC_UPDATE && parsed.type === 'doc.update') {
      applyCommittedUpdate(parsed)
    } else if (channel === CH_DOC_AWARENESS && parsed.type === 'doc.awareness') {
      // For awareness, just fan out to local subs — no Y.Doc mutation.
      const room = rooms.get(roomKey(parsed.documentId))
      if (!room || (parsed.companyId && room.companyId !== parsed.companyId)) return
      const bytes = Buffer.from(parsed.updateB64, 'base64')
      const update = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
      for (const s of room.subs) {
        if (s.originId === parsed.originId) continue
        try { s.onAwareness(update, parsed.originId) } catch { /* ignore */ }
      }
    }
  })

  const listen = () => {
    void sub.subscribe(CH_DOC_UPDATE, CH_DOC_AWARENESS).then(() => {
      console.log('[docs] subscribed to doc redis channels')
      for (const room of rooms.values()) void reloadRoomWithBackoff(room)
    }).catch((e) => console.warn('[docs] redis subscribe failed', e))
  }
  sub.on('ready', listen)
  if (sub.status === 'ready' || sub.status === 'wait') listen()
}

/** Expose the per-process origin so the WS bridge can stamp it on
 *  outbound payloads. */
export function instanceOrigin(): string { return INSTANCE_ORIGIN }

// Re-export redis client surface so callers don't pull from two places.
export { redis }
