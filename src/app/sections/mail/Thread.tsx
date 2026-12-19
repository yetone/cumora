/**
 * One email thread: its mails as cards, oldest first, and a reply box that
 * answers the latest mail to everyone on it. The reply goes through the
 * conversation's message route, which the server sends as an email reply
 * (replyInEmailConversation).
 */
import { memo, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Virtuoso, type Components } from 'react-virtuoso'
import { api, ApiError } from '@/api/client'
import { useLocale, useT } from '@/lib/i18n'
import { useAuth } from '@/stores/auth'
import { useConversations } from '@/stores/conversations'
import { useMessages } from '@/stores/messages'
import { useParticipants } from '@/stores/participants'
import type { Conversation, EmailFields, Message } from '@/types'
import { bytes, dateTime } from '../../format'
import { haptic } from '../../haptics'
import { RichBody, SystemRow } from '../../rich/RichBody'
import { goBack, href, navigate } from '../../router'
import { ConfirmDialog } from '../../chat/RoomDialogs'
import { hiddenFromTranscript } from '../../chat/model'
import { Avatar } from '../../ui/Avatar'
import { IAlert, IChevronLeft, IClip, IExit, IMore } from '../../ui/icons'
import { IconButton, Menu, Spinner, useMenu } from '../../ui/primitives'
import { useMailAddress, useNameOf } from './address'
import { displayOf, parseMailbox, replyAudience, shownName } from './model'

type Translate = ReturnType<typeof useT>

const LIST = href({ section: 'mail' })

/** A face for an address no participant answers to: the first letter of
 *  what the screen calls it. */
export function Letter({ label, size }: { label: string; size: number }) {
  const initial = label.charAt(0).toUpperCase() || '?'
  return <span className="nx-room-glyph nx-mail__letter" style={{ width: size, height: size }} aria-hidden>{initial}</span>
}

function Recipients({ e }: { e: EmailFields }) {
  const t = useT()
  const nameOf = useNameOf()
  const names = (list: string[]) => list.map((raw) => shownName(raw, nameOf)).join(', ')
  return (
    <div className="nx-mail__to">
      {e.to.length > 0 && <span title={e.to.join(', ')}>{t('email.toLabel')} {names(e.to)}</span>}
      {e.cc.length > 0 && <span title={e.cc.join(', ')}>{t('email.ccLabel')} {names(e.cc)}</span>}
    </div>
  )
}

/** Where an outgoing mail stands. A received or sent mail says nothing. */
function Delivery({ e }: { e: EmailFields }) {
  const t = useT()
  const locale = useLocale()
  if (e.direction !== 'out') return null
  if (e.transportStatus === 'sending' || e.transportStatus === 'queued') {
    return <p className="nx-mail__state" aria-busy="true"><Spinner />{t('email.sending')}</p>
  }
  if (e.transportStatus !== 'failed') return null
  return (
    <div className="nx-mail__state" data-tone="error" role="status">
      <IAlert aria-hidden />
      <span>
        <b>{t('mail.notSent')}</b>
        {e.transportError && <span className="nx-mono"> {e.transportError}</span>}
        {e.nextRetryAt
          ? <span> {t('mail.retryAt', { time: dateTime(e.nextRetryAt, locale) })}</span>
          : e.nextRetryAt === null && <span> {t('mail.retryStopped')}</span>}
      </span>
    </div>
  )
}

/** The sanitized original in a document of its own. The sandbox runs no
 *  script and the server sanitized the HTML (sanitizeEmailHtml); the policy
 *  repeats the one the server sends with it, which a srcdoc frame would not
 *  get. Links open in a new tab. */
function framed(html: string): string {
  return '<!doctype html><html><head><meta charset="utf-8">'
    + '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; img-src https: data:; style-src \'unsafe-inline\'; font-src https: data:">'
    + '<meta name="referrer" content="no-referrer">'
    + '<base target="_blank"><style>'
    + 'html,body{margin:0}body{padding:12px;font:14px/1.5 -apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,sans-serif;color:#1f2328;background:#fff;overflow-wrap:anywhere}'
    + 'img,table{max-width:100%!important;height:auto}'
    + `</style></head><body>${html}</body></html>`
}

