import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import hljs from 'highlight.js/lib/common'
import Markdown, { type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import remarkBreaks from 'remark-breaks'
import { remarkCumora } from '@/lib/remarkCumora'
import type { Message, Participant } from '@/types'
import { Avatar } from './Avatar'
import { MermaidBlock } from './MermaidBlock'
import { SkypeEmoji } from './SkypeEmoji'
import { TwEmoji } from './TwEmoji'
import { cn, parseBody, parseBlocks } from '@/lib/utils'
import { IBoard, ICalendar, IFile } from './icons'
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
import { relative } from '@/next/format'

function MentionChip({ id }: { id: string }) {
  const t = useT()
  const byId = useParticipants((s) => s.byId)
  const openAgentInfo = useApp((s) => s.openAgentInfo)
  const meId = useMe()
  const [hoverPos, setHoverPos] = useState<{ x: number; y: number } | null>(null)
  const ref = useRef<HTMLSpanElement | null>(null)

  // `@all` is a broadcast token — no participant to resolve. Renders as a
  // coral chip with the shared community portrait inline, so it visually
  // matches participant mention chips (avatar + label) while still reading
  // as "addressed to the whole room".
  if (id === 'all') {
    return (
      <span
        className="inline-flex items-center justify-center gap-1 px-1.5 py-0.5 rounded-full font-semibold text-coral-deep bg-coral-soft"
        style={{ verticalAlign: '-0.15em' }}
      >
        <img src="/everyone.png" alt="" className="w-4 h-4 rounded-full object-cover" />
        <span style={{ lineHeight: '16px' }}>{t('msgview.atAll')}</span>
      </span>
    )
  }

  const p = byId[id]
  // Unknown reference — render as plain `@id` without chip styling, so
  // typos don't get fake-validated. Never resolves the id to a guessed name.
  if (!p) return <span className="text-ink-500">@{id}</span>

  const isMe = p.id === meId
  const isAgent = p.kind === 'agent'
  const label = isMe ? 'you' : p.name

  const enter = () => {
    if (!ref.current) return
    const r = ref.current.getBoundingClientRect()
    setHoverPos({ x: r.left + r.width / 2, y: r.bottom + 6 })
  }
  const leave = () => setHoverPos(null)
  // Open the profile for any participant — humans now have profile cards too
  // (their auth email is the most useful new piece). Self-mentions still
  // skip — clicking your own @you mention shouldn't open your own profile.
  const click = () => { if (!isMe) openAgentInfo(p.id) }

  return (
    <>
      <span
        ref={ref}
        onMouseEnter={enter}
        onMouseLeave={leave}
        onClick={click}
        className={cn(
          // Symmetric horizontal padding (avatar + text feel balanced in the
          // chip instead of the avatar grazing the left edge), 4px gap so
          // the @ sign reads as paired with the avatar. The chip is taller
          // than the 14px text line, so we pin its vertical-align with an em
          // offset to center it on the surrounding CJK glyphs. -0.15em was
          // measured against 14px/leading-1.55 CJK text (see RichInput, which
          // uses the same value): `baseline`/`middle` ride high, -0.25em (the
          // old value) sat visibly low. Keep this in sync with RichInput.
          'inline-flex items-center justify-center gap-1 px-1.5 py-0.5 rounded-full font-semibold cursor-pointer transition',
          isAgent ? 'text-skype-deep bg-sky2-50 hover:bg-sky2-100'
                  : 'text-coral-deep bg-coral-soft hover:brightness-95',
        )}
        style={{ verticalAlign: '-0.15em' }}
      >
        <Avatar p={p} size={16} ringColor="var(--cloud)" showStatus={false} />
        {/* Wrap the label in its own inline-flex box so the parent chip's
         *  \`items-center\` aligns the avatar's geometric center with the
         *  label's geometric center — not with the label's default line
         *  box, which positions glyphs LOWER than its midpoint because of
         *  the font's ascender/descender split. The inner flex re-centers
         *  the glyphs vertically within a 16-px tall slot that matches
         *  the avatar height. */}
        <span
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            height: 16,
            lineHeight: 1,
          }}
        >@{label}</span>
      </span>
      {hoverPos && createPortal(
        <MentionCard p={p} x={hoverPos.x} y={hoverPos.y} />,
        document.body,
      )}
    </>
  )
}

/** Elegant floating preview card shown on @mention hover. Renders via
 *  portal so it escapes scroll-container clipping. */
