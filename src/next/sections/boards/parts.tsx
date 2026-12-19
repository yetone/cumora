import {
  createContext, memo, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  type KeyboardEvent, type MouseEvent, type ReactNode,
} from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useBoards } from '@/stores/boards'
import { useCalendar } from '@/stores/calendar'
import { useDocuments } from '@/stores/documents'
import { useParticipants } from '@/stores/participants'
import { useLocale, useT, type Locale, type MessageKey } from '@/lib/i18n'
import { isImeComposing } from '@/lib/keyboard'
import { boardDueStatus, localCalendarDay } from '@/lib/board-due-date'
import { useResolvedBoardId, useResolvedCalendarId, useResolvedCardId, useResolvedDocumentId } from '@/lib/useArtifactId'
import type { BoardCard, BoardColumn, Participant } from '@/types'
import { dateFormatter } from '../../format'
import { haptic } from '../../haptics'
import { InPanel } from '../../panel/state'
import { fullHref, getRoute, linkClick, navigate, openPeek, type Peek } from '../../router'
import { openCard } from './cardRoute'
import { Avatar } from '../../ui/Avatar'
import { Portal, Spinner } from '../../ui/primitives'
import { IAt, IBoard, ICalendar, IChat, IDoc } from '../../ui/icons'
import { errorText } from '../me/parts'
import './boards.css'

export type Kind = BoardColumn['kind']

export function useToday(): string {
  const [day, setDay] = useState(localCalendarDay)
  useEffect(() => {
    const t = window.setInterval(() => setDay(localCalendarDay()), 60_000)
    return () => window.clearInterval(t)
  }, [])
  return day
}

export function KindDot({ kind }: { kind: Kind | undefined }) {
  return <span className="nx-boards-kind" data-kind={kind === undefined ? undefined : kind ?? 'none'} aria-hidden />
}

export const KINDS: Kind[] = ['todo', 'doing', 'done', null]

export function kindLabel(k: Kind): MessageKey {
  return k === 'todo' ? 'boards.kindTodo' : k === 'doing' ? 'boards.kindDoing' : k === 'done' ? 'boards.kindDone' : 'boards.kindNone'
}

function shortDay(day: string, locale: Locale): string {
  const [y, m, d] = day.split('-').map(Number)
  const sameYear = y === new Date().getFullYear()
  return dateFormatter(locale, sameYear ? { month: 'short', day: 'numeric' } : { year: 'numeric', month: 'short', day: 'numeric' })
    .format(new Date(y, m - 1, d))
}

const DUE_WORD: Partial<Record<ReturnType<typeof boardDueStatus>, MessageKey>> = {
  today: 'boards.dueToday',
  overdue: 'boards.overdue',
  unclassified: 'boards.pastDueUnclassified',
}

export function DueWord({ dueOn, kind, asOf }: { dueOn: string | null; kind: Kind; asOf: string }) {
  const t = useT()
  const word = DUE_WORD[boardDueStatus(dueOn, kind, asOf)]
  return word ? <span className="nx-board__word">{t(word)}</span> : null
}

export function DueLine({ dueOn, kind, asOf, children }: { dueOn: string | null; kind: Kind; asOf: string; children?: ReactNode }) {
  const locale = useLocale()
  return (
    <div className="nx-board__due" data-s={boardDueStatus(dueOn, kind, asOf)}>
      <DueWord dueOn={dueOn} kind={kind} asOf={asOf} />
      {children ?? (dueOn && <span className="nx-board__day nx-mono"><ICalendar />{shortDay(dueOn, locale)}</span>)}
    </div>
  )
}

const NO_NAMES: string[] = []

