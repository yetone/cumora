/**
 * Compose — the dialog for writing a new email: the user picks recipients
 * (To/Cc), subject and body for a new thread. A sheet that fills the screen
 * on a phone.
 *
 * Recipient picker accepts either a bare address or a participant id
 * (resolved server-side against the active company's agents + workspace
 * humans). Pills render with avatar when the id resolves to a known
 * participant.
 *
 * Submission: POSTs to /api/email/send. On success it closes and opens the
 * new thread in Mail. A 502 means the server saved the mail and the provider
 * refused it; the server's retry worker sends it again, so the dialog does
 * the same and the thread shows the mail as not sent yet. Sending it again
 * from here would mail the recipients twice. Any other failure keeps the
 * dialog open with the error, so the user can edit and retry.
 */
import { useMemo, useRef, useState } from 'react'
import { useApp } from '@/stores/app'
import { useParticipants } from '@/stores/participants'
import { useConversations } from '@/stores/conversations'
import { useMessages } from '@/stores/messages'
import { useAuth } from '@/stores/auth'
import { api, ApiError } from '@/api/client'
import type { Participant } from '@/types'
import { useT } from '@/lib/i18n'
import { bytes } from '@/app/format'
import { Avatar } from '@/app/ui/Avatar'
import { IAlert, IClip, IMail, IX } from '@/app/ui/icons'
import { Dialog, IconButton, Spinner } from '@/app/ui/primitives'
import { href, navigate } from '@/app/router'
import { useMailAddress } from './address'

/** Pending or completed file attachment in the composer. We track the
 *  upload lifecycle locally so the user gets immediate feedback (filename
 *  + spinner during upload, error state on failure) without round-tripping
 *  the server. Once `state==='done'`, the entry carries the storage key
 *  the send API needs. */
interface ComposerAttachment {
  /** Stable id for React keying; doubles as the upload's correlation id. */
  localId: string
  filename: string
  mimeType: string
  sizeBytes: number
  state: 'uploading' | 'done' | 'error'
  /** Set when state==='done'; the server-side storage key the send API
   *  references so Resend can fetch the file. */
  key?: string
  /** Set when state==='error'; surfaced inline next to the pill. */
  error?: string
}

/** A single recipient pill. `entry` is either an address string (external)
 *  or a Participant when the id resolved against the participants store —
 *  the avatar renders only in the latter case. */
interface RecipientEntry {
  raw: string
  display: string
  participant: Participant | null
}

function makeEntry(raw: string, byId: Record<string, Participant>): RecipientEntry {
  const trimmed = raw.trim()
  const p = byId[trimmed]
  if (p) return { raw: p.id, display: `${p.name}${p.email ? ` <${p.email}>` : ''}`, participant: p }
  return { raw: trimmed, display: trimmed, participant: null }
}