function MentionCard({ p, x, y }: { p: Participant; x: number; y: number }) {
  const t = useT()
  const ref = useRef<HTMLDivElement | null>(null)
  const [adjusted, setAdjusted] = useState<{ left: number; top: number } | null>(null)
  useLayoutEffect(() => {
    if (!ref.current) return
    const r = ref.current.getBoundingClientRect()
    // Center horizontally on the anchor; flip up if it would clip the bottom
    let left = x - r.width / 2
    let top = y
    const margin = 8
    if (left < margin) left = margin
    if (left + r.width > window.innerWidth - margin) left = window.innerWidth - r.width - margin
    if (top + r.height > window.innerHeight - margin) top = y - r.height - 18  // flip above the anchor
    setAdjusted({ left, top })
  }, [x, y])
  const role = p.role || (p.kind === 'human' ? t('mobchat.humanTeammate') : t('common.agent'))
  return (
    <div
      ref={ref}
      className="fixed z-[60] animate-rise"
      style={{
        left: adjusted?.left ?? x,
        top: adjusted?.top ?? y,
        visibility: adjusted ? 'visible' : 'hidden',
        pointerEvents: 'none',
      }}
    >
      <div
        className="bg-cloud rounded-[14px] py-3 px-3.5 flex items-start gap-3 min-w-[240px] max-w-[300px]"
        style={{
          border: '1px solid var(--ink-100)',
          boxShadow: '0 12px 32px -10px rgba(10, 30, 60, 0.22), 0 6px 14px -6px rgba(10, 30, 60, 0.14)',
        }}
      >
        <Avatar p={p} size={44} ringColor="var(--cloud)" showStatus={false} />
        <div className="min-w-0 flex-1">
          <div className="font-semibold text-[14px] text-ink-900 truncate">{p.name}</div>
          <div className="text-[11.5px] font-display italic text-ink-500 truncate mb-1">{role}</div>
          {p.bio && (
            <div className="text-[11.5px] text-ink-500 leading-[1.45] line-clamp-3">{p.bio}</div>
          )}
        </div>
      </div>
    </div>
  )
}

/** Restrained, paper-toned code block matching Cumora's overall light
 *  palette. Token colors map onto the brand: keywords use --skype-deep,
 *  strings use --coral-deep, numbers --gold-deep, types --whisper-deep,
 *  comments italic --ink-300. Deliberately NOT a heavy dark card — sits
 *  inside the bubble as a calm inset instead. */
export function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const t = useT()
  const [copied, setCopied] = useState(false)
  const onCopy = () => {
    void navigator.clipboard?.writeText(code).then(() => {
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1400)
    }).catch(() => { /* ignore — clipboard denied */ })
  }
  // Tokenize with highlight.js. Common-lang build covers ts/js/py/go/rust/
  // json/bash/sql/css/html/md/etc. Unknown lang → auto-detect rather than
  // refuse, so unannotated fences still get color.
  const html = useMemo(() => {
    try {
      if (lang && hljs.getLanguage(lang)) {
        return hljs.highlight(code, { language: lang, ignoreIllegals: true }).value
      }
      return hljs.highlightAuto(code).value
    } catch {
      // hljs throws on certain malformed inputs — fall back to escaped raw.
      const div = document.createElement('div')
      div.textContent = code
      return div.innerHTML
    }
  }, [code, lang])

  return (
    <div
      className="my-1.5 rounded-[8px] overflow-hidden font-mono"
      style={{
        background: 'rgba(15, 30, 50, 0.035)',
        border: '1px solid var(--ink-100)',
        maxWidth: '100%',
      }}
    >
      <div
        className="flex items-center px-3 py-1 text-[10px] tracking-[0.14em] uppercase"
        style={{
          color: 'var(--ink-300)',
          borderBottom: '1px solid var(--ink-100)',
        }}
      >
        <span className="font-bold">{lang || 'text'}</span>
        <button
          type="button"
          onClick={onCopy}
          className="ml-auto text-[9.5px] font-bold py-0.5 px-1.5 rounded transition tracking-[0.12em]"
          style={{
            color: copied ? 'var(--avail)' : 'var(--ink-500)',
            background: copied ? 'rgba(110, 197, 106, 0.10)' : 'transparent',
          }}
        >
          {copied ? t('msgview.codeCopied') : t('msgview.copyCode')}
        </button>
      </div>
      <pre
        className="cumora-code overflow-x-auto py-2.5 px-3.5 text-[12.5px] leading-[1.6]"
        style={{ color: 'var(--ink-700)', margin: 0, whiteSpace: 'pre' }}
      >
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

const TABLE_BORDER = '1px solid rgba(15, 30, 50, 0.1)'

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

  if (!target) return <span className="text-ink-400">#{n}</span>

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
        className="inline-flex items-center px-1.5 py-0.5 rounded-full font-semibold cursor-pointer transition text-skype-deep bg-sky2-50 hover:bg-sky2-100"
        // Measured against 14px / line-height 1.55 CJK text — -0.05em centers
        // the chip on the CJK glyph center; -0.15em (the MentionChip value)
        // visibly sits low here because there's no avatar to anchor it.
        style={{ verticalAlign: '-0.05em' }}
        title={t('msgview.jumpToRef', { n })}
        role="link"
      >
        {/* Cap the inner height + line-height so the chip is a stable 20px
            tall — without this, it inherits the bubble's 1.55 leading and
            grows taller than expected, which is what made the older offset
            misalign. */}
        <span style={{ display: 'inline-flex', alignItems: 'center', height: 16, lineHeight: 1 }}>#{n}</span>
      </span>
      {hoverPos && createPortal(
        <MessagePeekCard msg={target} author={author} x={hoverPos.x} y={hoverPos.y} />,
        document.body,
      )}
    </>
  )
}