function Original({ id }: { id: string }) {
  const t = useT()
  const [html, setHtml] = useState<string | undefined>(undefined)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    api.fetchEmailHtml(id).then((h) => { if (live) setHtml(h ?? '') }, () => { if (live) setFailed(true) })
    return () => { live = false }
  }, [id])
  if (failed) return <p className="nx-mail__state" data-tone="error" role="alert"><IAlert aria-hidden />{t('mail.originalFailed')}</p>
  if (html === undefined) return <p className="nx-mail__state" aria-busy="true"><Spinner />{t('mail.originalLoading')}</p>
  return (
    <iframe
      className="nx-mail__frame"
      sandbox="allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      srcDoc={framed(html)}
      title={t('mail.originalTitle')}
    />
  )
}

function Attachments({ list }: { list: NonNullable<EmailFields['attachments']> }) {
  const t = useT()
  return (
    <ul className="nx-mail__files">
      {list.map((a) => (
        <li key={a.id} className="nx-mail__file">
          <IClip aria-hidden />
          {a.url
            ? <a href={a.url} target="_blank" rel="noopener noreferrer" download={a.filename}>{a.filename}</a>
            : <span>{a.filename}</span>}
          <span className="nx-mono">{a.truncated ? t('mail.tooLarge') : bytes(a.sizeBytes)}</span>
        </li>
      ))}
    </ul>
  )
}

/** The sender as the server vouches for them. A mail the server could not
 *  tie to a member is authored by `external:<address>`: its name is whatever
 *  the sender wrote, so it carries the address and the External mark, and no
 *  member's face. */
function Sender({ m }: { m: Message }) {
  const t = useT()
  const member = useParticipants((s) => s.byId[m.authorId])
  const from = m.email ? parseMailbox(m.email.from) : null
  const external = m.authorId.startsWith('external:')
  const label = (!external && member?.name) || (from ? displayOf(from) : m.authorId)
  return (
    <>
      {member && !external ? <Avatar p={member} size={32} /> : <Letter label={label} size={32} />}
      <span className="nx-mail__from">
        <b>{label}</b>
        {from && from.addr !== label && <span className="nx-mono" title={from.addr}>{from.addr}</span>}
        {external && <span className="nx-chip">{t('mail.external')}</span>}
      </span>
    </>
  )
}

const MailCard = memo(function MailCard({ m }: { m: Message }) {
  const t = useT()
  const locale = useLocale()
  const [original, setOriginal] = useState(false)
  const e = m.email
  const at = m.createdAt ?? ''
  return (
    <article className="nx-mail__card" aria-label={e?.subject || t('mail.noSubject')}>
      <header className="nx-mail__head">
        <Sender m={m} />
        <time className="nx-mail__time nx-mono" dateTime={at}>{dateTime(at, locale)}</time>
      </header>
      {e && <Recipients e={e} />}
      {e && <Delivery e={e} />}
      <div className="nx-mail__body">
        {original ? <Original id={m.id} /> : <RichBody body={m.body} conversationId={m.conversationId} />}
      </div>
      {e?.attachments && e.attachments.length > 0 && <Attachments list={e.attachments} />}
      {e?.hasHtml && (
        <button type="button" className="nx-btn nx-btn--outline nx-btn--sm nx-mail__toggle" aria-pressed={original} onClick={() => setOriginal((v) => !v)}>
          {original ? t('mail.showText') : t('mail.showOriginal')}
        </button>
      )}
    </article>
  )
})

const Row = memo(function Row({ m }: { m: Message }) {
  if (m.kind === 'system') return <div className="nx-line"><SystemRow msg={m} /></div>
  return <div className="nx-mail__item"><MailCard m={m} /></div>
})

interface EdgeContext { older: boolean; loadingOlder: boolean; onOlder: () => void; t: Translate }

const EDGES: Components<Message, EdgeContext> = {
  Header: ({ context }) => (context.older
    ? (
      <div className="nx-mail__older">
        <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" disabled={context.loadingOlder} aria-busy={context.loadingOlder || undefined} onClick={context.onOlder}>
          {context.loadingOlder && <Spinner />}{context.t('mail.earlier')}
        </button>
      </div>
    )
    : <div className="nx-mail__edge" />),
  Footer: () => <div className="nx-mail__edge" />,
}

/** Unsent replies, per thread, while the app runs. */
const drafts = new Map<string, string>()

