/**
 * The document editor: one body for /docs, the room panel's document and the
 * phone's sheet. A Yjs session per document rides the app socket
 * (lib/yjsSession.ts); TipTap binds to its Y.Doc and awareness.
 */
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { EditorContent, useEditor, useEditorState, type Editor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import Collaboration from '@tiptap/extension-collaboration'
// CollaborationCursor became CollaborationCaret in TipTap 3; the old package
// still targets y-prosemirror and breaks against v3's sync plugin.
import CollaborationCaret from '@tiptap/extension-collaboration-caret'
import Placeholder from '@tiptap/extension-placeholder'
import Link from '@tiptap/extension-link'
import ImageExtension from '@tiptap/extension-image'
import { TableKit } from '@tiptap/extension-table'
import { api, ws, type ApiDocument } from '@/api/client'
import { useT, type MessageKey } from '@/lib/i18n'
import { openDocument, readPeers, type AwarenessPeer, type YDocSession } from '@/lib/yjsClient'
import { useAuth } from '@/stores/auth'
import { useDocuments } from '@/stores/documents'
import { useParticipants } from '@/stores/participants'
import type { Participant } from '@/types'
import { haptic } from '../../haptics'
import { Waiting } from '../../panel/parts'
import { Avatar } from '../../ui/Avatar'
import { Dialog, IconButton, Menu, Spinner, useCoarse, useMenu } from '../../ui/primitives'
import {
  IBulletList, ICode, ICodeBlock, IImage, ILink, IMore, IOrderedList, IQuote, IRedo, IUndo, IUpload, IX,
} from '../../ui/icons'
import { errorText } from '../me/parts'
import { mentionExtension } from './mention'
import { DeleteDocDialog, useDocMenu } from './parts'
import './docs.css'

const SLOW_MS = 8000
const MAX_FACES = 6

/** The color this client stamps on its awareness, the same for one user on every client. */
function colorForId(id: string): string {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0
  const palette = [
    '#f97316', '#ef4444', '#ec4899', '#a855f7',
    '#6366f1', '#3b82f6', '#0ea5e9', '#14b8a6',
    '#10b981', '#84cc16', '#eab308', '#f59e0b',
  ]
  return palette[h % palette.length]
}

/** An avatar background is a color or a gradient; a caret needs one color, so a gradient gives its first. */
function solidColor(bg: string | undefined): string | null {
  if (!bg) return null
  if (!bg.includes('gradient(')) return bg
  return bg.match(/#[0-9a-f]{3,8}\b|(?:rgb|hsl|oklch|oklab|lab|lch)a?\([^)]*\)/i)?.[0] ?? null
}

/** A collaborator is drawn in their avatar's color; one the roster does not know keeps the color they sent. */
function peerColor(user: { id?: string; color: string }): string {
  return (user.id && solidColor(useParticipants.getState().byId[user.id]?.avatarBg)) || user.color
}

function caret(user: { id?: string; name: string; color: string }): HTMLElement {
  const color = peerColor(user)
  const el = document.createElement('span')
  el.className = 'collaboration-carets__caret'
  el.style.borderColor = color
  const label = document.createElement('span')
  label.className = 'collaboration-carets__label'
  label.style.backgroundColor = color
  label.textContent = user.name
  el.append(label)
  return el
}

function selection(user: { id?: string; color: string }) {
  return { nodeName: 'span', class: 'collaboration-carets__selection', style: `background-color: color-mix(in oklch, ${peerColor(user)} 28%, transparent)` }
}

function isSafeImageUrl(url: string): boolean {
  return /^(https?:\/\/|\/(?!\/))/i.test(url)
}

const DocumentImage = ImageExtension.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      storageKey: {
        default: null,
        parseHTML: (element: HTMLElement) => element.getAttribute('data-storage-key'),
        renderHTML: (attrs: { storageKey?: string | null }) => (attrs.storageKey ? { 'data-storage-key': attrs.storageKey } : {}),
      },
    }
  },
})

function collectMentionIds(editor: Editor): string[] {
  const out = new Set<string>()
  editor.state.doc.descendants((node) => {
    if (node.type.name === 'mention') {
      const id = (node.attrs as { id?: string }).id
      if (id) out.add(id)
    }
    return true
  })
  return Array.from(out)
}