/** Floating preview card shown when the user hovers a `#N` chip — mirrors the
 *  MentionCard pattern (portalled, ink-tone palette). Shows author + a short
 *  body excerpt so users can read the referenced message without jumping. */
function MessagePeekCard(
  { msg, author, x, y }: { msg: Message; author: Participant | null; x: number; y: number },
) {
  const t = useT()
  const ARROW = 8
  const W = 320
  const left = Math.max(8, Math.min(window.innerWidth - W - 8, x - W / 2))
  const top = y + ARROW
  const bodyPreview = (msg.body ?? '').replace(/\n/g, ' ').slice(0, 220)
  return (
    <div
      role="tooltip"
      className="fixed z-[80] animate-rise"
      style={{ left, top, width: W, pointerEvents: 'none' }}
    >
      <div className="rounded-[12px] bg-cloud border border-ink-100 shadow-[0_22px_44px_-22px_rgba(0,80,140,0.35)] px-3.5 py-2.5">
        <div className="flex items-center gap-2 mb-1.5">
          {author ? <Avatar p={author} size={20} ringColor="var(--cloud)" showStatus={false} /> : null}
          <div className="min-w-0 flex-1 flex items-baseline gap-2">
            <span className="font-display font-semibold text-[12.5px] text-ink-900 truncate">{author?.name ?? msg.authorId}</span>
            {author?.role ? <span className="text-[10px] text-ink-400 truncate uppercase tracking-[0.08em]">{author.role}</span> : null}
          </div>
        </div>
        <div className="text-[12.5px] text-ink-700 leading-[1.55] line-clamp-5 break-words">
          {bodyPreview || <span className="italic text-ink-400">{t('msgview.noText')}</span>}
        </div>
      </div>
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

  // ── Standard block grammar ──
  p: ({ children }: any) => <p className="m-0 mt-2 first:mt-0 leading-[1.55]">{children}</p>,
  // Headings use Cumora's display font + tracking-tight, matching how titles
  // read everywhere else in the app (e.g. `font-display ... tracking-tight`).
  h1: ({ children }: any) => <h1 className="font-display mt-3 first:mt-0 mb-1 text-[18px] font-semibold tracking-tight leading-snug text-ink-900">{children}</h1>,
  h2: ({ children }: any) => <h2 className="font-display mt-3 first:mt-0 mb-1 text-[16px] font-semibold tracking-tight leading-snug text-ink-900">{children}</h2>,
  h3: ({ children }: any) => <h3 className="font-display mt-2.5 first:mt-0 mb-0.5 text-[14.5px] font-semibold tracking-tight leading-snug text-ink-900">{children}</h3>,
  h4: ({ children }: any) => <h4 className="font-display mt-2 first:mt-0 mb-0.5 text-[13.5px] font-semibold text-ink-800">{children}</h4>,
  h5: ({ children }: any) => <h5 className="font-display mt-2 first:mt-0 text-[12px] font-semibold uppercase tracking-[0.08em] text-ink-500">{children}</h5>,
  h6: ({ children }: any) => <h6 className="font-display mt-2 first:mt-0 text-[11.5px] font-semibold uppercase tracking-[0.1em] text-ink-400">{children}</h6>,
  ul: ({ children }: any) => <ul className="my-1 first:mt-0 last:mb-0 pl-5 list-disc marker:text-ink-300 space-y-0.5">{children}</ul>,
  ol: ({ children }: any) => <ol className="my-1 first:mt-0 last:mb-0 pl-5 list-decimal marker:text-ink-400 space-y-0.5">{children}</ol>,
  li: ({ children }: any) => <li className="leading-[1.5] pl-0.5">{children}</li>,
  // No italic — Cumora messages are CJK-heavy and synthetic-slanted CJK looks
  // bad. A calm neutral rule + muted text reads as a quote without the slant.
  blockquote: ({ children }: any) => (
    <blockquote className="my-1.5 first:mt-0 last:mb-0 border-l-[3px] border-ink-200 pl-3 text-ink-500">{children}</blockquote>
  ),
  hr: () => <hr className="my-2.5 border-0 border-t border-ink-100" />,
  a: ({ href, children }: any) => (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="break-all underline decoration-skype-200 decoration-1 underline-offset-2 hover:decoration-skype-deep transition-colors"
      style={{ color: 'var(--skype-deep)' }}
    >{children}</a>
  ),
  strong: ({ children }: any) => <strong className="font-semibold text-ink-900">{children}</strong>,
  // Inline markdown images (`![alt](url)`) arrive with no intrinsic
  // dimensions, so a bare <img> paints at 0×0 then snaps to natural size on
  // load — pushing every row below it downward. Inside the virtualized mobile
  // list that height change re-anchors the scroll and is one of the causes of
  // the "message I'm reading gets replaced" jitter. Reserve a fixed box up
  // front (same tactic as AttachmentCard) so the row height is stable from the
  // first paint; the image letterboxes into it once it loads.
  img: ({ src, alt }: any) => (
    src ? (
      <span
        className="block my-1.5 first:mt-0 last:mb-0 rounded-[10px] border border-ink-100 bg-cloud overflow-hidden"
        style={{ aspectRatio: '4 / 3', width: '100%', maxWidth: 420, maxHeight: 360 }}
      >
        <img
          src={src}
          alt={alt ?? ''}
          className="w-full h-full object-contain"
          loading="lazy"
          decoding="async"
          draggable={false}
        />
      </span>
    ) : null
  ),
  em: ({ children }: any) => <em className="italic">{children}</em>,
  del: ({ children }: any) => <del className="line-through text-ink-400">{children}</del>,
  input: ({ checked }: any) => (
    <input type="checkbox" checked={!!checked} readOnly className="mr-1.5 align-[-0.1em] accent-skype" />
  ),

  // ── Tables (remark-gfm) ──
  table: ({ children }: any) => (
    <div className="my-1.5 first:mt-0 last:mb-0 overflow-x-auto">
      <table className="border-collapse text-[13px] leading-[1.45]" style={{ border: TABLE_BORDER }}>{children}</table>
    </div>
  ),
  th: ({ children, style }: any) => (
    <th
      className="px-2.5 py-1 font-semibold text-ink-900 whitespace-nowrap"
      style={{ border: TABLE_BORDER, background: 'rgba(15, 30, 50, 0.045)', textAlign: style?.textAlign ?? 'left' }}
    >{children}</th>
  ),
  td: ({ children, style }: any) => (
    <td
      className="px-2.5 py-1 text-ink-700 align-top"
      style={{ border: TABLE_BORDER, textAlign: style?.textAlign ?? 'left' }}
    >{children}</td>
  ),

  // ── Code: fenced → CodeBlock (highlight.js); inline → paper chip ──
  pre: ({ children }: any) => <>{children}</>,
  code: ({ className, children, node }: any) => {
    const lang = /language-([\w-]+)/.exec(className || '')?.[1] ?? ''
    const raw = codeText(node, children)
    if (lang || raw.includes('\n')) {
      const code = raw.replace(/\n$/, '')
      // ```mermaid fences become diagrams; unparseable ones fall back to the
      // plain CodeBlock below so the source is never lost.
      if (lang === 'mermaid') {
        return <MermaidBlock code={code} fallback={<CodeBlock lang={lang} code={code} />} />
      }
      return <CodeBlock lang={lang} code={code} />
    }
    // A backtick-wrapped artifact id becomes its clickable link (short-id aware).
    const artifact = artifactLinkForCode(raw)
    if (artifact) return artifact
    return (
      <code
        className="font-mono text-[12.5px] py-px px-1.5 rounded-[5px] mx-px align-[0.05em]"
        style={{ background: 'rgba(15, 30, 50, 0.06)', color: 'var(--ink-900)', border: '1px solid rgba(15, 30, 50, 0.08)' }}
      >{children}</code>
    )
  },
} as Components
/* eslint-enable @typescript-eslint/no-explicit-any */

const REMARK_PLUGINS = [remarkGfm, remarkBreaks, remarkCumora]

/** Renders a message body as Markdown — full CommonMark + GFM via react-markdown,
 *  plus Cumora's own tokens (mentions / artifacts / emoji) — all styled to the
 *  app's look (see cumoraMarkdownComponents). `skipHtml` drops any raw HTML in
 *  agent/user content so messages can't inject markup. */
export function RichBody({ body, conversationId }: { body: string; conversationId?: string | null }) {
  return (
    <ConversationIdContext.Provider value={conversationId ?? null}>
      <Markdown remarkPlugins={REMARK_PLUGINS} components={cumoraMarkdownComponents} skipHtml>
        {body}
      </Markdown>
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

export function DocumentArtifactCard({ id: rawId, conversationId }: { id: string; conversationId: string }) {
  const t = useT()
  const locale = useLocale()
  const id = useResolvedDocumentId(rawId) // git-style short-id → full id
  const loaded = useDocuments((s) => s.loaded)
  const loadDocuments = useDocuments((s) => s.load)
  const selectDocument = useDocuments((s) => s.select)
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

  const open = () => {
    selectDocument(id)
    openDocumentPeek(id)
  }

  return (
    <button
      type="button"
      onClick={open}
      className="mt-2 group block w-full max-w-[min(100%,580px)] text-left rounded-[12px] border border-ink-100 bg-cloud overflow-hidden transition hover:border-sky2-200 hover:shadow-[0_16px_34px_-22px_rgba(0,80,140,0.42)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky2-300"
      aria-label={t('msgview.openDocument', { title })}
    >
      <div className="grid grid-cols-[52px_minmax(0,1fr)_auto] gap-3 px-3 py-3 items-center">
        <div
          className="relative w-[52px] h-[64px] rounded-[9px] bg-white border border-sky2-100 shadow-[0_10px_24px_-20px_rgba(0,80,140,0.35)] overflow-hidden"
          aria-hidden
        >
          <div className="h-2 bg-gradient-to-r from-skype via-sky2-200 to-coral-soft" />
          <div className="px-2.5 py-2 space-y-1.5">
            <span className="block h-1.5 rounded-full bg-ink-100 w-7" />
            <span className="block h-1 rounded-full bg-sky2-100 w-8" />
            <span className="block h-1 rounded-full bg-sky2-100 w-5" />
            <span className="block h-1 rounded-full bg-coral-soft/70 w-7" />
          </div>
          <div className="absolute bottom-1.5 right-1.5 w-5 h-5 rounded-md grid place-items-center bg-skype text-white shadow-sm">
            <IFile className="w-3 h-3" strokeWidth={1.8} />
          </div>
        </div>

        <div className="min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-skype-deep">{t('msgview.cardDocument')}</span>
            <span className="w-1 h-1 rounded-full bg-ink-200 shrink-0" />
            <span className="text-[10.5px] text-ink-400 truncate">{id}</span>
          </div>
          <div className="mt-1 text-[14px] font-semibold text-ink-900 truncate">{title}</div>
          <div className="mt-1 flex items-center gap-1.5 min-w-0 text-[11.5px] text-ink-500">
            {author && <span className="truncate">{author}</span>}
            {author && updated && <span className="w-1 h-1 rounded-full bg-ink-200 shrink-0" />}
            {updated && <span className="shrink-0">{t('msgview.updated', { when: updated })}</span>}
            {isPinnedHere && (
              <>
                <span className="w-1 h-1 rounded-full bg-ink-200 shrink-0" />
                <span className="shrink-0 text-gold-deep">{t('chat.inThisConversation')}</span>
              </>
            )}
          </div>
        </div>

        <div className="ml-1 h-8 px-3 rounded-full bg-sky2-50 text-skype-deep text-[11.5px] font-semibold inline-flex items-center gap-1.5 transition group-hover:bg-skype group-hover:text-white">
          {t('common.open')}
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-3.5 h-3.5">
            <path d="M9 18l6-6-6-6" />
          </svg>
        </div>
      </div>
    </button>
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
  const selectBoard = useBoards((s) => s.selectBoard)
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

  const open = () => {
    selectBoard(id)
    openBoardPeek(id)
  }

  return (
    <button
      type="button"
      onClick={open}
      className="mt-2 group block w-full max-w-[min(100%,580px)] text-left rounded-[12px] border border-ink-100 bg-cloud overflow-hidden transition hover:border-sky2-200 hover:shadow-[0_16px_34px_-24px_rgba(0,80,140,0.24)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky2-200"
      aria-label={t('msgview.openBoard', { title })}
    >
      <div className="grid grid-cols-[52px_minmax(0,1fr)_auto] gap-3 px-3 py-3 items-center">
        <div className="relative w-[52px] h-[64px] rounded-[9px] bg-white border border-sky2-100 shadow-[0_10px_24px_-22px_rgba(0,80,140,0.22)] overflow-hidden" aria-hidden>
          <div className="h-2 bg-gradient-to-r from-sky2-200 via-sky2-100 to-sky2-100" />
          <div className="grid grid-cols-3 gap-1 px-2 py-2 h-[46px]">
            <span className="rounded bg-sky2-100" />
            <span className="rounded bg-sky2-100" />
            <span className="rounded bg-ink-100" />
          </div>
          <div className="absolute bottom-1.5 right-1.5 w-5 h-5 rounded-md grid place-items-center bg-skype-deep text-white shadow-sm">
            <IBoard className="w-3 h-3" strokeWidth={1.8} />
          </div>
        </div>

        <div className="min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-skype-deep">{t('msgview.cardKanban')}</span>
            <span className="w-1 h-1 rounded-full bg-ink-200 shrink-0" />
            <span className="text-[10.5px] text-ink-400 truncate">{id}</span>
          </div>
          <div className="mt-1 text-[14px] font-semibold text-ink-900 truncate">{title}</div>
          <div className="mt-1 flex items-center gap-1.5 min-w-0 text-[11.5px] text-ink-500">
            {columns !== null && <span>{t('msgview.columnCount', { n: columns })}</span>}
            {columns !== null && cards !== null && <span className="w-1 h-1 rounded-full bg-ink-200 shrink-0" />}
            {cards !== null && <span>{t('msgview.cardCount', { n: cards })}</span>}
            {updated && (
              <>
                <span className="w-1 h-1 rounded-full bg-ink-200 shrink-0" />
                <span className="shrink-0">{t('msgview.updated', { when: timeAgo(updated, locale) })}</span>
              </>
            )}
          </div>
        </div>

        <div className="ml-1 h-8 px-3 rounded-full bg-sky2-50 text-skype-deep text-[11.5px] font-semibold inline-flex items-center gap-1.5 transition group-hover:bg-skype-deep group-hover:text-white">
          {t('common.open')}
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-3.5 h-3.5">
            <path d="M9 18l6-6-6-6" />
          </svg>
        </div>
      </div>
    </button>
  )
}

export function CardArtifactCard({ id: rawId }: { id: string }) {
  const t = useT()
  const locale = useLocale()
  const id = useResolvedCardId(rawId) // git-style short-id → full id (best-effort for cards)
  const lookup = useBoards((s) => s.cardLookups[id])
  const loadingCardId = useBoards((s) => s.loadingCardId)
  const loadCard = useBoards((s) => s.loadCard)
  const selectBoard = useBoards((s) => s.selectBoard)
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
      selectBoard(lookup.board.id)
      openBoardPeek(lookup.board.id, id)
      return
    }
    void loadCard(id)
      .then((resolved) => {
        selectBoard(resolved.board.id)
        openBoardPeek(resolved.board.id, id)
      })
      .catch(() => setFailed(true))
  }

  return (
    <button
      type="button"
      onClick={open}
      className="mt-2 group block w-full max-w-[min(100%,580px)] text-left rounded-[12px] border border-ink-100 bg-cloud overflow-hidden transition hover:border-sky2-200 hover:shadow-[0_16px_34px_-24px_rgba(0,80,140,0.24)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky2-200"
      aria-label={t('msgview.openCard', { title })}
    >
      <div className="grid grid-cols-[52px_minmax(0,1fr)_auto] gap-3 px-3 py-3 items-center">
        <div className="relative w-[52px] h-[64px] rounded-[9px] bg-white border border-sky2-100 shadow-[0_10px_24px_-22px_rgba(0,80,140,0.22)] overflow-hidden" aria-hidden>
          <div className="h-2 bg-gradient-to-r from-sky2-200 via-sky2-100 to-cloud" />
          <div className="px-2 py-2 space-y-1.5">
            <span className="block h-1.5 rounded-full bg-ink-200 w-8" />
            <span className="block h-1 rounded-full bg-sky2-100 w-7" />
            <span className="block h-1 rounded-full bg-sky2-100 w-6" />
          </div>
          <div className="absolute bottom-1.5 right-1.5 w-5 h-5 rounded-md grid place-items-center bg-skype-deep text-white shadow-sm">
            <IBoard className="w-3 h-3" strokeWidth={1.8} />
          </div>
        </div>

        <div className="min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-skype-deep">{t('msgview.cardKanbanCard')}</span>
            <span className="w-1 h-1 rounded-full bg-ink-200 shrink-0" />
            <span className="text-[10.5px] text-ink-400 truncate">{id}</span>
          </div>
          <div className="mt-1 text-[14px] font-semibold text-ink-900 truncate">{title}</div>
          <div className="mt-1 flex items-center gap-1.5 min-w-0 text-[11.5px] text-ink-500">
            <span className="truncate">{location}</span>
            {assignee && (
              <>
                <span className="w-1 h-1 rounded-full bg-ink-200 shrink-0" />
                <span className="truncate">{assignee}</span>
              </>
            )}
            {updated && (
              <>
                <span className="w-1 h-1 rounded-full bg-ink-200 shrink-0" />
                <span className="shrink-0">{t('msgview.updated', { when: updated })}</span>
              </>
            )}
          </div>
        </div>

        <div className="ml-1 h-8 px-3 rounded-full bg-sky2-50 text-skype-deep text-[11.5px] font-semibold inline-flex items-center gap-1.5 transition group-hover:bg-skype-deep group-hover:text-white">
          {t('common.peek')}
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-3.5 h-3.5">
            <path d="M9 18l6-6-6-6" />
          </svg>
        </div>
      </div>
    </button>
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
    <button
      type="button"
      onClick={() => openCalendarEventPeek(id)}
      className="mt-2 group block w-full max-w-[min(100%,580px)] text-left rounded-[12px] border border-ink-100 bg-cloud overflow-hidden transition hover:border-sky2-200 hover:shadow-[0_16px_34px_-24px_rgba(0,168,240,0.20)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky2-200"
      aria-label={t('msgview.openEvent', { title })}
    >
      <div className="grid grid-cols-[52px_minmax(0,1fr)_auto] gap-3 px-3 py-3 items-center">
        <div className="relative w-[52px] h-[64px] rounded-[9px] bg-white border border-sky2-100 shadow-[0_10px_24px_-22px_rgba(0,168,240,0.18)] overflow-hidden" aria-hidden>
          <div className="h-2 bg-gradient-to-r from-sky2-200 via-sky2-100 to-cloud" />
          <div className="px-2 py-2">
            <span className="block text-[18px] leading-none font-semibold text-skype-deep">{start?.getDate() ?? '-'}</span>
            <span className="mt-1 block h-1 rounded-full bg-sky2-100 w-8" />
            <span className="mt-1.5 block h-1 rounded-full bg-ink-100 w-6" />
          </div>
          <div className="absolute bottom-1.5 right-1.5 w-5 h-5 rounded-md grid place-items-center bg-skype text-white shadow-sm">
            <ICalendar className="w-3 h-3" strokeWidth={1.8} />
          </div>
        </div>

        <div className="min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-[10px] font-bold uppercase tracking-[0.14em] text-skype-deep">{t('msgview.cardCalendar')}</span>
            <span className="w-1 h-1 rounded-full bg-ink-200 shrink-0" />
            <span className="text-[10.5px] text-ink-400 truncate">{id}</span>
          </div>
          <div className="mt-1 text-[14px] font-semibold text-ink-900 truncate">{title}</div>
          <div className="mt-1 flex items-center gap-1.5 min-w-0 text-[11.5px] text-ink-500">
            {startLabel && <span className="truncate">{startLabel}</span>}
            {event?.kind === 'agent_task' && assignee && (
              <>
                <span className="w-1 h-1 rounded-full bg-ink-200 shrink-0" />
                <span className="truncate">{t('msgview.forAssignee', { name: assignee })}</span>
              </>
            )}
            {event?.status && (
              <>
                <span className="w-1 h-1 rounded-full bg-ink-200 shrink-0" />
                <span className="shrink-0 capitalize">{event.status}</span>
              </>
            )}
          </div>
        </div>

        <div className="ml-1 h-8 px-3 rounded-full bg-sky2-50 text-skype-deep text-[11.5px] font-semibold inline-flex items-center gap-1.5 transition group-hover:bg-skype group-hover:text-white">
          {t('common.open')}
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="w-3.5 h-3.5">
            <path d="M9 18l6-6-6-6" />
          </svg>
        </div>
      </div>
    </button>
  )
}

/**
 * Centered "X joined" row for kind='system' messages. Body is a JSON payload
 * like {"kind":"joined","participantId":"atlas-9af2"}. The participant
 * name resolves from the live participants store, and clicking the chip
 * opens that person's profile in the room panel (for agents) or no-ops (for humans).
 *
 * Exported so the Whisper peek pane can reuse the same row instead of
 * dumping raw JSON into a bubble — only `body` is read, so any object
 * shaped `{ body: string }` works (covers both Message and
 * ApiWhisperMessage without a type adapter).
 */
export function SystemRow({ msg, delay = 0, animate = true }: { msg: { body: string }; delay?: number; animate?: boolean }) {
  const t = useT()
  const byId = useParticipants((s) => s.byId)
  const openAgentInfo = useApp((s) => s.openAgentInfo)
  // Same animate-once contract as MessageRow: don't replay the rise-in fade on
  // a Virtuoso remount (scroll / quote-jump).
  const riseCls = animate ? 'animate-rise' : ''
  const riseStyle = animate ? { animationDelay: `${delay}ms` } : undefined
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
  catch { /* malformed — skip rendering */ return null }

  // Provider-state notices (e.g. AI quota exhausted, model degraded) ship
  // with `kind: 'notice'` + a free-text `text` body. No participant chip;
  // rendered as a centered italic banner with a ⚠ glyph so it reads as
  // "something stopped working" rather than "someone did something". The
  // server inserts these via runtime.postSystemNotice with per-conversation
  // Redis dedup so the same warning doesn't spam the room when multiple
  // agents hit the condition.
  if (payload.kind === 'notice' && typeof payload.text === 'string') {
    return (
      <div className={cn('flex justify-center my-3', riseCls)} style={riseStyle}>
        <div className="max-w-[min(100%,540px)] flex items-start gap-2 px-3 py-1.5 rounded-md bg-coral-soft/60 border border-coral-soft text-coral-deep text-[11.5px] font-display">
          <span className="leading-[1.4] shrink-0">⚠</span>
          <span className="leading-[1.4] min-w-0 whitespace-pre-wrap" style={{ overflowWrap: 'anywhere' }}>{payload.text}</span>
        </div>
      </div>
    )
  }

  if (payload.kind === 'calendar_event') {
    const title = typeof payload.title === 'string' && payload.title.trim() ? payload.title.trim() : t('msgview.calendarEvent')
    return (
      <div className={cn('flex justify-center my-3', riseCls)} style={riseStyle}>
        <div className="max-w-[min(100%,540px)] flex items-center gap-2 px-3 py-1.5 rounded-md bg-skype/10 border border-skype/20 text-skype text-[11.5px] font-display">
          <span className="leading-[1.4] shrink-0">📅</span>
          <span className="leading-[1.4]">{t('msgview.calendarFired', { title })}</span>
          {typeof payload.eventId === 'string' && <CalendarLink id={payload.eventId} />}
        </div>
      </div>
    )
  }

  const subjectId = payload.participantId
  if (!subjectId) return null
  const subject = byId[subjectId]
  // If the participant record hasn't loaded yet, omit the system row
  // entirely rather than leaking the raw id. The row will re-render once
  // the participants store catches up.
  if (!subject) return null
  // Open InfoPane for whoever was clicked — works for humans too now.
  const onClick = () => openAgentInfo(subject.id)

  // 'kicked' rows additionally name the actor (who did the kicking).
  // Other kinds are subject-only.
  const actor = payload.kind === 'kicked' && payload.actorId ? byId[payload.actorId] : null

  return (
    <div className={cn('flex justify-center my-3', riseCls)} style={riseStyle}>
      <div className="text-[11.5px] text-ink-300 italic font-display flex items-center gap-1.5 flex-wrap justify-center">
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
    </div>
  )
}

/** Small subject pill — avatar + name, clickable when it's an agent (opens
 *  the info pane). Centralized so SystemRow's variants stay readable. */
function SystemActor({ p, onClick }: { p: Participant; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={p.kind !== 'agent'}
      className="inline-flex items-center gap-1.5 not-italic font-semibold text-ink-500 hover:text-skype-deep transition disabled:cursor-default disabled:hover:text-ink-500"
    >
      <Avatar p={p} size={16} ringColor="var(--paper)" showStatus={false} />
      {p.name}
    </button>
  )
}
