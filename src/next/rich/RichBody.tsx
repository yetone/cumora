import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import hljs from 'highlight.js/lib/common'
import Markdown, { type Components, type Options } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkBreaks from 'remark-breaks'
import { remarkCumora } from './remarkCumora'
import type { Message, Participant } from '@/types'
import { MermaidBlock } from './MermaidBlock'
import { SkypeEmoji } from '@/components/SkypeEmoji'
import { TwEmoji } from '@/components/TwEmoji'
import { parseBody, parseBlocks } from '@/lib/utils'
import { Avatar } from '../ui/Avatar'
import { IAlert, IBoard, ICalendar, IChevronRight, IFile } from '../ui/icons'
import { useParticipants } from '@/stores/participants'
import { useApp } from '@/stores/app'
import { useMe } from '@/stores/auth'
import { useMessages } from '@/stores/messages'
import { DocumentLink } from './DocumentLink'
import { BoardLink } from './BoardLink'
import { CardLink } from './CardLink'
import { CalendarLink } from './CalendarLink'
import { useResolvedDocumentId, useResolvedBoardId, useResolvedCardId, useResolvedCalendarId } from '@/lib/useArtifactId'
import { useDocuments } from '@/stores/documents'
import { useBoards } from '@/stores/boards'
import { useCalendar } from '@/stores/calendar'
import { useLocale, useT, type Locale } from '@/lib/i18n'
import { relative } from '../format'
import './rich.css'

function MentionChip({ id }: { id: string }) {
  const t = useT()
  const byId = useParticipants((s) => s.byId)
  const openAgentInfo = useApp((s) => s.openAgentInfo)
  const meId = useMe()
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null)
  const ref = useRef<HTMLSpanElement | null>(null)

  if (id === 'all') {
    return (
      <span className="nx-mention" data-mention="all">
        <img src="/everyone.png" alt="" className="nx-mention__face" />
        <span className="nx-mention__label">{t('msgview.atAll')}</span>
      </span>
    )
  }

  const p = byId[id]
  // An unknown id stays plain text, so a typo never reads as a real person.
  if (!p) return <span className="nx-md__muted">@{id}</span>

  const isMe = p.id === meId
  const label = isMe ? t('common.you') : p.name

  const enter = () => {
    if (!ref.current) return
    const r = ref.current.getBoundingClientRect()
    setHoverPos({ x: r.left + r.width / 2, y: r.bottom + 6 })
  }
  const leave = () => setHoverPos(null)
  const click = () => { if (!isMe) openAgentInfo(p.id) }

  return (
    <>
      <span
        ref={ref}
        onMouseEnter={enter}
        onMouseLeave={leave}
        onClick={click}
        className="nx-mention"
        data-mention={p.kind === 'agent' ? 'agent' : 'human'}
        data-mention-id={p.id}
        data-self={isMe || undefined}
      >
        <Avatar p={p} size={16} />
        <span className="nx-mention__label">@{label}</span>
      </span>
      {hoverPos && createPortal(
        <MentionCard p={p} x={hoverPos.x} y={hoverPos.y} />,
        document.body,
      )}
    </>
  )
}

/** The card a mention shows on hover, portalled so no scroller clips it. */
function MentionCard({ p, x, y }: { p: Participant; x: number; y: number }) {
  const t = useT()
  const ref = useRef<HTMLDivElement | null>(null)
  const [adjusted, setAdjusted] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    if (!ref.current) return
    const r = ref.current.getBoundingClientRect()
    let left = x - r.width / 2
    let top = y
    const margin = 8
    if (left < margin) left = margin
    if (left + r.width > window.innerWidth - margin) left = window.innerWidth - r.width - margin
    if (top + r.height > window.innerHeight - margin) top = y - r.height - 18
    setAdjusted({ left, top })
  }, [x, y])
  const role = p.role || (p.kind === 'human' ? t('mobchat.humanTeammate') : t('common.agent'))
  return (
    <div
      ref={ref}
      className="nx-hovercard nx-hovercard--person"
      style={{ left: adjusted?.left ?? x, top: adjusted?.top ?? y, visibility: adjusted ? 'visible' : 'hidden' }}
    >
      <Avatar p={p} size={40} />
      <div className="nx-hovercard__text">
        <b>{p.name}</b>
        <span>{role}</span>
        {p.bio && <p>{p.bio}</p>}
      </div>
    </div>
  )
}