function editorView(editor: Editor): Editor['view'] | null {
  try {
    return editor.view
  } catch {
    return null
  }
}

function updateImageNodeAttrs(editor: Editor, oldSrc: string, storageKey: string | null, next: { src: string; storageKey?: string | null }): boolean {
  const view = editorView(editor)
  if (!view) return false
  let updated = false
  editor.state.doc.descendants((node, pos) => {
    const attrs = node.attrs as { src?: string; storageKey?: string | null }
    const matches = attrs.src === oldSrc || (storageKey && attrs.storageKey === storageKey)
    if (updated || node.type.name !== 'image' || !matches) return !updated
    view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...next }))
    updated = true
    return false
  })
  return updated
}

function useSocketOpen(): boolean {
  const [open, setOpen] = useState(() => ws.isOpen())
  useEffect(() => {
    const id = window.setInterval(() => setOpen(ws.isOpen()), 1000)
    return () => window.clearInterval(id)
  }, [])
  return open
}

/** True once the first sync has waited past SLOW_MS on an open socket. */
function useSlow(waiting: boolean, session: YDocSession | null): boolean {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    setSlow(false)
    if (!waiting) return
    const id = window.setTimeout(() => setSlow(true), SLOW_MS)
    return () => window.clearTimeout(id)
  }, [waiting, session])
  return slow
}

/** A document's title, renamed in place: Enter or leaving the field saves, Escape puts it back. */
export function DocTitle({ id, className }: { id: string; className: string }) {
  const t = useT()
  const title = useDocuments((s) => s.list.find((d) => d.id === id)?.title)
  const [draft, setDraft] = useState<string | null>(null)
  const undo = useRef(false)
  if (title === undefined) return <b>{t('panel.doc')}</b>
  const commit = () => {
    const next = draft?.trim()
    setDraft(null)
    if (undo.current) {
      undo.current = false
      return
    }
    if (next && next !== title) void useDocuments.getState().rename(id, next).catch(() => haptic('error'))
  }
  return (
    <input
      className={className}
      value={draft ?? title}
      placeholder={t('docEdit.untitledPh')}
      aria-label={t('docEdit.titleAria')}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') {
          e.preventDefault()
          e.stopPropagation()
          undo.current = true
          e.currentTarget.blur()
        }
      }}
    />
  )
}

function asParticipant(p: AwarenessPeer): Participant {
  const name = p.user.name || '?'
  return { id: p.user.id ?? String(p.clientId), name, kind: 'human', status: 'resting', initial: name.slice(0, 1).toUpperCase(), avatarBg: peerColor(p.user) }
}

/** Who else has the document open, and whether this copy is in step with the server. */
const Presence = memo(function Presence({ session, synced, online, failed }: {
  session: YDocSession
  synced: boolean
  online: boolean
  failed: boolean
}) {
  const t = useT()
  const byId = useParticipants((s) => s.byId)
  const [peers, setPeers] = useState<AwarenessPeer[]>([])
  useEffect(() => {
    let key = ''
    const refresh = () => {
      const next = readPeers(session.awareness, session.doc.clientID)
      const nextKey = next.map((p) => `${p.clientId}:${p.user.id}:${p.user.name}:${p.user.color}`).join('|')
      if (nextKey === key) return
      key = nextKey
      setPeers(next)
    }
    session.awareness.on('change', refresh)
    refresh()
    return () => session.awareness.off('change', refresh)
  }, [session])

  const faces = peers.length > 0 && (
    <span className="nx-doc__faces" title={peers.map((p) => p.user.name).join(', ')} data-dim={!online || undefined}>
      {peers.slice(0, MAX_FACES).map((p) => (
        <Avatar key={p.clientId} p={(p.user.id && byId[p.user.id]) || asParticipant(p)} size={24} />
      ))}
      {peers.length > MAX_FACES && <span className="nx-doc__more nx-mono">+{peers.length - MAX_FACES}</span>}
    </span>
  )
  let state: ReactNode
  if (failed) state = <><span className="nx-doc__dot" data-s="warn" />{t('docEdit.notSynced')}</>
  else if (!online) state = <><span className="nx-doc__dot" data-s="warn" />{t('docEdit.offline')}</>
  else if (!synced) state = <><Spinner />{t('docEdit.syncing')}</>
  else if (peers.length > 0) state = <><span className="nx-doc__dot" />{t('docEdit.synced')}</>
  else state = t('docEdit.onlyYou')
  return (
    <div className="nx-doc__presence">
      {synced && faces}
      <span className="nx-doc__sync" role="status">{state}</span>
    </div>
  )
})

