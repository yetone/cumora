import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ws } from '@/api/client'
import { useMe } from '@/stores/auth'
import { useBoards } from '@/stores/boards'
import { useParticipants } from '@/stores/participants'
import { useLocale, useT } from '@/lib/i18n'
import { boardDueStatus } from '@/lib/board-due-date'
import type { BoardCard, BoardCardComment, BoardColumn, Participant } from '@/types'
import { ConfirmDialog } from '../../chat/RoomDialogs'
import { fullDate, listStamp } from '../../format'
import { haptic } from '../../haptics'
import { claimHardwareBack } from '../../hardwareBack'
import { Avatar } from '../../ui/Avatar'
import { DateField } from '../../ui/DateTime'
import { IconButton, Kbd, MOD, Menu, Spinner, dialogOpen, menuOpen, useCoarse, useMenu, type MenuEntry } from '../../ui/primitives'
import { IArrowUp, ICheck, IChevronDown, IChevronLeft, IPencil, IPlus, ITrash, IX } from '../../ui/icons'
import { errorText } from '../me/parts'
import { cardsIn } from './model'
import { DueWord, KindDot, MentionField, RichText, useToday } from './parts'

const NO_COLUMNS: BoardColumn[] = []
const NO_COMMENTS: BoardCardComment[] = []
const NO_ONE: Record<string, Participant> = {}

const drafts = new Map<string, string>()

function useEscape(onClose: () => void): void {
  const cb = useRef(onClose)
  cb.current = onClose
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented || dialogOpen() || menuOpen()) return
      cb.current()
    }
    window.addEventListener('keydown', on)
    return () => window.removeEventListener('keydown', on)
  }, [])
}