/** A fenced code block: the language, a copy button and the highlighted code. */
export function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const t = useT()
  const [copied, setCopied] = useState(false)
  const onCopy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1400)
    }).catch(() => { /* clipboard denied */ })
  }
  // An unknown language is auto-detected, so an unannotated fence still gets colour.
  const html = useMemo(() => {
    try {
      if (lang && hljs.getLanguage(lang)) {
        return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value
      }
      return hljs.highlightAuto(code).value
    } catch {
      const div = document.createElement('div')
      div.textContent = code
      return div.innerHTML
    }
  }, [code, lang])

  return (
    <div className="nx-code">
      <div className="nx-code__bar">
        <span className="nx-mono">{lang || 'text'}</span>
        <button type="button" onClick={onCopy} className="nx-code__copy" data-done={copied || undefined}>
          {copied ? t('msgview.codeCopied') : t('msgview.copyCode')}
        </button>
      </div>
      <pre className="nx-code__pre">
        {/* biome-ignore lint/security/noDangerouslySetInnerHtml: `html` is
            highlight.js output over the message's own code text — hljs
            HTML-escapes the source, and the catch fallback escapes via
            textContent→innerHTML. No untrusted raw HTML reaches the DOM. */}
        <code dangerouslySetInnerHTML={{ __html: html }} />
      </pre>
    </div>
  )
}

// Read a string property off a custom mdast→hast node (set via remarkCumora's
// hProperties). Reading from node.properties is the reliable path across
// react-markdown's prop transforms.
function nodeProp(node: unknown, key: string): string {
  const v = (node as { properties?: Record<string, unknown> } | undefined)?.properties?.[key]
  if (typeof v === 'string') return v
  if (Array.isArray(v)) return v.join(' ')
  return v == null ? '' : String(v)
}

// Raw text of a code node — prefer the mdast/hast children values; fall back to
// the rendered children. Used to decide inline vs block and to feed CodeBlock.
function codeText(node: unknown, children: ReactNode): string {
  const kids = (node as { children?: Array<{ value?: string }> } | undefined)?.children
  if (kids && kids.length) {
    const joined = kids.map((c) => c.value ?? '').join('')
    if (joined) return joined
  }
  return Array.isArray(children) ? children.join('') : String(children ?? '')
}

/** A backtick-wrapped value that is exactly an artifact id renders as the
 *  matching artifact link (which resolves git-style short ids) instead of a
 *  plain code chip — preserving the pre-react-markdown behavior where
 *  `` `doc_…` `` / `` `ce-…` `` were clickable. */
function artifactLinkForCode(value: string): ReactNode | null {
  const v = value.trim()
  if (/^doc_[A-Za-z0-9]+$/.test(v)) return <DocumentLink id={v} />
  if (/^board-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(v)) return <BoardLink id={v} />
  if (/^card-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*$/.test(v)) return <CardLink id={v} />
  if (/^ce-[A-Za-z0-9-]+$/.test(v)) return <CalendarLink id={v} />
  return null
}

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The Cumora look for every Markdown element — standard grammar styled to
 *  match the app's paper-toned palette + chat-tight spacing, plus the custom
 *  elements remarkCumora emits (mentions, artifact cards, Twemoji, Skype). */
// The current conversation, provided by RichBody so an inline `#N` chip knows
// which conversation's `sequence` numbers to resolve against.
const ConversationIdContext = createContext<string | null>(null)

/** `#N` — a per-conversation message-sequence reference. Clickable: scrolls to
 *  the referenced message via useApp.jumpToMessage. Hover: shows a small peek
 *  card (author + body preview). If the conversation context is missing OR the
 *  message hasn't been loaded yet, falls back to plain `#N` text so the
 *  reference is never silently dropped. */