export const CardFace = memo(function CardFace({ card, kind, asOf, due, onPerson, quiet = false }: {
  card: BoardCard
  kind: Kind
  asOf: string
  due?: ReactNode
  onPerson?: (id: string) => void
  quiet?: boolean
}) {
  const t = useT()
  const assignee = useParticipants((s) => (card.assigneeId ? s.byId[card.assigneeId] : undefined))
  const mentioned = useParticipants(useShallow((s) => (card.assigneeId ? NO_NAMES : card.mentions.slice(0, 3).map((m) => s.byId[m]?.name ?? m))))
  const n = card.commentCount
  const comments = t(n === 1 ? 'boards.commentCountOne' : 'boards.commentCount', { n })
  return (
    <>
      <p className="nx-board__title"><RichText text={card.title} quiet={quiet} /></p>
      {(card.dueOn || due) && <DueLine dueOn={card.dueOn} kind={kind} asOf={asOf}>{due}</DueLine>}
      {(assignee || mentioned.length > 0 || n > 0) && (
        <div className="nx-board__meta">
          {assignee && onPerson ? (
            <button type="button" className="nx-board__who" onClick={() => onPerson(assignee.id)}>
              <Avatar p={assignee} size={16} />
              <span>{assignee.name}</span>
            </button>
          ) : assignee ? (
            <span className="nx-board__who"><Avatar p={assignee} size={16} /><span>{assignee.name}</span></span>
          ) : mentioned.length > 0 && (
            <span className="nx-board__at"><IAt /><span>{mentioned.join(', ')}</span></span>
          )}
          {n > 0 && (
            <span className="nx-board__comments" title={comments}>
              <IChat />
              <span className="nx-mono" aria-hidden>{n}</span>
              <span className="nx-sr">{comments}</span>
            </span>
          )}
        </div>
      )}
    </>
  )
})

interface Candidate { id: string; label: string; token: string }

type Part =
  | { t: 'text'; v: string }
  | { t: 'doc' | 'board' | 'card' | 'event'; id: string }
  | { t: 'at'; id: string; label: string; known: boolean }

const TOKEN_RE = /(?<![a-z0-9_])doc_[a-z0-9]+(?![a-z0-9_])|(?<![a-z0-9_-])(?:board|card)-[a-z0-9]+(?:-[a-z0-9]+)*(?![a-z0-9_-])|(?<![a-z0-9-])ce-[a-z0-9-]+|(?<![\w@])@/gi
const LOOSE_AT_RE = /^@([a-z0-9][a-z0-9_-]{0,63})/i

function parseRich(text: string, people: Candidate[]): Part[] {
  const out: Part[] = []
  const lower = text.toLowerCase()
  const re = new RegExp(TOKEN_RE)
  let last = 0
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const at = m.index
    let end = at + m[0].length
    let part: Part | null = null
    if (m[0] === '@') {
      const known = people.find((c) => lower.startsWith(c.token, at + 1) && !/[a-z0-9_-]/i.test(text[at + 1 + c.token.length] ?? ''))
      const loose = known ? null : LOOSE_AT_RE.exec(text.slice(at))
      if (known) {
        part = { t: 'at', id: known.id, label: known.label, known: true }
        end = at + 1 + known.token.length
      } else if (loose) {
        part = { t: 'at', id: loose[1].toLowerCase(), label: loose[1].toLowerCase(), known: false }
        end = at + loose[0].length
      }
    } else {
      const id = m[0]
      const l = id.toLowerCase()
      part = { t: l.startsWith('doc_') ? 'doc' : l.startsWith('board-') ? 'board' : l.startsWith('card-') ? 'card' : 'event', id }
    }
    if (!part) continue
    if (at > last) out.push({ t: 'text', v: text.slice(last, at) })
    out.push(part)
    last = end
    re.lastIndex = end
  }
  if (last < text.length) out.push({ t: 'text', v: text.slice(last) })
  return out
}

const MentionCtx = createContext<Candidate[]>([])

export function MentionProvider({ children }: { children: ReactNode }) {
  const keys = useParticipants(useShallow((s) => Object.values(s.byId).filter((p) => !p.departedAt).map((p) => `${p.id}\n${p.name}`)))
  const people = useMemo(() => {
    const out: Candidate[] = []
    for (const key of keys) {
      const [id, name] = key.split('\n')
      out.push({ id, label: name, token: id.toLowerCase() })
      if (name.trim()) out.push({ id, label: name, token: name.trim().toLowerCase() })
    }
    return out.sort((a, b) => b.token.length - a.token.length)
  }, [keys])
  return <MentionCtx.Provider value={people}>{children}</MentionCtx.Provider>
}