function DocMenu({ doc, onDeleted }: { doc: ApiDocument; onDeleted?: () => void }) {
  const t = useT()
  const menu = useMenu()
  const [asking, setAsking] = useState(false)
  const entries = useDocMenu(doc, () => setAsking(true))
  return (
    <>
      <IconButton label={t('docEdit.menu')} aria-haspopup="menu" onClick={(e) => menu.toggleFrom(e.currentTarget, 'end')}><IMore /></IconButton>
      <Menu open={menu.open} anchor={menu.anchor} onClose={menu.close} entries={entries} />
      <DeleteDocDialog doc={doc} open={asking} onClose={() => setAsking(false)} onDeleted={onDeleted} />
    </>
  )
}

/**
 * `panel`: the room panel and the phone sheet name the document in their own
 * header, so the editor starts with its presence row. `onDeleted` runs after
 * the viewer deletes the document here.
 */
export function DocEditor({ doc, panel = false, onDeleted }: { doc: ApiDocument; panel?: boolean; onDeleted?: () => void }) {
  const user = useAuth((s) => s.user)
  const t = useT()
  const [attempt, setAttempt] = useState(0)
  const [session, setSession] = useState<YDocSession | null>(null)
  const [synced, setSynced] = useState(false)
  const [syncError, setSyncError] = useState(false)
  const [refused, setRefused] = useState<string | null>(null)
  const online = useSocketOpen()
  const slow = useSlow(!synced && !syncError && refused === null && online, session)

  useEffect(() => {
    setRefused(null)
    return ws.on((e) => {
      if (e.type === 'doc.error' && e.documentId === doc.id) setRefused(e.error)
    })
  }, [doc.id, attempt])

  useEffect(() => {
    if (!user) return
    const s = openDocument({
      documentId: doc.id,
      user: { id: user.id, name: user.name, color: colorForId(user.id) },
      onSyncState: (error) => {
        setSyncError(Boolean(error))
        setSynced(!error)
      },
    })
    setSession(s)
    setSynced(false)
    setSyncError(false)
    void s.synced.then(() => setSynced(true))
    return () => {
      s.destroy()
      setSession(null)
      setSynced(false)
      setSyncError(false)
    }
  }, [doc.id, user, attempt])

  if (!user || !session) return <Waiting label={t('docEdit.loadingDoc')} />
  const presence = <Presence session={session} synced={synced} online={online} failed={syncError || refused !== null} />
  return (
    <section className="nx-doc" data-panel={panel || undefined}>
      {panel ? (
        <div className="nx-doc__status">{presence}<DocMenu doc={doc} onDeleted={onDeleted} /></div>
      ) : (
        <header className="nx-doc__head">
          <DocTitle id={doc.id} className="nx-doc__title" />
          {presence}
          <DocMenu doc={doc} onDeleted={onDeleted} />
        </header>
      )}
      <Body
        session={session}
        documentId={doc.id}
        user={{ id: user.id, name: user.name, color: colorForId(user.id) }}
        synced={synced}
        syncError={syncError}
        online={online}
        slow={slow}
        refused={refused}
        onRetry={() => setAttempt((n) => n + 1)}
      />
    </section>
  )
}

interface Tool {
  key: string
  label: MessageKey
  glyph: ReactNode
  run: (e: Editor) => boolean
  active: (e: Editor) => boolean
}

