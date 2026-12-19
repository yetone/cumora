/**
 * Files waiting in the composer. A message takes several, picked, dropped or
 * pasted together or added one by one, and each uploads on its own as soon as
 * it is added. The uploaded ones ride in the scope's draft
 * (useApp.composerDrafts), so a reload keeps them. Every file, uploading and
 * failed ones too, lives in one store outside the components: an upload that
 * ends after its composer unmounted lands in the list the next composer shows,
 * and never in a copy that composer took before.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { create } from 'zustand'
import { api, type ApiAttachment } from '@/api/client'
import { useT } from '@/lib/i18n'
import { useApp } from '@/stores/app'
import { getMeId, useAuth } from '@/stores/auth'
import {
  canRetry, descriptorsToRuntime, fitSelection, markAttachmentFailed, markAttachmentUploaded,
  markAttachmentUploading, readyAttachments, type ComposerAttachment, type SelectionSkip,
} from '@/lib/composerAttachments'
import { ATTACHMENT_MAX_FILE_BYTES, ATTACHMENT_MAX_FILES, ATTACHMENT_MAX_TOTAL_BYTES } from '../../../shared/attachments'
import { bytes } from '../format'
import { Spinner } from '../ui/primitives'
import { IFile, IRepeat, IX } from '../ui/icons'

const NO_FILES: readonly ApiAttachment[] = []

/** Files per scope (a room, or a thread of one). A scope without an entry
 *  shows the uploaded files of its draft. */
const useFiles = create<{ byScope: Record<string, ComposerAttachment[]> }>(() => ({ byScope: {} }))
/** Local previews of picked images, so a photo shows before its upload ends. */
const previews = new Map<string, string>()

// The files belong to the signed-in user. Signing out or switching user drops
// them and their previews, and an upload begun before ends in nothing.
let owner = getMeId()
useAuth.subscribe(() => {
  const me = getMeId()
  if (me === owner) return
  owner = me
  for (const url of previews.values()) URL.revokeObjectURL(url)
  previews.clear()
  useFiles.setState({ byScope: {} })
})

// A draft the store let go (sent, emptied or evicted as the oldest) takes its
// settled files with it; one still uploading or failed stays on screen.
useApp.subscribe((state, prev) => {
  if (state.composerDrafts === prev.composerDrafts) return
  const byScope = useFiles.getState().byScope
  const gone = Object.keys(byScope).filter((scope) => !(scope in state.composerDrafts)
    && byScope[scope].every((it) => it.state === 'ready'))
  if (gone.length === 0) return
  const next = { ...byScope }
  for (const scope of gone) {
    for (const it of next[scope]) forget(it.id)
    delete next[scope]
  }
  useFiles.setState({ byScope: next })
})

function listOf(scope: string): ComposerAttachment[] {
  return useFiles.getState().byScope[scope]
    ?? descriptorsToRuntime(useApp.getState().composerDrafts[scope]?.attachments ?? [])
}

function sameFiles(a: readonly ApiAttachment[], b: readonly ApiAttachment[]): boolean {
  return a.length === b.length && a.every((x, i) => x.key === b[i].key && x.url === b[i].url)
}

/** Replaces a scope's list and keeps the draft's uploaded files in step. */
function commit(scope: string, next: ComposerAttachment[]): void {
  useFiles.setState((s) => ({ byScope: { ...s.byScope, [scope]: next } }))
  const ready = readyAttachments(next)
  const stored = useApp.getState().composerDrafts[scope]?.attachments ?? NO_FILES
  if (!sameFiles(ready, stored)) useApp.getState().updateComposerDraft(scope, (d) => ({ ...d, attachments: ready }))
}

function forget(id: string): void {
  const url = previews.get(id)
  if (url) URL.revokeObjectURL(url)
  previews.delete(id)
}

/** Reads the scope's list when the upload ends, so a file removed or sent
 *  meanwhile is not brought back. */