function MessageRefChip({ n }: { n: number }) {
  const t = useT()
  const convoId = useContext(ConversationIdContext)
  const target = useMessages((s) => {
    if (!convoId) return null
    const list = s.byConvo[convoId]
    if (!list) return null
    for (const m of list) {
      if ((m as { sequence?: number }).sequence === n) return m
    }
    return null
  })
  const jumpToMessage = useApp((s) => s.jumpToMessage)
  const byId = useParticipants((s) => s.byId)
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null)
  const ref = useRef<HTMLSpanElement | null>(null)

  if (!target) return <span className="nx-md__muted">#{n}</span>

  const author = byId[target.authorId] ?? null
  const onClick = () => jumpToMessage(target.id)
  const enter = () => {
    if (!ref.current) return
    const r = ref.current.getBoundingClientRect()
    setHoverPos({ x: r.left + r.width / 2, y: r.bottom + 6 })
  }
  const leave = () => setHoverPos(null)

  return (
    <>
      <span
        ref={ref}
        onClick={onClick}
        onMouseEnter={enter}
        onMouseLeave={leave}
        className="nx-mention nx-mention--ref"
        data-mention="ref"
        title={t('msgview.jumpToRef', { n })}
        role="link"
      >
        <span className="nx-mention__label">#{n}</span>
      </span>
      {hoverPos && createPortal(
        <MessagePeekCard msg={target} author={author} x={hoverPos.x} y={hoverPos.y} />,
        document.body,
      )}
    </>
  )
}

/** The card a `#N` reference shows on hover: who wrote it and how it starts. */
function MessagePeekCard(
  { msg, author, x, y }: { msg: Message; author: Participant | null; x: number; y: number },
) {
  const t = useT()
  const W = 320
  const left = Math.max(8, Math.min(window.innerWidth - W - 8, x - W / 2))
  const top = y + 8
  const bodyPreview = (msg.body ?? '').replace(/\n/g, ' ').slice(0, 220)
  return (
    <div role="tooltip" className="nx-hovercard nx-hovercard--peek" style={{ left, top, width: W }}>
      <div className="nx-hovercard__who">
        {author ? <Avatar p={author} size={20} /> : null}
        <b>{author?.name ?? msg.authorId}</b>
        {author?.role ? <span>{author.role}</span> : null}
      </div>
      <p className="nx-hovercard__body">
        {bodyPreview || <span className="nx-md__muted">{t('msgview.noText')}</span>}
      </p>
    </div>
  )
}

const cumoraMarkdownComponents = {
  // ── Cumora custom inline tokens (emitted by remarkCumora) ──
  cmention: ({ node }: any) => <MentionChip id={nodeProp(node, 'cid')} />,
  cmsgref: ({ node }: any) => <MessageRefChip n={Number(nodeProp(node, 'cn')) || 0} />,
  cartifact: ({ node }: any) => {
    const id = nodeProp(node, 'cid')
    switch (nodeProp(node, 'ckind')) {
      case 'document': return <DocumentLink id={id} />
      case 'board': return <BoardLink id={id} />
      case 'card': return <CardLink id={id} />
      case 'calendar': return <CalendarLink id={id} />
      default: return <>{id}</>
    }
  },
  cemoji: ({ node }: any) => <TwEmoji emoji={nodeProp(node, 'cchar')} size={18} />,
  cskype: ({ node }: any) => <SkypeEmoji name={nodeProp(node, 'cname')} size={20} />,

  p: ({ children }: any) => <p>{children}</p>,
  h1: ({ children }: any) => <h1>{children}</h1>,
  h2: ({ children }: any) => <h2>{children}</h2>,
  h3: ({ children }: any) => <h3>{children}</h3>,
  h4: ({ children }: any) => <h4>{children}</h4>,
  h5: ({ children }: any) => <h5>{children}</h5>,
  h6: ({ children }: any) => <h6>{children}</h6>,
  ul: ({ children }: any) => <ul>{children}</ul>,
  ol: ({ children }: any) => <ol>{children}</ol>,
  li: ({ children }: any) => <li>{children}</li>,
  blockquote: ({ children }: any) => <blockquote>{children}</blockquote>,
  hr: () => <hr />,
  a: ({ href, children }: any) => <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>,
  strong: ({ children }: any) => <strong>{children}</strong>,
  // An image arrives without its size: a fixed box keeps the row's height
  // stable from the first paint inside the virtualized list.
  img: ({ src, alt }: any) => (
    src ? (
      <span className="nx-md__img">
        <img src={src} alt={alt ?? ''} loading="lazy" decoding="async" draggable={false} />
      </span>
    ) : null
  ),
  em: ({ children }: any) => <em>{children}</em>,
  del: ({ children }: any) => <del>{children}</del>,
  input: ({ checked }: any) => <input type="checkbox" checked={!!checked} readOnly />,

  table: ({ children }: any) => <div className="nx-md__table"><table>{children}</table></div>,
  th: ({ children, style }: any) => <th style={{ textAlign: style?.textAlign ?? 'left' }}>{children}</th>,
  td: ({ children, style }: any) => <td style={{ textAlign: style?.textAlign ?? 'left' }}>{children}</td>,

  pre: ({ children }: any) => <>{children}</>,
  code: ({ className, children, node }: any) => {
    const lang = /language-([\w-]+)/.exec(className || '')?.[1] ?? ''
    const raw = codeText(node, children)
    if (lang || raw.includes('\n')) {
      const code = raw.replace(/\n$/, '')
      // An unparseable ```mermaid fence falls back to its source.
      if (lang === 'mermaid') {
        return <MermaidBlock code={code} fallback={<CodeBlock lang={lang} code={code} />} />
      }
      return <CodeBlock lang={lang} code={code} />
    }
    const artifact = artifactLinkForCode(raw)
    if (artifact) return artifact
    return <code className="nx-md__code">{children}</code>
  },
} as Components
/* eslint-enable @typescript-eslint/no-explicit-any */