const TOOLS: Array<Tool | '|'> = [
  { key: 'bold', label: 'docEdit.bold', glyph: <b>B</b>, run: (e) => e.chain().focus().toggleBold().run(), active: (e) => e.isActive('bold') },
  { key: 'italic', label: 'docEdit.italic', glyph: <i>I</i>, run: (e) => e.chain().focus().toggleItalic().run(), active: (e) => e.isActive('italic') },
  { key: 'strike', label: 'docEdit.strikethrough', glyph: <s>S</s>, run: (e) => e.chain().focus().toggleStrike().run(), active: (e) => e.isActive('strike') },
  '|',
  { key: 'h1', label: 'docEdit.heading1', glyph: 'H1', run: (e) => e.chain().focus().toggleHeading({ level: 1 }).run(), active: (e) => e.isActive('heading', { level: 1 }) },
  { key: 'h2', label: 'docEdit.heading2', glyph: 'H2', run: (e) => e.chain().focus().toggleHeading({ level: 2 }).run(), active: (e) => e.isActive('heading', { level: 2 }) },
  { key: 'h3', label: 'docEdit.heading3', glyph: 'H3', run: (e) => e.chain().focus().toggleHeading({ level: 3 }).run(), active: (e) => e.isActive('heading', { level: 3 }) },
  '|',
  { key: 'bullets', label: 'docEdit.bulletList', glyph: <IBulletList />, run: (e) => e.chain().focus().toggleBulletList().run(), active: (e) => e.isActive('bulletList') },
  { key: 'numbers', label: 'docEdit.orderedList', glyph: <IOrderedList />, run: (e) => e.chain().focus().toggleOrderedList().run(), active: (e) => e.isActive('orderedList') },
  { key: 'quote', label: 'docEdit.quote', glyph: <IQuote />, run: (e) => e.chain().focus().toggleBlockquote().run(), active: (e) => e.isActive('blockquote') },
  '|',
  { key: 'code', label: 'docEdit.inlineCode', glyph: <ICode />, run: (e) => e.chain().focus().toggleCode().run(), active: (e) => e.isActive('code') },
  { key: 'codeBlock', label: 'docEdit.codeBlock', glyph: <ICodeBlock />, run: (e) => e.chain().focus().toggleCodeBlock().run(), active: (e) => e.isActive('codeBlock') },
]

/** Keeps the editor's focus and selection, and on a phone its keyboard, when a toolbar button is pressed. */
const keepFocus = (e: React.MouseEvent) => e.preventDefault()

function ToolButton({ label, glyph, pressed, disabled, busy, onClick }: {
  label: string
  glyph: ReactNode
  pressed?: boolean
  disabled: boolean
  busy?: boolean
  onClick: (e: React.MouseEvent<HTMLButtonElement>) => void
}) {
  return (
    <IconButton
      label={label}
      tipPlace="below"
      className="nx-doc__tool"
      aria-pressed={pressed}
      aria-busy={busy || undefined}
      disabled={disabled}
      onMouseDown={keepFocus}
      onClick={onClick}
    >
      {busy ? <Spinner /> : glyph}
    </IconButton>
  )
}

function Toolbar({ editor, disabled, uploading, onLink, onUpload, onImageUrl }: {
  editor: Editor | null
  disabled: boolean
  uploading: boolean
  onLink: () => void
  onUpload: () => void
  onImageUrl: () => void
}) {
  const t = useT()
  const images = useMenu()
  const state = useEditorState({
    editor,
    selector: ({ editor: e }): Record<string, boolean> | null => (e && !e.isDestroyed ? {
      ...Object.fromEntries(TOOLS.flatMap((tool) => (tool === '|' ? [] : [[tool.key, tool.active(e)]]))),
      link: e.isActive('link'),
      image: e.isActive('image'),
      undo: e.can().undo(),
      redo: e.can().redo(),
    } : null),
  })
  const off = disabled || !editor || !state
  return (
    <div className="nx-doc__bar" role="toolbar" aria-label={t('docEdit.toolbar')}>
      {TOOLS.map((tool, i) => (tool === '|'
        ? <span key={`sep-${i}`} className="nx-doc__sep" aria-hidden />
        : <ToolButton key={tool.key} label={t(tool.label)} glyph={tool.glyph} pressed={state?.[tool.key] ?? false} disabled={off} onClick={() => editor && tool.run(editor)} />))}
      <span className="nx-doc__sep" aria-hidden />
      <ToolButton label={t('docEdit.link')} glyph={<ILink />} pressed={state?.link ?? false} disabled={off} onClick={onLink} />
      <ToolButton
        label={t(uploading ? 'docEdit.uploadingImage' : 'docEdit.insertImage')}
        glyph={<IImage />}
        pressed={state?.image ?? false}
        busy={uploading}
        disabled={off || uploading}
        onClick={(e) => images.toggleFrom(e.currentTarget)}
      />
      <span className="nx-doc__grow" />
      <ToolButton label={t('docEdit.undo')} glyph={<IUndo />} disabled={off || !state?.undo} onClick={() => editor?.chain().focus().undo().run()} />
      <ToolButton label={t('docEdit.redo')} glyph={<IRedo />} disabled={off || !state?.redo} onClick={() => editor?.chain().focus().redo().run()} />
      <Menu
        open={images.open}
        anchor={images.anchor}
        onClose={images.close}
        entries={[
          { key: 'upload', label: t('docEdit.uploadImage'), icon: <IUpload />, onSelect: onUpload },
          { key: 'url', label: t('docEdit.imageFromUrl'), icon: <ILink />, onSelect: onImageUrl },
        ]}
      />
    </div>
  )
}