async function upload(scope: string, item: ComposerAttachment): Promise<void> {
  if (!item.file) return
  const me = owner
  try {
    const uploaded = await api.uploadFile(item.file)
    if (owner !== me) return
    // The server copy shows from here on; the picked file's memory goes.
    forget(item.id)
    commit(scope, markAttachmentUploaded(listOf(scope), item.id, uploaded))
  } catch (e) {
    if (owner !== me) return
    commit(scope, markAttachmentFailed(listOf(scope), item.id, e instanceof Error ? e.message : String(e)))
  }
}

function previewOf(item: ComposerAttachment): string | undefined {
  return previews.get(item.id) ?? item.attachment?.url
}

export function skipNotice(t: ReturnType<typeof useT>, skip: SelectionSkip): string {
  if (skip === 'too-many-files') return t('composer.tooManyFiles', { n: ATTACHMENT_MAX_FILES })
  if (skip === 'file-too-large') return t('composer.fileTooBig', { size: bytes(ATTACHMENT_MAX_FILE_BYTES) })
  return t('composer.filesTooBig', { size: bytes(ATTACHMENT_MAX_TOTAL_BYTES) })
}

export function useComposerFiles(scope: string) {
  const runtime = useFiles((s) => s.byScope[scope])
  const persisted = useApp((s) => s.composerDrafts[scope]?.attachments ?? NO_FILES)
  const items = useMemo(() => runtime ?? descriptorsToRuntime(persisted), [runtime, persisted])
  const [skipped, setSkipped] = useState<{ scope: string; skip: SelectionSkip } | null>(null)
  useEffect(() => {
    if (!skipped) return
    const timer = window.setTimeout(() => setSkipped(null), 4500)
    return () => window.clearTimeout(timer)
  }, [skipped])

  /** Adds what fits under the per-message limits and says why the rest stayed out. */
  const add = useCallback((files: readonly File[]) => {
    if (files.length === 0) return
    const current = listOf(scope)
    const { incoming, skip } = fitSelection(current, files)
    setSkipped(skip ? { scope, skip } : null)
    if (incoming.length === 0) return
    for (const item of incoming) {
      if (item.kind === 'img' && item.file) previews.set(item.id, URL.createObjectURL(item.file))
    }
    commit(scope, [...current, ...incoming])
    for (const item of incoming) void upload(scope, item)
  }, [scope])

  const remove = useCallback((id: string) => {
    forget(id)
    commit(scope, listOf(scope).filter((it) => it.id !== id))
  }, [scope])

  const retry = useCallback((id: string) => {
    const current = listOf(scope)
    const item = current.find((it) => it.id === id)
    if (!item) return
    if (!canRetry(current, id)) { setSkipped({ scope, skip: 'total-too-large' }); return }
    commit(scope, markAttachmentUploading(current, id))
    void upload(scope, item)
  }, [scope])

  /** After a send: the composer clears the draft, this the files. */
  const clear = useCallback(() => {
    for (const it of listOf(scope)) forget(it.id)
    useFiles.setState((s) => ({ byScope: { ...s.byScope, [scope]: [] } }))
  }, [scope])

  return {
    items,
    ready: readyAttachments(items),
    uploading: items.some((it) => it.state === 'uploading'),
    failed: items.some((it) => it.state === 'error'),
    skipped: skipped?.scope === scope ? skipped.skip : null,
    add, remove, retry, clear,
  }
}

/** One row of tiles above the bar. It scrolls sideways instead of wrapping, so
 *  sixteen files take the same height as one. */