const REMARK_PLUGINS: Options['remarkPlugins'] = [[remarkGfm, { singleTilde: false }], remarkBreaks, remarkCumora]

/** Renders a message body as Markdown — full CommonMark + GFM via react-markdown,
 *  plus Cumora's own tokens (mentions / artifacts / emoji) — all styled to the
 *  app's look (see cumoraMarkdownComponents). `skipHtml` drops any raw HTML in
 *  agent/user content so messages can't inject markup. */
export function RichBody({ body, conversationId }: { body: string; conversationId?: string | null }) {
  return (
    <ConversationIdContext.Provider value={conversationId ?? null}>
      <div className="nx-md">
        <Markdown remarkPlugins={REMARK_PLUGINS} components={cumoraMarkdownComponents} skipHtml>
          {body}
        </Markdown>
      </div>
    </ConversationIdContext.Provider>
  )
}

export type ArtifactRef = { type: 'document' | 'board' | 'card' | 'calendar'; id: string }

export function artifactKey(ref: ArtifactRef): string {
  return `${ref.type}:${ref.id}`
}

function addArtifactRef(out: Map<string, ArtifactRef>, ref: ArtifactRef) {
  out.set(artifactKey(ref), ref)
}

function artifactRefsFromBody(body: string): ArtifactRef[] {
  const out = new Map<string, ArtifactRef>()
  for (const block of parseBlocks(body)) {
    if (block.kind !== 'prose') continue
    for (const token of parseBody(block.text)) {
      if (token.kind === 'document' || token.kind === 'board' || token.kind === 'card' || token.kind === 'calendar') {
        addArtifactRef(out, { type: token.kind, id: token.id })
      }
    }
  }
  return Array.from(out.values())
}

function artifactRefsFromPlainText(text: string): ArtifactRef[] {
  const out = new Map<string, ArtifactRef>()
  const re = /\b(doc_[A-Za-z0-9]+|board-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*|card-[A-Za-z0-9]+(?:-[A-Za-z0-9]+)*|ce-[A-Za-z0-9-]+)\b/g
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    const id = m[0]
    if (id.startsWith('doc_')) addArtifactRef(out, { type: 'document', id })
    else if (id.startsWith('board-')) addArtifactRef(out, { type: 'board', id })
    else if (id.startsWith('card-')) addArtifactRef(out, { type: 'card', id })
    else if (id.startsWith('ce-')) addArtifactRef(out, { type: 'calendar', id })
  }
  return Array.from(out.values())
}