function PillField({
  label, entries, onChange, placeholder, autocompletePool,
}: {
  label: string
  entries: RecipientEntry[]
  onChange: (next: RecipientEntry[]) => void
  placeholder: string
  autocompletePool: Participant[]
}) {
  const t = useT()
  const [draft, setDraft] = useState('')
  const [openSuggest, setOpenSuggest] = useState(false)
  const byId = useParticipants((s) => s.byId)
  const inputRef = useRef<HTMLInputElement | null>(null)

  // Suggestions: pool members whose name / email contains the draft, minus
  // anything already in entries. Cap at 6 — more than that crowds the UI.
  const suggestions = useMemo(() => {
    const q = draft.trim().toLowerCase()
    if (!q) return []
    const taken = new Set(entries.map((e) => e.raw))
    return autocompletePool
      .filter((p) => !taken.has(p.id) && (
        p.name.toLowerCase().includes(q) ||
        (p.email ?? '').toLowerCase().includes(q)
      ))
      .slice(0, 6)
  }, [draft, entries, autocompletePool])

  const commit = (raw: string) => {
    const trimmed = raw.trim().replace(/[,;]+$/, '').trim()
    if (!trimmed) return
    if (entries.some((e) => e.raw === trimmed)) { setDraft(''); return }
    onChange([...entries, makeEntry(trimmed, byId)])
    setDraft('')
    setOpenSuggest(false)
  }

  const showSuggest = openSuggest && suggestions.length > 0

  const onKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',' || e.key === ';') {
      e.preventDefault()
      commit(draft)
    } else if (e.key === 'Backspace' && draft === '' && entries.length > 0) {
      // Backspace at empty input pops the last pill — Slack/Gmail behavior.
      onChange(entries.slice(0, -1))
    } else if (e.key === 'Escape' && showSuggest) {
      // Escape closes the suggestions first; the dialog closes on the next one.
      e.stopPropagation()
      setOpenSuggest(false)
    }
  }

  return (
    <div className="nx-email__row">
      <span className="nx-email__label">{label}</span>
      <div className="nx-email__pills" onClick={() => inputRef.current?.focus()}>
        {entries.map((e) => (
          <span key={e.raw} className="nx-email__pill">
            {e.participant && <Avatar p={e.participant} size={16} />}
            <span>{e.display}</span>
            <button
              type="button"
              onClick={(ev) => { ev.stopPropagation(); onChange(entries.filter((x) => x.raw !== e.raw)) }}
              aria-label={t('email.remove', { name: e.display })}
            ><IX /></button>
          </span>
        ))}
        <input
          ref={inputRef}
          type="text"
          value={draft}
          onChange={(e) => { setDraft(e.target.value); setOpenSuggest(true) }}
          onFocus={() => setOpenSuggest(Boolean(draft))}
          onKeyDown={onKey}
          onBlur={() => setTimeout(() => setOpenSuggest(false), 120)}
          placeholder={entries.length === 0 ? placeholder : ''}
          aria-label={label}
        />
      </div>
      {showSuggest && (
        <div className="nx-email__suggest" role="listbox">
          {suggestions.map((p) => (
            <button
              key={p.id}
              type="button"
              role="option"
              aria-selected={false}
              // mousedown not click — onBlur fires before click, eating the event.
              onMouseDown={(e) => { e.preventDefault(); commit(p.id) }}
              className="nx-person"
            >
              <Avatar p={p} size={28} />
              <span className="nx-person__text">
                <b>{p.name}</b>
                <span className="nx-mono">{p.email ?? p.id}</span>
              </span>
              <span className="nx-badge nx-badge--muted">{p.kind === 'human' ? t('group.kindHuman') : t('group.kindAgent')}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

export function Compose({ phone }: { phone: boolean }) {
  const t = useT()
  const open = useApp((s) => s.composeEmail !== null)
  const close = useApp((s) => s.closeCompose)
  return (
    <Dialog open={open} onClose={close} title={t('email.composerNewEmail')} wide full={phone} bare className="nx-email">
      <EmailForm onClose={close} />
    </Dialog>
  )
}

/** The new thread in Mail, with what the server saved for it. */
async function openThread(conversationId: string): Promise<void> {
  await useConversations.getState().reload()
  await useMessages.getState().reloadConversation(conversationId)
  navigate(href({ section: 'mail', id: conversationId }))
}

function EmailForm({ onClose }: { onClose: () => void }) {
  const t = useT()
  const byId = useParticipants((s) => s.byId)
  const me = useAuth((s) => s.user)
  const from = useMailAddress()

  const [to, setTo] = useState<RecipientEntry[]>([])
  const [cc, setCc] = useState<RecipientEntry[]>([])
  const [subject, setSubject] = useState('')
  const [body, setBody] = useState('')
  const [showCc, setShowCc] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [attachments, setAttachments] = useState<ComposerAttachment[]>([])
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  // Drag-and-drop depth counter — incremented on dragenter, decremented
  // on dragleave. Counting (rather than a single boolean) handles the
  // browser firing dragleave when the cursor crosses between nested
  // children inside the dialog.
  const [dragDepth, setDragDepth] = useState(0)

  // Autocomplete pool: every participant in this workspace EXCEPT the user
  // themselves. Filter to those with an email (agents always have one once
  // minted; humans get auth.email surfaced from /participants now).
  const pool: Participant[] = Object.values(byId).filter(
    (p) => p.id !== me?.id && p.email,
  )

  /** Upload one file in the background, updating its row in the
   *  attachments state as the lifecycle progresses. We don't gate the
   *  composer on upload completion — the user can keep typing while bytes
   *  fly; `submit` later refuses to send until every attachment is `done`. */
  const startUpload = (file: File) => {
    const localId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
    setAttachments((prev) => [
      ...prev,
      {
        localId,
        filename: file.name,
        mimeType: file.type || 'application/octet-stream',
        sizeBytes: file.size,
        state: 'uploading',
      },
    ])
    void (async () => {
      try {
        const uploaded = await api.uploadFile(file)
        setAttachments((prev) => prev.map((a) =>
          a.localId === localId
            ? { ...a, state: 'done', key: uploaded.key ?? '' }
            : a,
        ))
      } catch (e) {
        setAttachments((prev) => prev.map((a) =>
          a.localId === localId
            ? { ...a, state: 'error', error: e instanceof Error ? e.message : String(e) }
            : a,
        ))
      }
    })()
  }

  const removeAttachment = (localId: string) => {
    setAttachments((prev) => prev.filter((a) => a.localId !== localId))
  }

  const onFilePick = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? [])
    for (const f of files) startUpload(f)
    // Reset the input so picking the SAME file twice in a row re-fires.
    e.target.value = ''
  }

  const dragOver = dragDepth > 0
  const hasFiles = (e: React.DragEvent<HTMLDivElement>) => Array.from(e.dataTransfer?.types ?? []).includes('Files')

  const onDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    setDragDepth((n) => n + 1)
  }
  const onDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    setDragDepth((n) => Math.max(0, n - 1))
  }
  const onDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
  }
  const onDrop = (e: React.DragEvent<HTMLDivElement>) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    setDragDepth(0)
    const files = Array.from(e.dataTransfer.files ?? [])
    for (const f of files) startUpload(f)
  }

  const submit = async () => {
    setError(null)
    if (!body.trim()) { setError(t('email.errBodyRequired')); return }
    if (to.length === 0) { setError(t('email.errAddRecipient')); return }
    if (!subject.trim()) { setError(t('email.errSubjectRequired')); return }
    // Refuse to send while any attachment is still in flight or errored —
    // sending partial would silently drop files and confuse the recipient.
    const pending = attachments.filter((a) => a.state === 'uploading')
    const failed = attachments.filter((a) => a.state === 'error')
    if (pending.length > 0) { setError(t('email.errAttachmentsUploading', { count: pending.length })); return }
    if (failed.length > 0) { setError(t('email.errRemoveFailedAttachments')); return }
    const attachmentArgs = attachments
      .filter((a) => a.state === 'done' && a.key)
      .map((a) => ({ key: a.key!, filename: a.filename, mimeType: a.mimeType, sizeBytes: a.sizeBytes }))
    setSending(true)
    try {
      const result = await api.sendEmail({
        to: to.map((e) => e.raw),
        cc: cc.length ? cc.map((e) => e.raw) : undefined,
        subject: subject.trim(),
        body: body.trim(),
        attachments: attachmentArgs.length ? attachmentArgs : undefined,
      })
      await openThread(result.conversationId)
      onClose()
    } catch (err) {
      const saved = err instanceof ApiError && err.status === 502 ? (err.body as { conversationId?: unknown } | undefined)?.conversationId : undefined
      if (typeof saved === 'string') {
        await openThread(saved)
        onClose()
      } else {
        setError(err instanceof Error ? err.message : String(err))
      }
    } finally {
      setSending(false)
    }
  }

  return (
    <div className="nx-email__body" onDragEnter={onDragEnter} onDragLeave={onDragLeave} onDragOver={onDragOver} onDrop={onDrop}>
      {dragOver && (
        <div className="nx-email__drop" aria-hidden>
          <span><IClip />{t('email.dropToAttach')}</span>
        </div>
      )}
      <header className="nx-dialog__head">
        <h2 className="nx-email__title"><IMail aria-hidden />{t('email.composerNewEmail')}</h2>
        <IconButton label={t('email.closeComposerAria')} small onClick={onClose}><IX /></IconButton>
      </header>

      <PillField
        label={t('email.toLabel')}
        entries={to}
        onChange={setTo}
        placeholder={t('email.toPlaceholder')}
        autocompletePool={pool}
      />
      {showCc || cc.length > 0 ? (
        <PillField
          label={t('email.ccLabel')}
          entries={cc}
          onChange={setCc}
          placeholder={t('common.optional')}
          autocompletePool={pool}
        />
      ) : (
        <div className="nx-email__cc">
          <button type="button" className="nx-btn nx-btn--sm" onClick={() => setShowCc(true)}>{t('email.addCc')}</button>
        </div>
      )}
      <label className="nx-email__row">
        <span className="nx-email__label">{t('email.subjectLabel')}</span>
        <input
          type="text"
          value={subject}
          onChange={(e) => setSubject(e.target.value)}
          placeholder={t('email.subjectPlaceholder')}
          className="nx-email__subject"
        />
      </label>

      <textarea
        value={body}
        onChange={(e) => setBody(e.target.value)}
        placeholder={t('email.writeMessagePh')}
        aria-label={t('email.writeMessagePh')}
        className="nx-email__text nx-scroll"
        autoFocus
      />

      {attachments.length > 0 && (
        <div className="nx-email__files">
          {attachments.map((a) => (
            <div key={a.localId} className="nx-email__file" data-state={a.state}>
              {a.state === 'uploading' ? <Spinner /> : a.state === 'error' ? <IAlert aria-hidden /> : <IClip aria-hidden />}
              <span className="nx-person__text">
                <b>{a.filename}</b>
                <span>
                  {a.mimeType} · {bytes(a.sizeBytes)}
                  {a.state === 'uploading' && ` · ${t('email.uploading')}`}
                  {a.state === 'error' && ` · ${a.error ?? t('email.uploadFailed')}`}
                </span>
              </span>
              <IconButton small label={t('email.remove', { name: a.filename })} onClick={() => removeAttachment(a.localId)}><IX /></IconButton>
            </div>
          ))}
        </div>
      )}

      {error && <p className="nx-form__error nx-email__error" role="alert">{error}</p>}

      <footer className="nx-email__foot">
        <input ref={fileInputRef} type="file" multiple onChange={onFilePick} hidden />
        <button
          type="button"
          className="nx-btn nx-btn--outline"
          onClick={() => fileInputRef.current?.click()}
          disabled={sending}
          title={t('email.attachFile')}
        ><IClip />{t('email.attach')}</button>
        <span className="nx-email__from">
          {from === null
            ? t('mail.offTitle')
            : from && <>{t('email.fromLabel')} <span className="nx-mono">{from}</span></>}
        </span>
        <button type="button" className="nx-btn" onClick={onClose} disabled={sending}>{t('common.cancel')}</button>
        <button type="button" className="nx-btn nx-btn--primary" onClick={() => void submit()} disabled={sending || from === null} aria-busy={sending || undefined}>
          {sending && <Spinner />}{sending ? t('email.sending') : t('email.send')}
        </button>
      </footer>
    </div>
  )
}