export const RichText = memo(function RichText({ text, quiet = false }: { text: string; quiet?: boolean }) {
  const people = useContext(MentionCtx)
  const parts = useMemo(() => parseRich(text, people), [text, people])
  return (
    <>
      {parts.map((p, i) => {
        if (p.t === 'text') return p.v
        if (p.t === 'at') return <span key={i} className="nx-boards-at" data-known={p.known || undefined} title={`@${p.id}`}>@{p.label}</span>
        if (p.t === 'doc') return <DocChip key={i} raw={p.id} quiet={quiet} />
        if (p.t === 'board') return <BoardChip key={i} raw={p.id} quiet={quiet} />
        if (p.t === 'card') return <CardChip key={i} raw={p.id} quiet={quiet} />
        return <EventChip key={i} raw={p.id} quiet={quiet} />
      })}
    </>
  )
})

function Chip({ peek, onOpen, icon, label, title, quiet }: {
  peek: Peek | null
  onOpen?: () => void
  icon: ReactNode
  label: string
  title: string
  quiet: boolean
}) {
  const inPanel = useContext(InPanel)
  const common = { className: 'nx-boards-ref', title, 'aria-label': title, tabIndex: quiet ? -1 : undefined, draggable: false }
  const body = <>{icon}<span>{label}</span></>
  const follow = (e: MouseEvent<HTMLAnchorElement>) => {
    e.stopPropagation()
    if (inPanel && peek) { e.preventDefault(); openPeek(peek); return }
    const r = getRoute()
    const plain = e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey
    if (plain && peek?.kind === 'board' && peek.cardId && r.section === 'boards' && r.id === peek.id) {
      e.preventDefault()
      openCard(peek.cardId)
      return
    }
    linkClick(e)
  }
  const to = peek ? fullHref(peek) : null
  return to
    ? <a {...common} href={to} onClick={follow}>{body}</a>
    : <button {...common} type="button" onClick={(e) => { e.stopPropagation(); onOpen?.() }}>{body}</button>
}

function DocChip({ raw, quiet }: { raw: string; quiet: boolean }) {
  const t = useT()
  const id = useResolvedDocumentId(raw)
  const label = useDocuments((s) => s.list.find((d) => d.id === id)?.title?.trim()) || id
  return <Chip peek={{ kind: 'doc', id }} icon={<IDoc />} label={label} title={t('boards.openDoc', { title: label })} quiet={quiet} />
}

function BoardChip({ raw, quiet }: { raw: string; quiet: boolean }) {
  const t = useT()
  const id = useResolvedBoardId(raw)
  const label = useBoards((s) => s.snapshots[id]?.title?.trim() || s.list.find((b) => b.id === id)?.title?.trim()) || id
  return <Chip peek={{ kind: 'board', id, cardId: null }} icon={<IBoard />} label={label} title={t('boards.openBoard', { title: label })} quiet={quiet} />
}

function CardChip({ raw, quiet }: { raw: string; quiet: boolean }) {
  const t = useT()
  const inPanel = useContext(InPanel)
  const id = useResolvedCardId(raw)
  const local = useBoards((s) => {
    for (const snap of Object.values(s.snapshots)) {
      const c = snap.cards.find((x) => x.id === id)
      if (c) return `${snap.id}\n${c.title}`
    }
    const l = s.cardLookups[id]
    return l ? `${l.board.id}\n${l.card.title}` : null
  })
  const asked = useRef(false)
  useEffect(() => {
    if (local || asked.current) return
    asked.current = true
    useBoards.getState().loadCard(id).catch(() => { /* a stale reference keeps the raw id */ })
  }, [id, local])
  const [boardId, title] = local ? local.split('\n') : [null, null]
  const label = title?.trim() || id
  const open = () => {
    useBoards.getState().loadCard(id).then((l) => {
      const peek: Peek = { kind: 'board', id: l.board.id, cardId: l.card.id }
      if (inPanel) openPeek(peek)
      else navigate(fullHref(peek) ?? '/')
    }, () => haptic('error'))
  }
  return (
    <Chip
      peek={boardId ? { kind: 'board', id: boardId, cardId: id } : null}
      onOpen={open}
      icon={<IBoard />}
      label={label}
      title={t('boards.openCard', { title: label })}
      quiet={quiet}
    />
  )
}