export function artifactRefsForMessage(msg: Message): ArtifactRef[] {
  const out = new Map<string, ArtifactRef>()
  for (const ref of artifactRefsFromBody(msg.body)) addArtifactRef(out, ref)
  if (msg.tool) {
    for (const ref of artifactRefsFromPlainText(`${msg.tool.arg}\n${msg.tool.detail}`)) addArtifactRef(out, ref)
  }
  return Array.from(out.values())
}

/** "5 minutes ago" within a day, else the date, in the viewer's language. */
function timeAgo(iso: string, locale: Locale): string {
  const then = new Date(iso)
  if (Number.isNaN(then.getTime())) return ''
  return Date.now() - then.getTime() < 86_400_000 ? relative(then, locale) : then.toLocaleDateString(locale)
}

/** The frame every artifact card shares: a glyph, the title, the kind and id,
 *  the details, and the action. */
function ArtifactCard({ label, onOpen, glyph, kind, id, title, meta, action }: {
  label: string
  onOpen: () => void
  glyph: ReactNode
  kind: string
  id: string
  title: string
  meta: ReactNode[]
  action: string
}) {
  const details = meta.filter(Boolean)
  return (
    <button type="button" onClick={onOpen} className="nx-artifact" aria-label={label}>
      <span className="nx-artifact__glyph" aria-hidden>{glyph}</span>
      <span className="nx-artifact__text">
        <span className="nx-artifact__title">{title}</span>
        <span className="nx-artifact__meta"><span>{kind}</span><span className="nx-mono">{id}</span></span>
        {details.length > 0 && <span className="nx-artifact__meta">{details}</span>}
      </span>
      <span className="nx-artifact__go">{action}<IChevronRight aria-hidden /></span>
    </button>
  )
}

export function DocumentArtifactCard({ id: rawId, conversationId }: { id: string; conversationId: string }) {
  const t = useT()
  const locale = useLocale()
  const id = useResolvedDocumentId(rawId) // git-style short-id → full id
  const loaded = useDocuments((s) => s.loaded)
  const loadDocuments = useDocuments((s) => s.load)
  const doc = useDocuments((s) => s.list.find((d) => d.id === id) ?? null)
  const byId = useParticipants((s) => s.byId)
  const openDocumentPeek = useApp((s) => s.openDocumentPeek)

  useEffect(() => {
    if (!loaded) void loadDocuments()
  }, [loadDocuments, loaded])

  const title = doc?.title?.trim() || (loaded ? t('docs.unavailable') : t('docs.opening'))
  const author = doc ? byId[doc.createdBy]?.name ?? doc.createdBy : null
  const updated = doc ? timeAgo(doc.updatedAt, locale) : null
  const isPinnedHere = doc?.conversationId === conversationId

  const open = () => openDocumentPeek(id)

  return (
    <ArtifactCard
      label={t('msgview.openDocument', { title })}
      onOpen={open}
      glyph={<IFile />}
      kind={t('msgview.cardDocument')}
      id={id}
      title={title}
      meta={[
        author && <span key="a">{author}</span>,
        updated && <span key="u">{t('msgview.updated', { when: updated })}</span>,
        isPinnedHere && <span key="h" className="nx-artifact__here">{t('chat.inThisConversation')}</span>,
      ]}
      action={t('common.open')}
    />
  )
}