function ReplyBox({ c, latest }: { c: Conversation; latest: EmailFields | undefined }) {
  const t = useT()
  const address = useMailAddress()
  const nameOf = useNameOf()
  const signIn = useAuth((s) => s.user?.email ?? null)
  const [text, setText] = useState(() => drafts.get(c.id) ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const audience = useMemo(() => {
    if (!latest) return []
    return replyAudience(latest, [address, signIn].filter((x): x is string => !!x))
  }, [latest, address, signIn])
  const write = (v: string) => {
    setText(v)
    if (v) drafts.set(c.id, v)
    else drafts.delete(c.id)
  }
  const sent = () => {
    haptic('sent')
    write('')
    void useMessages.getState().reloadConversation(c.id)
  }
  const send = async () => {
    const body = text.trim()
    if (!body || busy) return
    setBusy(true)
    setError(null)
    try {
      await api.sendMessage(c.id, body)
      sent()
    } catch (e) {
      // A 502 that names the saved reply means the provider refused it; the
      // retry worker sends it again, so sending it from here would mail twice.
      // A 502 without one came from a proxy, and nothing was saved.
      if (e instanceof ApiError && e.status === 502 && typeof (e.body as { id?: unknown } | undefined)?.id === 'string') sent()
      else {
        haptic('error')
        setError(e instanceof Error ? e.message : String(e))
      }
    } finally {
      setBusy(false)
    }
  }
  const to = audience.map((p) => shownName(p.addr, nameOf)).join(', ')
  return (
    <form className="nx-mail__reply" onSubmit={(e) => { e.preventDefault(); void send() }}>
      {to && <p className="nx-mail__reply-to">{t('mail.replyTo', { names: to })}</p>}
      {error && <p className="nx-form__error" role="alert">{error}</p>}
      <div className="nx-mail__reply-row">
        <textarea
          value={text}
          onChange={(e) => write(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void send() }
          }}
          placeholder={t('mail.replyPlaceholder')}
          aria-label={t('mail.replyPlaceholder')}
          rows={3}
          className="nx-mail__reply-text nx-scroll"
        />
        <button type="submit" className="nx-btn nx-btn--primary" disabled={busy || !text.trim()} aria-busy={busy || undefined}>
          {busy && <Spinner />}{busy ? t('email.sending') : t('email.send')}
        </button>
      </div>
    </form>
  )
}

function Bar({ phone, children }: { phone: boolean; children?: ReactNode }) {
  const t = useT()
  return (
    <header className="nx-mail__bar">
      {phone && <IconButton label={t('mail.back')} onClick={() => goBack(LIST)}><IChevronLeft /></IconButton>}
      {children}
    </header>
  )
}

function ThreadMenu({ c }: { c: Conversation }) {
  const t = useT()
  const menu = useMenu()
  const [leaving, setLeaving] = useState(false)
  return (
    <>
      <IconButton label={t('msg.more')} aria-haspopup="menu" onClick={(e) => menu.toggleFrom(e.currentTarget, 'end')}><IMore /></IconButton>
      <Menu
        open={menu.open}
        anchor={menu.anchor}
        onClose={menu.close}
        entries={[{ key: 'leave', label: t('chats.leave'), icon: <IExit />, danger: true, onSelect: () => setLeaving(true) }]}
      />
      <ConfirmDialog
        open={leaving}
        title={t('convo.leaveTitle', { title: c.title })}
        body={t('chats.leaveWarning')}
        action={t('chats.leave')}
        busyLabel={t('convo.leaving')}
        onClose={() => setLeaving(false)}
        onConfirm={async () => {
          await api.leaveConversation(c.id)
          await useConversations.getState().reload()
          navigate(LIST, { replace: true })
        }}
      />
    </>
  )
}