export function ComposerFiles({ items, onRemove, onRetry }: {
  items: readonly ComposerAttachment[]
  onRemove: (id: string) => void
  onRetry: (id: string) => void
}) {
  const t = useT()
  const strip = useRef<HTMLDivElement>(null)
  // Whether the files overflow the row, kept from a ResizeObserver so the
  // gesture handlers below never read layout.
  const overflows = useRef(false)
  useEffect(() => {
    const el = strip.current
    if (!el || items.length === 0) return
    const measure = () => { overflows.current = el.scrollWidth > el.clientWidth }
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    for (const tile of el.children) observer.observe(tile)
    return () => observer.disconnect()
  }, [items])
  useEffect(() => {
    const el = strip.current
    if (!el) return
    // On the phone the room's swipe-back layer follows any sideways swipe from
    // its own native listener. When the files overflow, a sideways swipe that
    // starts on them scrolls them: the row decides the direction at the same
    // 8 px and stops the propagation of the moves it takes.
    let x0 = 0
    let y0 = 0
    let mine: boolean | null = null
    const start = (e: TouchEvent) => {
      x0 = e.touches[0]?.clientX ?? 0
      y0 = e.touches[0]?.clientY ?? 0
      mine = null
    }
    const move = (e: TouchEvent) => {
      const touch = e.touches[0]
      if (!touch) return
      if (mine === null) {
        const dx = Math.abs(touch.clientX - x0)
        const dy = Math.abs(touch.clientY - y0)
        if (dx < 8 && dy < 8) return
        mine = dx > dy && overflows.current
      }
      if (mine) e.stopPropagation()
    }
    // The row has no scrollbar (one would change the composer's height when
    // the files start to overflow), so a mouse wheel scrolls it sideways.
    const wheel = (e: WheelEvent) => {
      if (!overflows.current || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return
      el.scrollLeft += e.deltaY
      e.preventDefault()
    }
    el.addEventListener('touchstart', start, { passive: true })
    el.addEventListener('touchmove', move, { passive: true })
    el.addEventListener('wheel', wheel, { passive: false })
    return () => {
      el.removeEventListener('touchstart', start)
      el.removeEventListener('touchmove', move)
      el.removeEventListener('wheel', wheel)
    }
  }, [])
  return (
    <div ref={strip} className="nx-composer__files" role="list" aria-label={t('composer.files')}>
      {items.map((item) => <FileTile key={item.id} item={item} src={previewOf(item)} onRemove={onRemove} onRetry={onRetry} />)}
    </div>
  )
}

function FileTile({ item, src, onRemove, onRetry }: {
  item: ComposerAttachment
  src: string | undefined
  onRemove: (id: string) => void
  onRetry: (id: string) => void
}) {
  const t = useT()
  // A draft restored after its signed URL expired shows the file card instead.
  const [broken, setBroken] = useState(false)
  const failed = item.state === 'error'
  // A failed image is drawn as a card: its retry button then sits apart from
  // the remove button, each with a whole 44px target on touch.
  const image = item.kind === 'img' && !!src && !broken && !failed
  return (
    <div
      role="listitem"
      className="nx-file"
      data-kind={image ? 'img' : 'file'}
      data-state={item.state}
      aria-busy={item.state === 'uploading' || undefined}
      title={failed ? item.error ?? t('composer.uploadFailed') : item.name}
    >
      {image ? (
        <>
          <img className="nx-file__img" src={src} alt={item.name} draggable={false} onError={() => setBroken(true)} />
          {item.state === 'uploading' && <span className="nx-file__over"><Spinner /></span>}
        </>
      ) : (
        <>
          {failed ? (
            <button type="button" className="nx-file__retry" onClick={() => onRetry(item.id)} aria-label={t('composer.retryFile', { name: item.name })}>
              <IRepeat />
            </button>
          ) : (
            <span className="nx-file__icon">{item.state === 'uploading' ? <Spinner /> : <IFile />}</span>
          )}
          <span className="nx-file__text">
            <span className="nx-file__name">{item.name}</span>
            <span className="nx-file__meta">
              {item.state === 'uploading' ? t('composer.uploading') : failed ? t('composer.uploadFailed') : bytes(item.size)}
            </span>
          </span>
        </>
      )}
      <button type="button" className="nx-file__remove" onClick={() => onRemove(item.id)} aria-label={t('composer.removeFile', { name: item.name })}>
        <IX />
      </button>
    </div>
  )
}
