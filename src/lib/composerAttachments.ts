import {
  ATTACHMENT_MAX_FILE_BYTES,
  ATTACHMENT_MAX_FILES,
  ATTACHMENT_MAX_TOTAL_BYTES,
} from '../../shared/attachments'
import type { ApiAttachment } from '@/api/client'

export type ComposerAttachmentState = 'uploading' | 'ready' | 'error'

/** Runtime-only upload state. `id` is stable for retry and removal; `file` is
 *  kept only for a failed upload and disappears as soon as it succeeds. */
export interface ComposerAttachment {
  readonly id: string
  readonly name: string
  readonly mime: string
  readonly size: number
  readonly kind: ApiAttachment['kind']
  readonly state: ComposerAttachmentState
  readonly attachment?: ApiAttachment
  readonly error?: string
  readonly file?: File
}

let attachmentSequence = 0

export function createComposerAttachment(file: File): ComposerAttachment {
  attachmentSequence += 1
  return {
    id: `attachment-${Date.now().toString(36)}-${attachmentSequence.toString(36)}`,
    name: file.name || (file.type.startsWith('image/') ? 'pasted-image' : 'file'),
    mime: file.type || 'application/octet-stream',
    size: file.size,
    kind: file.type.startsWith('image/') ? 'img' : 'file',
    state: 'uploading',
    file,
  }
}

export function descriptorsToRuntime(attachments: readonly ApiAttachment[]): ComposerAttachment[] {
  return attachments.map((attachment, index) => ({
    id: `draft-${index}-${attachment.key ?? attachment.url}`,
    name: attachment.name,
    mime: attachment.mime ?? attachment.kind,
    size: attachment.size ?? 0,
    kind: attachment.kind,
    state: 'ready',
    attachment,
  }))
}

export type SelectionSkip = 'too-many-files' | 'file-too-large' | 'total-too-large'

/** Sizes that count toward a message's total: every file but a failed one,
 *  which sends nothing until it uploads. */
function sendingBytes(items: readonly ComposerAttachment[], except?: string): number {
  return items.reduce((n, it) => n + (it.state === 'error' || it.id === except ? 0 : it.size), 0)
}

/** The picked files that fit the per-message limits (shared/attachments.ts,
 *  the ones the server enforces), in the order picked, and why the first one
 *  left out stayed out. Every row on screen counts toward the file limit,
 *  failed ones too, so files that keep failing cannot pile up past it. */
export function fitSelection(
  current: readonly ComposerAttachment[],
  files: readonly File[],
): { incoming: ComposerAttachment[]; skip: SelectionSkip | null } {
  let count = current.length
  let total = sendingBytes(current)
  const incoming: ComposerAttachment[] = []
  let skip: SelectionSkip | null = null
  for (const file of files) {
    if (count >= ATTACHMENT_MAX_FILES) { skip ??= 'too-many-files'; break }
    if (file.size > ATTACHMENT_MAX_FILE_BYTES) { skip ??= 'file-too-large'; continue }
    if (total + file.size > ATTACHMENT_MAX_TOTAL_BYTES) { skip ??= 'total-too-large'; continue }
    incoming.push(createComposerAttachment(file))
    count++
    total += file.size
  }
  return { incoming, skip }
}

/** Whether a failed file can upload again without the message going over its total. */
export function canRetry(current: readonly ComposerAttachment[], id: string): boolean {
  const item = current.find((it) => it.id === id)
  return !!item?.file && sendingBytes(current, id) + item.size <= ATTACHMENT_MAX_TOTAL_BYTES
}

export function markAttachmentUploaded(
  items: readonly ComposerAttachment[],
  id: string,
  attachment: ApiAttachment,
): ComposerAttachment[] {
  return items.map((item) => item.id === id
    ? { ...item, state: 'ready', attachment, error: undefined, file: undefined }
    : item)
}

export function markAttachmentFailed(
  items: readonly ComposerAttachment[],
  id: string,
  error: string,
): ComposerAttachment[] {
  return items.map((item) => item.id === id
    ? { ...item, state: 'error', error }
    : item)
}

export function markAttachmentUploading(
  items: readonly ComposerAttachment[],
  id: string,
): ComposerAttachment[] {
  return items.map((item) => item.id === id
    ? { ...item, state: 'uploading', error: undefined }
    : item)
}

export function readyAttachments(items: readonly ComposerAttachment[]): ApiAttachment[] {
  return items.flatMap((item) => item.state === 'ready' && item.attachment ? [item.attachment] : [])
}