function TitleField({ boardId, card }: { boardId: string; card: BoardCard }) {
  const t = useT()
  const [draft, setDraft] = useState(card.title)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const focused = useRef(false)
  const cancelled = useRef(false)
  const unsaved = useRef<string | null>(null)
  const saved = useRef(card.title)
  saved.current = card.title
  useEffect(() => { if (!focused.current) setDraft(card.title) }, [card.title])
  useEffect(() => () => {
    const next = unsaved.current?.trim()
    if (next && next !== saved.current) useBoards.getState().patchCard(boardId, card.id, { title: next }).catch(() => haptic('error'))
  }, [boardId, card.id])
  const save = async () => {
    const next = draft.trim()
    unsaved.current = null
    if (!next) { setDraft(card.title); return }
    if (next === card.title) return
    setBusy(true)
    setError(null)
    try {
      await useBoards.getState().patchCard(boardId, card.id, { title: next })
    } catch (e) {
      setError(errorText(e))
      unsaved.current = next
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="nx-boards-title">
      <MentionField
        multiline
        enterSubmits
        rows={1}
        className="nx-boards-title__input"
        value={draft}
        onChange={(v) => { setDraft(v); unsaved.current = v }}
        label={t('boards.titleLabel')}
        placeholder={t('boards.titleLabel')}
        onFocus={() => { focused.current = true }}
        onSubmit={(el) => el.blur()}
        onCancel={(el) => {
          cancelled.current = true
          unsaved.current = null
          setDraft(card.title)
          setError(null)
          el.blur()
        }}
        onBlur={() => {
          focused.current = false
          if (cancelled.current) { cancelled.current = false; return }
          void save()
        }}
      />
      {busy && <Spinner label={t('boards.titleLabel')} />}
      {error && <span className="nx-boards-error" role="alert">{error}</span>}
    </div>
  )
}

function ColumnRow({ boardId, card }: { boardId: string; card: BoardCard }) {
  const t = useT()
  const columns = useBoards((s) => s.snapshots[boardId]?.columns ?? NO_COLUMNS)
  const menu = useMenu()
  const [error, setError] = useState<string | null>(null)
  const current = columns.find((c) => c.id === card.columnId)
  const entries: MenuEntry[] = [
    { label: t('boards.moveTo') },
    ...columns.map((col): MenuEntry => ({
      key: col.id,
      label: col.title,
      icon: col.id === card.columnId ? <ICheck /> : <KindDot kind={col.kind} />,
      onSelect: () => {
        if (col.id === card.columnId) return
        setError(null)
        useBoards.getState().moveCardOptimistic(boardId, card.id, col.id, cardsIn(useBoards.getState().snapshots[boardId], col.id).length)
          .catch((e) => setError(errorText(e)))
      },
    })),
  ]
  return (
    <div className="nx-row">
      <span className="nx-row__text">
        <span>{t('boards.column')}</span>
        {error && <span className="nx-boards-error" role="alert">{error}</span>}
      </span>
      <button
        type="button"
        className="nx-btn nx-btn--sm nx-boards-value"
        aria-haspopup="menu"
        aria-label={`${t('boards.column')}: ${current?.title ?? ''}`}
        onClick={(e) => menu.toggleFrom(e.currentTarget, 'end')}
      >
        <KindDot kind={current?.kind} />
        <span className="nx-boards-value__text">{current?.title}</span>
        <IChevronDown />
      </button>
      <Menu open={menu.open} anchor={menu.anchor} onClose={menu.close} entries={entries} />
    </div>
  )
}

function AssigneeRow({ boardId, card }: { boardId: string; card: BoardCard }) {
  const t = useT()
  const me = useMe()
  const coarse = useCoarse()
  const listId = useId()
  const menu = useMenu()
  const assignee = useParticipants((s) => (card.assigneeId ? s.byId[card.assigneeId] : undefined))
  const byId = useParticipants((s) => (menu.open ? s.byId : NO_ONE))
  const [query, setQuery] = useState('')
  const [hi, setHi] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const options = useMemo(() => {
    const people = Object.values(byId).filter((p) => !p.departedAt).sort((a, b) => {
      if (a.id === me) return -1
      if (b.id === me) return 1
      if (a.kind !== b.kind) return a.kind === 'human' ? -1 : 1
      return a.name.localeCompare(b.name)
    })
    const q = query.trim().toLowerCase()
    return q
      ? people.filter((p) => p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q) || (p.role ?? '').toLowerCase().includes(q))
      : [null, ...people]
  }, [byId, me, query])

  const choose = async (id: string | null) => {
    menu.close()
    if (id === card.assigneeId) return
    setBusy(true)
    setError(null)
    try {
      await useBoards.getState().patchCard(boardId, card.id, { assigneeId: id })
    } catch (e) {
      haptic('error')
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const meta = (p: Participant) => (p.id === me ? t('boards.you') : p.kind === 'agent' ? (p.role ?? t('boards.agent')) : t('boards.teammate'))

  return (
    <div className="nx-row">
      <span className="nx-row__text">
        <span>{t('boards.assignee')}</span>
        {error && <span className="nx-boards-error" role="alert">{error}</span>}
      </span>
      {busy && <Spinner label={t('boards.assignee')} />}
      <button
        type="button"
        className="nx-btn nx-btn--sm nx-boards-value"
        aria-haspopup="listbox"
        aria-label={`${t('boards.assignee')}: ${assignee?.name ?? t('boards.unassigned')}`}
        onClick={(e) => {
          setQuery('')
          setHi(0)
          menu.toggleFrom(e.currentTarget, 'end')
        }}
      >
        {assignee && <Avatar p={assignee} size={20} />}
        <span className="nx-boards-value__text">{assignee?.name ?? t('boards.unassigned')}</span>
        <IChevronDown />
      </button>
      {assignee && (
        <IconButton small label={t('boards.clearAssignee')} disabled={busy} onClick={() => void choose(null)}><IX /></IconButton>
      )}
      <Menu
        open={menu.open}
        anchor={menu.anchor}
        onClose={menu.close}
        entries={[]}
        header={(
          <div className="nx-boards-picker">
            <input
              className="nx-input"
              autoFocus={!coarse}
              value={query}
              placeholder={t('boards.searchPeople')}
              aria-label={t('boards.searchPeople')}
              aria-controls={listId}
              aria-activedescendant={options[hi] !== undefined ? `${listId}-${hi}` : undefined}
              onChange={(e) => { setQuery(e.target.value); setHi(0) }}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                  e.preventDefault()
                  if (options.length) setHi((i) => (i + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length)
                } else if (e.key === 'Enter' && options[hi] !== undefined) {
                  e.preventDefault()
                  void choose(options[hi]?.id ?? null)
                }
              }}
            />
            <div id={listId} role="listbox" aria-label={t('boards.assignee')} className="nx-boards-picker__list nx-scroll">
              {options.map((p, i) => (
                <button
                  key={p?.id ?? 'none'}
                  id={`${listId}-${i}`}
                  type="button"
                  role="option"
                  aria-selected={(p?.id ?? null) === card.assigneeId}
                  data-highlighted={i === hi || undefined}
                  className="nx-menu__item"
                  onMouseEnter={() => setHi(i)}
                  onClick={() => void choose(p?.id ?? null)}
                >
                  {p ? <Avatar p={p} size={20} /> : <span className="nx-boards-picker__none" aria-hidden />}
                  <span className="nx-boards-picker__name">{p ? p.name : t('boards.unassigned')}</span>
                  {p && <span className="nx-boards-picker__meta">{meta(p)}</span>}
                  {(p?.id ?? null) === card.assigneeId && <ICheck />}
                </button>
              ))}
              {options.length === 0 && <p className="nx-boards-picker__empty">{t('boards.noMatch')}</p>}
            </div>
          </div>
        )}
      />
    </div>
  )
}