export function BoardArtifactCard({ id: rawId }: { id: string }) {
  const t = useT()
  const locale = useLocale()
  const id = useResolvedBoardId(rawId) // git-style short-id → full id
  const loadList = useBoards((s) => s.loadList)
  const loadingList = useBoards((s) => s.loadingList)
  const list = useBoards((s) => s.list)
  const loadBoard = useBoards((s) => s.loadBoard)
  const loadingBoardId = useBoards((s) => s.loadingBoardId)
  const snapshot = useBoards((s) => s.snapshots[id])
  const openBoardPeek = useApp((s) => s.openBoardPeek)
  const summary = list.find((b) => b.id === id) ?? null
  const didRequestList = useRef(false)
  const requestedBoardId = useRef<string | null>(null)

  useEffect(() => {
    if (!summary && !loadingList && !didRequestList.current) {
      didRequestList.current = true
      void loadList().catch(() => { /* stale or missing board reference */ })
    }
  }, [loadList, loadingList, summary])

  useEffect(() => {
    if (!snapshot && loadingBoardId !== id && requestedBoardId.current !== id) {
      requestedBoardId.current = id
      void loadBoard(id).catch(() => { /* handled by unavailable card state */ })
    }
  }, [id, loadBoard, loadingBoardId, snapshot])

  const isBoardPending = !snapshot && (loadingBoardId === id || requestedBoardId.current !== id)
  const title = snapshot?.title?.trim() || summary?.title?.trim() || (isBoardPending ? t('docs.openingBoard') : t('peek.boardUnavailable'))
  const updated = snapshot?.updatedAt || summary?.updatedAt
  const columns = snapshot?.columns.length ?? null
  const cards = snapshot?.cards.length ?? null

  const open = () => openBoardPeek(id)

  return (
    <ArtifactCard
      label={t('msgview.openBoard', { title })}
      onOpen={open}
      glyph={<IBoard />}
      kind={t('msgview.cardKanban')}
      id={id}
      title={title}
      meta={[
        columns !== null && <span key="c">{t('msgview.columnCount', { n: columns })}</span>,
        cards !== null && <span key="n">{t('msgview.cardCount', { n: cards })}</span>,
        updated && <span key="u">{t('msgview.updated', { when: timeAgo(updated, locale) })}</span>,
      ]}
      action={t('common.open')}
    />
  )
}

export function CardArtifactCard({ id: rawId }: { id: string }) {
  const t = useT()
  const locale = useLocale()
  const id = useResolvedCardId(rawId) // git-style short-id → full id (best-effort for cards)
  const lookup = useBoards((s) => s.cardLookups[id])
  const loadingCardId = useBoards((s) => s.loadingCardId)
  const loadCard = useBoards((s) => s.loadCard)
  const openBoardPeek = useApp((s) => s.openBoardPeek)
  const byId = useParticipants((s) => s.byId)
  const [failed, setFailed] = useState(false)
  const didRequestCard = useRef(false)

  useEffect(() => {
    if (lookup || failed || loadingCardId === id || didRequestCard.current) return
    didRequestCard.current = true
    void loadCard(id).catch(() => setFailed(true))
  }, [failed, id, loadCard, loadingCardId, lookup])

  const card = lookup?.card ?? null
  const assignee = card?.assigneeId ? byId[card.assigneeId]?.name ?? card.assigneeId : null
  const title = card?.title.trim() || (failed ? t('boards.cardUnavailable') : t('boards.openingCard'))
  const updated = card?.updatedAt ? timeAgo(card.updatedAt, locale) : null
  const location = lookup ? `${lookup.board.title} -> ${lookup.column.title}` : id

  const open = () => {
    if (lookup) {
      openBoardPeek(lookup.board.id, id)
      return
    }
    void loadCard(id)
      .then((resolved) => openBoardPeek(resolved.board.id, id))
      .catch(() => setFailed(true))
  }

  return (
    <ArtifactCard
      label={t('msgview.openCard', { title })}
      onOpen={open}
      glyph={<IBoard />}
      kind={t('msgview.cardKanbanCard')}
      id={id}
      title={title}
      meta={[
        <span key="l">{location}</span>,
        assignee && <span key="a">{assignee}</span>,
        updated && <span key="u">{t('msgview.updated', { when: updated })}</span>,
      ]}
      action={t('common.peek')}
    />
  )
}