function LinkDialog({ open, initial, onClose, onApply }: {
  open: boolean
  initial: string
  onClose: () => void
  onApply: (href: string) => void
}) {
  const t = useT()
  const [href, setHref] = useState(initial)
  useEffect(() => { if (open) setHref(initial) }, [open, initial])
  return (
    <Dialog open={open} onClose={onClose} title={t('docEdit.link')}>
      <form className="nx-form" onSubmit={(e) => { e.preventDefault(); onApply(href.trim()) }}>
        <label className="nx-field">
          <span className="nx-field__label">{t('docEdit.linkUrl')}</span>
          <input className="nx-input" value={href} autoFocus inputMode="url" onChange={(e) => setHref(e.target.value)} />
        </label>
        <div className="nx-form__actions">
          {initial && <button type="button" className="nx-btn nx-btn--outline nx-doc__unlink" onClick={() => onApply('')}>{t('docEdit.unlink')}</button>}
          <button type="button" className="nx-btn nx-btn--outline" onClick={onClose}>{t('common.cancel')}</button>
          <button type="submit" className="nx-btn nx-btn--primary">{t('docEdit.apply')}</button>
        </div>
      </form>
    </Dialog>
  )
}

function ImageUrlDialog({ open, initialSrc, initialAlt, onClose, onInsert }: {
  open: boolean
  initialSrc: string
  initialAlt: string
  onClose: () => void
  onInsert: (attrs: { src: string; alt?: string }) => void
}) {
  const t = useT()
  const [src, setSrc] = useState(initialSrc)
  const [alt, setAlt] = useState(initialAlt)
  const [invalid, setInvalid] = useState(false)
  useEffect(() => {
    if (!open) return
    setSrc(initialSrc)
    setAlt(initialAlt)
    setInvalid(false)
  }, [open, initialSrc, initialAlt])
  return (
    <Dialog open={open} onClose={onClose} title={t('docEdit.imageDialog')}>
      <form
        className="nx-form"
        onSubmit={(e) => {
          e.preventDefault()
          const url = src.trim()
          if (!isSafeImageUrl(url)) {
            setInvalid(true)
            return
          }
          onInsert(alt.trim() ? { src: url, alt: alt.trim() } : { src: url })
        }}
      >
        <label className="nx-field">
          <span className="nx-field__label">{t('docEdit.imageUrl')}</span>
          <input className="nx-input" value={src} autoFocus inputMode="url" aria-invalid={invalid || undefined} onChange={(e) => { setSrc(e.target.value); setInvalid(false) }} />
        </label>
        {invalid && <p className="nx-form__error" role="alert">{t('docEdit.imageUrlInvalid')}</p>}
        <label className="nx-field">
          <span className="nx-field__label">{t('docEdit.altText')}</span>
          <input className="nx-input" value={alt} onChange={(e) => setAlt(e.target.value)} />
        </label>
        <div className="nx-form__actions">
          <button type="button" className="nx-btn nx-btn--outline" onClick={onClose}>{t('common.cancel')}</button>
          <button type="submit" className="nx-btn nx-btn--primary">{t('docEdit.insert')}</button>
        </div>
      </form>
    </Dialog>
  )
}