function EventChip({ raw, quiet }: { raw: string; quiet: boolean }) {
  const t = useT()
  const id = useResolvedCalendarId(raw)
  const label = useCalendar((s) => s.events.find((e) => e.id === id)?.title?.trim()) || id
  return <Chip peek={{ kind: 'event', id }} icon={<ICalendar />} label={label} title={t('boards.openEvent', { title: label })} quiet={quiet} />
}

const NOBODY: Participant[] = []
type Field = HTMLTextAreaElement & HTMLInputElement

interface MentionFieldProps {
  value: string
  onChange: (v: string) => void
  label: string
  placeholder: string
  multiline?: boolean
  enterSubmits?: boolean
  onSubmit?: (el: Field) => void
  onCancel?: (el: Field) => void
  onFocus?: () => void
  onBlur?: () => void
  autoFocus?: boolean
  readOnly?: boolean
  rows?: number
  className?: string
}

export function MentionField(props: MentionFieldProps) {
  const t = useT()
  const ref = useRef<Field>(null)
  const listId = useId()
  const [pick, setPick] = useState<{ start: number; query: string } | null>(null)
  const [hi, setHi] = useState(0)
  const [box, setBox] = useState<{ left: number; width: number; top?: number; bottom?: number } | null>(null)
  const query = pick?.query.toLowerCase() ?? null
  const matches = useParticipants(useShallow((s) => (query === null ? NOBODY : Object.values(s.byId)
    .filter((p) => !p.departedAt && (p.id.toLowerCase().includes(query) || p.name.toLowerCase().includes(query)))
    .slice(0, 6))))

  useLayoutEffect(() => {
    if (!pick || !ref.current) { setBox(null); return }
    const r = ref.current.getBoundingClientRect()
    const below = window.innerHeight - r.bottom > 240 || r.top < 240
    setBox({ left: r.left, width: Math.min(320, Math.max(240, r.width)), ...(below ? { top: r.bottom + 4 } : { bottom: window.innerHeight - r.top + 4 }) })
  }, [pick])

  const detect = (text: string, caret: number) => {
    for (let i = caret - 1; i >= 0; i--) {
      const ch = text[i]
      if (ch === '@') {
        const prev = text[i - 1]
        const token = text.slice(i + 1, caret)
        if ((!prev || /[\s([]/.test(prev)) && /^[a-z0-9_-]*$/i.test(token)) {
          setPick({ start: i, query: token })
          setHi(0)
          return
        }
        break
      }
      if (!/[a-z0-9_-]/i.test(ch)) break
    }
    setPick(null)
  }

  const insert = (p: Participant) => {
    const el = ref.current
    if (!el || !pick) return
    const caret = el.selectionStart ?? props.value.length
    const before = props.value.slice(0, pick.start)
    const token = `@${p.name.trim() || p.id} `
    props.onChange(before + token + props.value.slice(caret))
    setPick(null)
    requestAnimationFrame(() => {
      const pos = before.length + token.length
      el.focus()
      el.setSelectionRange(pos, pos)
    })
  }

  const onKeyDown = (e: KeyboardEvent<Field>) => {
    if (isImeComposing(e)) return
    const open = pick !== null && matches.length > 0
    if (open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault()
      setHi((i) => (i + (e.key === 'ArrowDown' ? 1 : matches.length - 1)) % matches.length)
      return
    }
    if (open && (e.key === 'Enter' || e.key === 'Tab')) {
      e.preventDefault()
      insert(matches[hi] ?? matches[0])
      return
    }
    if (e.key === 'Escape') {
      if (open) { e.preventDefault(); setPick(null); return }
      if (props.onCancel) { e.preventDefault(); props.onCancel(e.currentTarget) }
      return
    }
    if (e.key === 'Enter' && props.onSubmit) {
      const submit = !props.multiline || (props.enterSubmits ? !e.shiftKey : e.metaKey || e.ctrlKey)
      if (submit) { e.preventDefault(); props.onSubmit(e.currentTarget) }
    }
  }

  const common = {
    ref,
    value: props.value,
    placeholder: props.placeholder,
    'aria-label': props.label,
    'aria-autocomplete': 'list' as const,
    'aria-controls': pick ? listId : undefined,
    'aria-activedescendant': pick && matches[hi] ? `${listId}-${hi}` : undefined,
    autoFocus: props.autoFocus,
    readOnly: props.readOnly,
    'aria-busy': props.readOnly || undefined,
    className: props.className ? `nx-input ${props.className}` : 'nx-input',
    onChange: (e: React.ChangeEvent<Field>) => {
      props.onChange(e.target.value)
      detect(e.target.value, e.target.selectionStart ?? e.target.value.length)
    },
    onKeyDown,
    onFocus: props.onFocus,
    onBlur: () => { setPick(null); props.onBlur?.() },
  }
  return (
    <>
      {props.multiline ? <textarea {...common} rows={props.rows ?? 3} /> : <input {...common} />}
      {pick && matches.length > 0 && box && (
        <Portal>
          <div
            id={listId}
            role="listbox"
            aria-label={t('boards.mention')}
            className="nx-boards-mentions"
            style={{ left: box.left, width: box.width, top: box.top, bottom: box.bottom }}
          >
            {matches.map((p, i) => (
              <button
                key={p.id}
                id={`${listId}-${i}`}
                type="button"
                role="option"
                aria-selected={i === hi}
                data-highlighted={i === hi || undefined}
                className="nx-menu__item"
                onPointerDown={(e) => e.preventDefault()}
                onMouseEnter={() => setHi(i)}
                onClick={() => insert(p)}
              >
                <Avatar p={p} size={20} />
                <span>{p.name}</span>
                <span className="nx-boards-mentions__sub">{p.role ?? t(p.kind === 'agent' ? 'boards.agent' : 'boards.teammate')}</span>
              </button>
            ))}
          </div>
        </Portal>
      )}
    </>
  )
}

export function InlineEdit({ initial = '', label, placeholder, onSave, onDone, className, optional = false }: {
  initial?: string
  label: string
  placeholder: string
  onSave: (value: string) => Promise<unknown>
  onDone: () => void
  className?: string
  optional?: boolean
}) {
  const [value, setValue] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const closed = useRef(false)
  const close = () => {
    if (closed.current) return
    closed.current = true
    onDone()
  }
  const commit = async () => {
    if (busy || closed.current) return
    const v = value.trim()
    if ((!v && !optional) || v === initial.trim()) { close(); return }
    setBusy(true)
    setError(null)
    try {
      await onSave(v)
      haptic('success')
      close()
    } catch (e) {
      haptic('error')
      setError(errorText(e))
      setBusy(false)
    }
  }
  return (
    <div className={className ? `nx-boards-edit ${className}` : 'nx-boards-edit'}>
      <div className="nx-boards-edit__row">
        <input
          className="nx-input"
          autoFocus
          value={value}
          readOnly={busy}
          aria-busy={busy || undefined}
          aria-invalid={error ? true : undefined}
          aria-label={label}
          placeholder={placeholder}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (isImeComposing(e)) return
            if (e.key === 'Enter') { e.preventDefault(); void commit() }
            if (e.key === 'Escape') { e.preventDefault(); close() }
          }}
          onBlur={() => void commit()}
        />
        {busy && <Spinner />}
      </div>
      {error && <span className="nx-boards-error" role="alert">{error}</span>}
    </div>
  )
}