export function CalendarArtifactCard({ id: rawId }: { id: string }) {
  const t = useT()
  const id = useResolvedCalendarId(rawId) // git-style short-id → full event id
  const loadingEventId = useCalendar((s) => s.loadingEventId)
  const loadEvent = useCalendar((s) => s.loadEvent)
  const event = useCalendar((s) => s.events.find((e) => e.id === id) ?? null)
  const byId = useParticipants((s) => s.byId)
  const openCalendarEventPeek = useApp((s) => s.openCalendarEventPeek)
  const [failed, setFailed] = useState(false)
  const didRequestCalendar = useRef(false)

  useEffect(() => {
    if (!event && !failed && loadingEventId !== id && !didRequestCalendar.current) {
      didRequestCalendar.current = true
      void loadEvent(id).catch(() => setFailed(true))
    }
  }, [event, failed, id, loadEvent, loadingEventId])

  const title = event?.title?.trim() || (failed ? t('peek.eventUnavailable') : t('docs.openingEvent'))
  const assignee = event?.assigneeId ? byId[event.assigneeId]?.name ?? event.assigneeId : null
  const start = event ? new Date(event.startAt) : null
  const startLabel = start && Number.isFinite(start.getTime())
    ? `${start.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} - ${start.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
    : null

  return (
    <ArtifactCard
      label={t('msgview.openEvent', { title })}
      onOpen={() => openCalendarEventPeek(id)}
      glyph={start && Number.isFinite(start.getTime()) ? <span className="nx-artifact__day">{start.getDate()}</span> : <ICalendar />}
      kind={t('msgview.cardCalendar')}
      id={id}
      title={title}
      meta={[
        startLabel && <span key="s">{startLabel}</span>,
        event?.kind === 'agent_task' && assignee && <span key="a">{t('msgview.forAssignee', { name: assignee })}</span>,
        event?.status && <span key="st" className="nx-artifact__status">{event.status}</span>,
      ]}
      action={t('common.open')}
    />
  )
}

/** A centered system line (kind='system'): a provider notice, a calendar
 *  event that fired, or who joined, left, was removed or updated the group.
 *  Only `body` is read, so a whisper message fits too. */
export function SystemRow({ msg }: { msg: { body: string } }) {
  const t = useT()
  const byId = useParticipants((s) => s.byId)
  const openAgentInfo = useApp((s) => s.openAgentInfo)
  let payload: {
    kind?: string
    participantId?: string
    actorId?: string
    noticeKind?: string
    text?: string
    title?: string
    eventId?: string
  } = {}
  try { payload = JSON.parse(msg.body) }
  catch { return null }

  if (payload.kind === 'notice' && typeof payload.text === 'string') {
    return (
      <div className="nx-sys nx-sys--notice">
        <IAlert aria-hidden />
        <span>{payload.text}</span>
      </div>
    )
  }

  if (payload.kind === 'calendar_event') {
    const title = typeof payload.title === 'string' && payload.title.trim() ? payload.title.trim() : t('msgview.calendarEvent')
    return (
      <div className="nx-sys nx-sys--event">
        <ICalendar aria-hidden />
        <span>{t('msgview.calendarFired', { title })}</span>
        {typeof payload.eventId === 'string' && <CalendarLink id={payload.eventId} />}
      </div>
    )
  }

  const subjectId = payload.participantId
  if (!subjectId) return null
  const subject = byId[subjectId]
  // The row waits for the participant to load rather than show a raw id.
  if (!subject) return null
  const onClick = () => openAgentInfo(subject.id)
  const actor = payload.kind === 'kicked' && payload.actorId ? byId[payload.actorId] : null

  return (
    <div className="nx-sys">
      {payload.kind === 'kicked' && actor ? (
        <>
          <SystemActor p={actor} onClick={() => openAgentInfo(actor.id)} />
          <span>{t('msgview.removedActor')}</span>
          <SystemActor p={subject} onClick={onClick} />
          <span>{t('msgview.removedFromGroup')}</span>
        </>
      ) : (
        <>
          <SystemActor p={subject} onClick={onClick} />
          <span>— {payload.kind === 'joined' ? t('msgview.joinedGroup')
            : payload.kind === 'left' ? t('msgview.leftGroup')
            : t('msgview.updatedGroup')}</span>
        </>
      )}
    </div>
  )
}

/** A person in a system line; an agent opens its profile. */
function SystemActor({ p, onClick }: { p: Participant; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} disabled={p.kind !== 'agent'} className="nx-sys__who">
      <Avatar p={p} size={16} />
      {p.name}
    </button>
  )
}