function DueRow({ boardId, card }: { boardId: string; card: BoardCard }) {
  const t = useT()
  const asOf = useToday()
  const kind = useBoards((s) => s.snapshots[boardId]?.columns.find((c) => c.id === card.columnId)?.kind ?? null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const save = async (value: string) => {
    setBusy(true)
    setFailed(false)
    try {
      await useBoards.getState().patchCard(boardId, card.id, { dueOn: value || null })
    } catch {
      haptic('error')
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="nx-row nx-boards-due-row">
      <span className="nx-row__text">
        <span>{t('boards.dueDate')}</span>
        <span className="nx-board__due" data-s={boardDueStatus(card.dueOn, kind, asOf)}>
          <DueWord dueOn={card.dueOn} kind={kind} asOf={asOf} />
        </span>
        {failed && <span className="nx-boards-error" role="alert">{t('boards.dueSaveFailed')}</span>}
      </span>
      {busy && <Spinner label={t('boards.dueDate')} />}
      <DateField
        value={card.dueOn ?? ''}
        onChange={(v) => void save(v)}
        label={t('boards.dueDate')}
        placeholder={t('boards.addDue')}
        clearable
        disabled={busy}
        className="nx-boards-date"
      />
    </div>
  )
}

function Description({ boardId, card }: { boardId: string; card: BoardCard }) {
  const t = useT()
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const unsaved = useRef<string | null>(null)
  const saved = useRef(card.description ?? '')
  saved.current = card.description ?? ''
  useEffect(() => () => {
    const next = unsaved.current?.trim()
    if (next !== undefined && next !== saved.current.trim()) {
      useBoards.getState().patchCard(boardId, card.id, { description: next }).catch(() => haptic('error'))
    }
  }, [boardId, card.id])
  const begin = () => {
    setDraft(card.description ?? '')
    setError(null)
    setEditing(true)
  }
  const stop = () => {
    unsaved.current = null
    setEditing(false)
  }
  const save = async () => {
    const next = draft.trim()
    if (next === (card.description ?? '').trim()) { stop(); return }
    unsaved.current = null
    setBusy(true)
    setError(null)
    try {
      await useBoards.getState().patchCard(boardId, card.id, { description: next })
      haptic('success')
      stop()
    } catch (e) {
      haptic('error')
      setError(errorText(e))
      unsaved.current = next
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="nx-boards-block">
      <div className="nx-boards-block__head">
        <h3>{t('boards.description')}</h3>
        {busy && <Spinner label={t('boards.description')} />}
        {!editing && card.description && (
          <IconButton small label={t('boards.editDescription')} onClick={begin}><IPencil /></IconButton>
        )}
      </div>
      {editing ? (
        <>
          <MentionField
            multiline
            rows={5}
            autoFocus
            value={draft}
            onChange={(v) => { setDraft(v); unsaved.current = v }}
            readOnly={busy}
            label={t('boards.description')}
            placeholder={t('boards.descPlaceholder')}
            onSubmit={() => void save()}
            onCancel={stop}
          />
          {error && <span className="nx-boards-error" role="alert">{error}</span>}
          <div className="nx-boards-actions">
            <Kbd>{MOD}↵</Kbd>
            <button type="button" className="nx-btn nx-btn--sm" onClick={stop}>{t('common.cancel')}</button>
            <button type="button" className="nx-btn nx-btn--sm nx-btn--primary" disabled={busy} onClick={() => void save()}>{t('common.save')}</button>
          </div>
        </>
      ) : card.description ? (
        <p className="nx-boards-prose"><RichText text={card.description} /></p>
      ) : (
        <button type="button" className="nx-btn nx-btn--sm nx-boards-add" onClick={begin}>
          <IPlus />
          {t('boards.addDescription')}
        </button>
      )}
    </section>
  )
}

const CommentRow = memo(function CommentRow({ boardId, cardId, c }: { boardId: string; cardId: string; c: BoardCardComment }) {
  const t = useT()
  const locale = useLocale()
  const me = useMe()
  const author = useParticipants((s) => s.byId[c.authorId])
  const [asking, setAsking] = useState(false)
  return (
    <li className="nx-boards-comment">
      {author ? <Avatar p={author} size={24} /> : <span className="nx-boards-comment__blank" aria-hidden />}
      <div className="nx-boards-comment__main">
        <div className="nx-boards-comment__top">
          <b>{author?.name ?? c.authorId}</b>
          <time className="nx-mono" dateTime={c.createdAt} title={fullDate(new Date(c.createdAt), locale)}>{listStamp(c.createdAt, locale)}</time>
          {c.authorId === me && (
            <IconButton small className="nx-boards-comment__del" label={t('boards.deleteComment')} onClick={() => setAsking(true)}><ITrash /></IconButton>
          )}
        </div>
        <p className="nx-boards-prose"><RichText text={c.body} /></p>
      </div>
      <ConfirmDialog
        open={asking}
        title={t('boards.deleteCommentConfirm')}
        body={t('boards.deleteCommentBody')}
        action={t('boards.deleteComment')}
        onClose={() => setAsking(false)}
        onConfirm={() => useBoards.getState().deleteComment(boardId, cardId, c.id)}
      />
    </li>
  )
})

function CommentComposer({ boardId, cardId, phone }: { boardId: string; cardId: string; phone: boolean }) {
  const t = useT()
  const [draft, setDraftState] = useState(() => drafts.get(cardId) ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const setDraft = (v: string) => {
    if (v) drafts.set(cardId, v)
    else drafts.delete(cardId)
    setDraftState(v)
  }
  const post = async () => {
    const body = draft.trim()
    if (!body || busy) return
    setBusy(true)
    setError(null)
    try {
      await useBoards.getState().addComment(boardId, cardId, body)
      haptic('success')
      setDraft('')
    } catch (e) {
      haptic('error')
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const field = (
    <MentionField
      multiline
      rows={phone ? 1 : 2}
      value={draft}
      onChange={setDraft}
      readOnly={busy}
      label={t('boards.commentPlaceholder')}
      placeholder={t('boards.commentPlaceholder')}
      onSubmit={() => void post()}
    />
  )
  if (phone) {
    return (
      <div className="nx-boards-sheet__compose">
        {error && <span className="nx-boards-error" role="alert">{error}</span>}
        <div className="nx-boards-sheet__compose-row">
          {field}
          <IconButton className="nx-boards-send" label={t('boards.comment')} disabled={!draft.trim() || busy} onClick={() => void post()}>
            {busy ? <Spinner /> : <IArrowUp />}
          </IconButton>
        </div>
      </div>
    )
  }
  return (
    <div className="nx-boards-composer">
      {field}
      {error && <span className="nx-boards-error" role="alert">{error}</span>}
      <div className="nx-boards-actions">
        <Kbd>{MOD}↵</Kbd>
        <button type="button" className="nx-btn nx-btn--sm nx-btn--primary" disabled={!draft.trim() || busy} aria-busy={busy || undefined} onClick={() => void post()}>
          {busy && <Spinner />}
          {t('boards.comment')}
        </button>
      </div>
    </div>
  )
}

function Comments({ boardId, cardId, composer }: { boardId: string; cardId: string; composer: boolean }) {
  const t = useT()
  const cached = useBoards((s) => s.comments[cardId])
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const load = useCallback(() => {
    setStatus('loading')
    useBoards.getState().loadComments(boardId, cardId).then(() => setStatus('ready'), () => setStatus('error'))
  }, [boardId, cardId])
  useEffect(load, [load])
  useEffect(() => ws.on((ev) => {
    if (ev.type !== 'board.changed' || ev.cardId !== cardId || !ev.kind.startsWith('comment.')) return
    useBoards.getState().loadComments(boardId, cardId).catch(() => setStatus('error'))
  }), [boardId, cardId])
  const comments = cached ?? NO_COMMENTS

  let body: JSX.Element
  if (status === 'error' && !cached) {
    body = (
      <div className="nx-boards-inline-error" role="alert">
        <span>{t('boards.commentsFailed')}</span>
        <button type="button" className="nx-btn nx-btn--sm nx-btn--outline" onClick={load}>{t('boards.retry')}</button>
      </div>
    )
  } else if (!cached) {
    body = (
      <div className="nx-boards-comments" aria-busy="true">
        {[0, 1].map((i) => (
          <div key={i} className="nx-boards-comment">
            <span className="nx-skel nx-boards-comment__blank" />
            <span className="nx-boards-comment__main">
              <span className="nx-skel" style={{ width: '40%', height: 10 }} />
              <span className="nx-skel" style={{ width: '90%', height: 10 }} />
            </span>
          </div>
        ))}
      </div>
    )
  } else if (comments.length === 0) {
    body = <p className="nx-boards-muted">{t('boards.noComments')}</p>
  } else {
    body = <ol className="nx-boards-comments">{comments.map((c) => <CommentRow key={c.id} boardId={boardId} cardId={cardId} c={c} />)}</ol>
  }

  return (
    <section className="nx-boards-block">
      <div className="nx-boards-block__head">
        <h3>{t('boards.comments')}</h3>
        {comments.length > 0 && <span className="nx-badge nx-badge--muted nx-mono">{comments.length}</span>}
        {cached && status === 'loading' && <Spinner label={t('boards.comments')} />}
      </div>
      {status === 'error' && cached && (
        <div className="nx-boards-inline-error" role="alert">
          <span>{t('boards.commentsFailed')}</span>
          <button type="button" className="nx-btn nx-btn--sm nx-btn--outline" onClick={load}>{t('boards.retry')}</button>
        </div>
      )}
      {body}
      {composer && <CommentComposer boardId={boardId} cardId={cardId} phone={false} />}
    </section>
  )
}

export function CardSheet({ boardId, cardId, stack, onClose }: {
  boardId: string
  cardId: string
  stack: boolean
  onClose: () => void
}) {
  const t = useT()
  const locale = useLocale()
  const card = useBoards((s) => s.snapshots[boardId]?.cards.find((c) => c.id === cardId))
  const hasSnap = useBoards((s) => Boolean(s.snapshots[boardId]))
  const boardTitle = useBoards((s) => s.snapshots[boardId]?.title ?? s.list.find((b) => b.id === boardId)?.title ?? '')
  const column = useBoards((s) => (card ? s.snapshots[boardId]?.columns.find((c) => c.id === card.columnId) : undefined))
  const author = useParticipants((s) => (card ? s.byId[card.createdBy]?.name : undefined))
  const ref = useRef<HTMLElement>(null)
  const [asking, setAsking] = useState(false)
  const close = useRef(onClose)
  close.current = onClose
  useEscape(onClose)
  useEffect(() => { if (stack) ref.current?.focus() }, [stack])
  useEffect(() => (stack ? claimHardwareBack(() => { close.current(); return true }) : undefined), [stack])

  return (
    <section ref={ref} tabIndex={-1} className="nx-boards-sheet" data-stack={stack || undefined} aria-label={card?.title ?? t('boards.card')}>
      <header className="nx-stack__head nx-boards-sheet__head" data-back={stack || undefined}>
        {stack && <IconButton label={t('boards.backToBoard')} onClick={onClose}><IChevronLeft /></IconButton>}
        <span className="nx-boards-sheet__crumb">
          {column && <KindDot kind={column.kind} />}
          <span>{column ? `${boardTitle} · ${column.title}` : boardTitle}</span>
        </span>
        {!stack && (
          <div className="nx-stack__acts">
            <IconButton small label={t('boards.close')} tipPlace="below" onClick={onClose}><IX /></IconButton>
          </div>
        )}
      </header>
      {!hasSnap ? (
        <div className="nx-center" aria-busy="true"><Spinner large label={t('boards.loadingCard')} /></div>
      ) : !card ? (
        <div className="nx-empty nx-boards-fill" role="alert">
          <b>{t('boards.unavailable')}</b>
          {t('boards.unavailableBody')}
          <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={onClose}>{t('boards.backToBoard')}</button>
        </div>
      ) : (
        <>
          <div className="nx-boards-sheet__body nx-scroll">
            <TitleField key={card.id} boardId={boardId} card={card} />
            <div className="nx-rows nx-boards-props">
              <ColumnRow boardId={boardId} card={card} />
              <AssigneeRow boardId={boardId} card={card} />
              <DueRow boardId={boardId} card={card} />
            </div>
            <Description boardId={boardId} card={card} />
            <Comments boardId={boardId} cardId={card.id} composer={!stack} />
            <footer className="nx-boards-sheet__foot">
              <span>{t('boards.created', { when: listStamp(card.createdAt, locale), name: author ?? card.createdBy })}</span>
              <button type="button" className="nx-btn nx-btn--sm nx-btn--danger" onClick={() => setAsking(true)}>
                <ITrash />
                {t('boards.deleteCard')}
              </button>
            </footer>
          </div>
          {stack && <CommentComposer boardId={boardId} cardId={card.id} phone />}
          <ConfirmDialog
            open={asking}
            title={t('boards.deleteCardConfirm', { title: card.title })}
            body={t('boards.deleteCardBody')}
            action={t('boards.deleteCard')}
            onClose={() => setAsking(false)}
            onConfirm={async () => {
              await useBoards.getState().deleteCard(boardId, card.id)
              onClose()
            }}
          />
        </>
      )}
    </section>
  )
}