export function Thread({ c, phone }: { c: Conversation; phone: boolean }) {
  const t = useT()
  const messages = useMessages((s) => s.byConvo[c.id])
  const loaded = useMessages((s) => s.loaded.has(c.id))
  const error = useMessages((s) => s.errors[c.id])
  const older = useMessages((s) => s.hasMoreOlder[c.id] ?? false)
  const loadingOlder = useMessages((s) => s.loadingOlder.has(c.id))
  // A reconnect keeps only the selected chat loaded (stores/messages), and a
  // Mail thread is never selected, so it loads again whenever it is not.
  useEffect(() => {
    if (!loaded) void useMessages.getState().loadConversation(c.id)
  }, [c.id, loaded])

  const rows = useMemo(() => (messages ?? []).filter((m) => !hiddenFromTranscript(m) && (m.kind === 'email' || m.kind === 'system')), [messages])
  const latest = useMemo(() => [...rows].reverse().find((m) => m.email)?.email, [rows])
  const count = rows.filter((m) => m.kind === 'email').length

  // The retry worker publishes nothing and picks a due mail up on its next
  // pass, so a failed mail on screen is read again from just after its retry
  // time until it changes: sent, failed again with a later time, or given up.
  const retryAt = useMemo(() => {
    const times = rows.flatMap((m) => (m.email?.transportStatus === 'failed' && m.email.nextRetryAt ? [Date.parse(m.email.nextRetryAt)] : []))
    return times.length > 0 ? Math.min(...times) : null
  }, [rows])
  useEffect(() => {
    if (retryAt === null) return
    let timer = 0
    const reload = () => {
      void useMessages.getState().reloadConversation(c.id)
      timer = window.setTimeout(reload, 30_000)
    }
    timer = window.setTimeout(reload, Math.max(0, retryAt - Date.now()) + 5000)
    return () => window.clearTimeout(timer)
  }, [c.id, retryAt])

  let body: ReactNode
  if (error && !messages) {
    body = (
      <div className="nx-empty nx-mail__fill" role="alert">
        <b>{t('mail.threadFailed')}</b>
        <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={() => void useMessages.getState().retryLoad(c.id)}>{t('common.tryAgain')}</button>
      </div>
    )
  } else if (!messages) {
    body = <div className="nx-empty nx-mail__fill" aria-busy="true"><Spinner large />{t('mail.threadLoading')}</div>
  } else {
    body = (
      <Virtuoso
        key={c.id}
        className="nx-mail__scroller nx-scroll"
        data={rows}
        initialTopMostItemIndex={{ index: 'LAST', align: 'start' }}
        followOutput={(atBottom) => (atBottom ? 'smooth' : false)}
        increaseViewportBy={{ top: 600, bottom: 600 }}
        computeItemKey={(_, m) => m.id}
        components={EDGES}
        context={{ older, loadingOlder, onOlder: () => void useMessages.getState().loadOlder(c.id), t }}
        itemContent={(_, m) => <Row m={m} />}
      />
    )
  }

  return (
    <section className="nx-mail__room" data-phone={phone || undefined} aria-label={c.title || t('mail.noSubject')}>
      <Bar phone={phone}>
        <span className="nx-mail__title">
          <b>{c.title || t('mail.noSubject')}</b>
          <span>{t(count === 1 ? 'mail.countOne' : 'mail.count', { n: count })}</span>
        </span>
        <ThreadMenu c={c} />
      </Bar>
      <div className="nx-mail__thread">{body}</div>
      {messages && <ReplyBox c={c} latest={latest} />}
    </section>
  )
}

/** The thread slot's states before a thread shows: loading, nothing picked
 *  on a desktop, and a thread that is gone. */
export function ThreadState({ kind, phone }: { kind: 'loading' | 'pick' | 'gone'; phone: boolean }) {
  const t = useT()
  if (kind === 'loading') {
    return (
      <section className="nx-mail__room" data-phone={phone || undefined}>
        <Bar phone={phone} />
        <div className="nx-empty nx-mail__fill" aria-busy="true"><Spinner large />{t('mail.loading')}</div>
      </section>
    )
  }
  if (kind === 'pick') {
    return (
      <section className="nx-mail__room">
        <div className="nx-empty nx-mail__fill"><b>{t('mail.pickTitle')}</b>{t('mail.pickBody')}</div>
      </section>
    )
  }
  return (
    <section className="nx-mail__room" data-phone={phone || undefined}>
      <Bar phone={phone} />
      <div className="nx-empty nx-mail__fill" role="alert">
        <b>{t('mail.goneTitle')}</b>
        {t('mail.goneBody')}
        <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={() => (phone ? goBack(LIST) : navigate(LIST, { replace: true }))}>
          {t('mail.showList')}
        </button>
      </div>
    </section>
  )
}