function Body({ session, documentId, user, synced, syncError, online, slow, refused, onRetry }: {
  session: YDocSession
  documentId: string
  user: { id: string; name: string; color: string }
  synced: boolean
  syncError: boolean
  online: boolean
  slow: boolean
  refused: string | null
  onRetry: () => void
}) {
  const t = useT()
  const coarse = useCoarse()
  const refreshing = useRef(new Set<string>())
  const fileRef = useRef<HTMLInputElement>(null)
  const afterDialog = useRef<(() => void) | null>(null)
  const [dialog, setDialog] = useState<{ kind: 'link'; href: string } | { kind: 'image'; src: string; alt: string } | null>(null)
  const [uploading, setUploading] = useState(false)
  const [errors, setErrors] = useState<string[]>([])
  const placeholder = t('docEdit.placeholder')
  const bodyLabel = t('docEdit.body')

  const extensions = useMemo(() => [
    // Collaboration brings its own Yjs-aware undo; StarterKit's would undo twice.
    StarterKit.configure({ undoRedo: false }),
    TableKit.configure({ table: { resizable: false } }),
    Link.configure({ openOnClick: false, autolink: true }),
    DocumentImage.configure({ allowBase64: false }),
    Placeholder.configure({ placeholder }),
    Collaboration.configure({ document: session.doc }),
    CollaborationCaret.configure({
      provider: { awareness: session.awareness } as never,
      user,
      render: caret,
      selectionRender: selection,
    }),
    mentionExtension(),
  ], [session, user.id, user.name, user.color, placeholder])

  const editor = useEditor({
    extensions,
    editable: synced,
    editorProps: { attributes: { class: 'nx-doc__body', 'aria-label': bodyLabel } },
  }, [session, user.id, user.name, user.color])

  useEffect(() => {
    if (editor) editor.setEditable(synced)
  }, [editor, synced])

  // A mention notifies once per id per session; ids already in the document at the first sync do not.
  useEffect(() => {
    if (!editor || !synced) return
    const seen = new Set<string>(collectMentionIds(editor))
    const onUpdate = () => {
      const fresh = collectMentionIds(editor).filter((id) => !seen.has(id))
      if (fresh.length === 0) return
      for (const id of fresh) seen.add(id)
      ws.send({ type: 'doc.mention.notify', documentId, mentionedIds: fresh })
    }
    editor.on('update', onUpdate)
    return () => { editor.off('update', onUpdate) }
  }, [editor, synced, documentId])

  useEffect(() => {
    if (!editor) return
    const refreshImage = (img: HTMLImageElement) => {
      const src = img.getAttribute('src') || img.currentSrc
      const storageKey = img.getAttribute('data-storage-key')
      const id = storageKey || src
      if (!id || refreshing.current.has(id)) return
      refreshing.current.add(id)
      void api.refreshUploadUrl({ url: src, key: storageKey || undefined })
        .then(({ key, url }) => {
          if (!url || url === src) return
          if (!updateImageNodeAttrs(editor, src, storageKey, { src: url, storageKey: key })) {
            img.setAttribute('data-storage-key', key)
            img.src = url
          }
        })
        // An image from outside the app has no signed URL to refresh.
        .catch(() => {})
        .finally(() => refreshing.current.delete(id))
    }
    const onError = (event: Event) => {
      if (event.target instanceof HTMLImageElement) refreshImage(event.target)
    }
    let dom: HTMLElement | null = null
    let attachTimer: number | undefined
    let sweepTimer: number | undefined
    let mounted = true
    // The view exists only after EditorContent mounts it.
    const attach = () => {
      if (!mounted) return
      dom = editorView(editor)?.dom ?? null
      if (!dom) {
        attachTimer = window.setTimeout(attach, 50)
        return
      }
      dom.addEventListener('error', onError, true)
      sweepTimer = window.setTimeout(() => {
        dom?.querySelectorAll('img').forEach((img) => { if (img.complete && img.naturalWidth === 0) refreshImage(img) })
      }, 0)
    }
    attach()
    return () => {
      mounted = false
      if (attachTimer !== undefined) window.clearTimeout(attachTimer)
      if (sweepTimer !== undefined) window.clearTimeout(sweepTimer)
      dom?.removeEventListener('error', onError, true)
    }
  }, [editor])

  // A dialog keeps the app inert while it is open, so its command runs once it has closed.
  useEffect(() => {
    if (dialog !== null || !afterDialog.current) return
    const run = afterDialog.current
    afterDialog.current = null
    run()
  }, [dialog])

  const closeWith = (run: () => void) => {
    afterDialog.current = run
    setDialog(null)
  }

  const insertImage = (attrs: { src: string; alt?: string; storageKey?: string | null }) => {
    if (!editor) return
    const chain = editor.chain().focus()
    if (editor.isActive('image')) chain.updateAttributes('image', attrs).run()
    else chain.setImage(attrs).run()
  }

  const upload = async (file: File) => {
    if (!file.type.startsWith('image/')) {
      setErrors((e) => [...e, t('docEdit.chooseImageFile')])
      return
    }
    setUploading(true)
    try {
      const attachment = await api.uploadFile(file)
      if (attachment.kind !== 'img') {
        setErrors((e) => [...e, t('docEdit.uploadedNotImage')])
        return
      }
      insertImage({ src: attachment.url, alt: attachment.name, storageKey: attachment.key ?? null })
    } catch (err) {
      setErrors((e) => [...e, t('docEdit.uploadFailed', { msg: errorText(err) })])
    } finally {
      setUploading(false)
    }
  }

  const waiting = !synced && !syncError
  const toolbar = (
    <Toolbar
      editor={editor}
      disabled={!synced}
      uploading={uploading}
      onLink={() => setDialog({ kind: 'link', href: (editor?.getAttributes('link').href as string | undefined) ?? '' })}
      onUpload={() => fileRef.current?.click()}
      onImageUrl={() => {
        const now = editor?.getAttributes('image') as { src?: string; alt?: string } | undefined
        setDialog({ kind: 'image', src: now?.src ?? '', alt: now?.alt ?? '' })
      }}
    />
  )

  return (
    <>
      {!coarse && toolbar}
      {syncError && <p className="nx-doc__banner" role="alert">{t('docEdit.syncError')}</p>}
      {synced && !online && <p className="nx-doc__note"><span className="nx-doc__dot" data-s="warn" />{t('docEdit.offlineNote')}</p>}
      {uploading && <p className="nx-doc__note" aria-live="polite"><Spinner />{t('docEdit.uploadingImage')}</p>}
      {errors.map((msg, i) => (
        <p key={`${i}-${msg}`} className="nx-doc__error" role="alert">
          <span>{msg}</span>
          <IconButton small label={t('docEdit.dismiss')} onClick={() => setErrors((e) => e.filter((_, j) => j !== i))}><IX /></IconButton>
        </p>
      ))}
      {waiting && (
        <div className="nx-doc__wait" aria-busy={(online && refused === null) || undefined} role={refused !== null ? 'alert' : undefined}>
          {refused !== null ? (
            <>
              <b>{t('docEdit.refused')}</b>
              {refused}
              <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={onRetry}>{t('common.tryAgain')}</button>
            </>
          ) : !online ? (
            <>
              <b>{t('docEdit.waiting')}</b>
              {t('docEdit.waitingBody')}
            </>
          ) : slow ? (
            <>
              <b>{t('docEdit.slow')}</b>
              {t('docEdit.slowBody')}
              <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={onRetry}>{t('common.tryAgain')}</button>
            </>
          ) : (
            <>
              <Spinner large />
              <b>{t('docEdit.loadingDoc')}</b>
            </>
          )}
        </div>
      )}
      <div className="nx-doc__scroll nx-scroll" hidden={waiting}>
        <EditorContent editor={editor} />
      </div>
      {coarse && toolbar}
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void upload(file)
        }}
      />
      <LinkDialog
        open={dialog?.kind === 'link'}
        initial={dialog?.kind === 'link' ? dialog.href : ''}
        onClose={() => setDialog(null)}
        onApply={(href) => closeWith(() => {
          const chain = editor?.chain().focus().extendMarkRange('link')
          if (href) chain?.setLink({ href }).run()
          else chain?.unsetLink().run()
        })}
      />
      <ImageUrlDialog
        open={dialog?.kind === 'image'}
        initialSrc={dialog?.kind === 'image' ? dialog.src : ''}
        initialAlt={dialog?.kind === 'image' ? dialog.alt : ''}
        onClose={() => setDialog(null)}
        onInsert={(attrs) => closeWith(() => insertImage(attrs))}
      />
    </>
  )
}
