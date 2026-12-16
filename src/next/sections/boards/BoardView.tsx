import {
  createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState,
  type PointerEvent as ReactPointerEvent, type RefObject,
} from 'react'
import { motion } from 'framer-motion'
import { useShallow } from 'zustand/react/shallow'
import { useBoards } from '@/stores/boards'
import { useT } from '@/lib/i18n'
import { isMac } from '@/lib/runtime'
import type { BoardCard, BoardColumn } from '@/types'
import { ConfirmDialog } from '../../chat/RoomDialogs'
import { useHold } from '../../hooks'
import { MeAvatar } from '../../MeAvatar'
import { getRoute, goBack, href, navigate, withRoute } from '../../router'
import { IconButton, Menu, Portal, Spinner, anchorFrom, useCoarse, type MenuAnchor, type MenuEntry } from '../../ui/primitives'
import {
  IArrowDown, IArrowLeft, IArrowRight, IArrowUp, ICheck, IChevronLeft, IMore, IPanelLeft, IPanelRight, IPencil, IPlus, ITrash, IX,
} from '../../ui/icons'
import { errorText } from '../me/parts'
import { useCardDrag } from './drag'
import { cardsIn, nudgeTarget } from './model'
import { CardFace, InlineEdit, KINDS, KindDot, MentionField, RichText, kindLabel, useToday, type Kind } from './parts'

const NO_COLUMNS: BoardColumn[] = []
export const LIBRARY = href({ section: 'library', params: { tab: 'boards' } })

const seen = new Set<string>()
const primed = new Set<string>()

let pushedCard: string | null = null

export function openCard(id: string): void {
  const r = getRoute()
  const open = r.search.get('card')
  if (open === id) return
  if (open === null || pushedCard === open) pushedCard = id
  navigate(withRoute(r, { params: { card: id } }), { replace: open !== null })
}

export function closeCard(): void {
  const r = getRoute()
  const open = r.search.get('card')
  const pushed = open !== null && pushedCard === open
  pushedCard = null
  if (pushed) history.back()
  else navigate(withRoute(r, { params: { card: null } }), { replace: true })
}

const MOVES: Record<string, [number, number]> = {
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
}

interface BoardActions {
  menu: (cardId: string, anchor: MenuAnchor) => void
  nudge: (cardId: string, dCol: number, dIdx: number) => void
  drag: (e: ReactPointerEvent<HTMLElement>, card: BoardCard, index: number) => void
  coarse: boolean
}

const BoardCtx = createContext<BoardActions | null>(null)

type Ask =
  | { kind: 'card'; card: BoardCard }
  | { kind: 'column'; column: BoardColumn; n: number }
  | { kind: 'board' }

const CardTile = memo(function CardTile({ card, kind, asOf, active, index }: { card: BoardCard; kind: Kind; asOf: string; active: boolean; index: number }) {
  const t = useT()
  const ctx = useContext(BoardCtx)!
  const hold = useHold((x, y) => ctx.menu(card.id, { x, y }))
  const [fresh] = useState(() => {
    if (seen.has(card.id)) return false
    seen.add(card.id)
    return true
  })
  return (
    <div
      role="button"
      tabIndex={0}
      aria-current={active || undefined}
      aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight Shift+F10"
      data-card={card.id}
      data-fresh={fresh || undefined}
      className="nx-board__card nx-boards-card"
      onClick={() => openCard(card.id)}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          openCard(card.id)
        } else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
          e.preventDefault()
          ctx.menu(card.id, anchorFrom(e.currentTarget))
        } else if (e.altKey && MOVES[e.key]) {
          e.preventDefault()
          ctx.nudge(card.id, MOVES[e.key][0], MOVES[e.key][1])
        }
      }}
      onPointerDown={(e) => ctx.drag(e, card, index)}
      {...hold}
    >
      <CardFace card={card} kind={kind} asOf={asOf} quiet />
      {!ctx.coarse && (
        <IconButton
          small
          className="nx-boards-card__more"
          label={t('boards.cardMenu')}
          aria-haspopup="menu"
          onClick={(e) => {
            e.stopPropagation()
            ctx.menu(card.id, anchorFrom(e.currentTarget, 'end'))
          }}
        >
          <IMore />
        </IconButton>
      )}
    </div>
  )
})

function CardComposer({ boardId, column, list, onDone }: { boardId: string; column: BoardColumn; list: RefObject<HTMLDivElement>; onDone: () => void }) {
  const t = useT()
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const leave = useRef(false)
  const submit = async (close: boolean) => {
    leave.current = leave.current || close
    if (busy) return
    const title = draft.trim()
    if (!title) {
      if (leave.current) onDone()
      return
    }
    setBusy(true)
    setError(null)
    try {
      await useBoards.getState().addCard(boardId, { columnId: column.id, title })
      setDraft('')
      requestAnimationFrame(() => list.current?.scrollTo({ top: list.current.scrollHeight, behavior: 'smooth' }))
      if (leave.current) { onDone(); return }
    } catch (e) {
      setError(errorText(e))
      leave.current = false
    }
    setBusy(false)
  }
  return (
    <div className="nx-boards-composer">
      <MentionField
        multiline
        enterSubmits
        rows={2}
        autoFocus
        value={draft}
        onChange={setDraft}
        readOnly={busy}
        label={t('boards.cardLabel', { column: column.title })}
        placeholder={t('boards.cardPlaceholder')}
        onSubmit={() => void submit(false)}
        onCancel={onDone}
        onBlur={() => void submit(true)}
      />
      {busy && <Spinner label={t('boards.addCard')} />}
      {error && <span className="nx-boards-error" role="alert">{error}</span>}
    </div>
  )
}

function Cards({ boardId, column, asOf, openId, list }: { boardId: string; column: BoardColumn; asOf: string; openId: string | null; list: RefObject<HTMLDivElement> }) {
  const t = useT()
  const cards = useBoards(useShallow((s) => cardsIn(s.snapshots[boardId], column.id)))
  return (
    <div ref={list} className="nx-boards-col__cards nx-scroll" data-col-list={column.id}>
      {cards.length === 0
        ? <p className="nx-board__empty">{t('boards.emptyColumn')}</p>
        : cards.map((c, i) => <CardTile key={c.id} card={c} kind={column.kind} asOf={asOf} active={c.id === openId} index={i} />)}
    </div>
  )
}

function AddCard({ boardId, column, list }: { boardId: string; column: BoardColumn; list: RefObject<HTMLDivElement> }) {
  const t = useT()
  const [adding, setAdding] = useState(false)
  return (
    <footer className="nx-boards-col__foot">
      {adding ? (
        <CardComposer boardId={boardId} column={column} list={list} onDone={() => setAdding(false)} />
      ) : (
        <button type="button" className="nx-btn nx-btn--sm nx-btn--block nx-boards-col__add" onClick={() => setAdding(true)}>
          <IPlus />
          {t('boards.addCard')}
        </button>
      )}
    </footer>
  )
}

const Column = memo(function Column({ boardId, column, count, asOf, openId, renaming, setRenaming, onMenu }: {
  boardId: string
  column: BoardColumn
  count: number
  asOf: string
  openId: string | null
  renaming: boolean
  setRenaming: (columnId: string | null) => void
  onMenu: (columnId: string, anchor: MenuAnchor) => void
}) {
  const t = useT()
  const list = useRef<HTMLDivElement>(null)
  return (
    <section className="nx-boards-col" data-col={column.id} aria-label={column.title}>
      <header className="nx-boards-col__head">
        <KindDot kind={column.kind} />
        {renaming ? (
          <InlineEdit
            className="nx-boards-col__edit"
            initial={column.title}
            label={t('boards.renameColumn')}
            placeholder={t('boards.columnPlaceholder')}
            onSave={(v) => useBoards.getState().renameColumn(boardId, column.id, v)}
            onDone={() => setRenaming(null)}
          />
        ) : (
          <>
            <button type="button" className="nx-boards-col__title" onClick={() => setRenaming(column.id)}>{column.title}</button>
            <span className="nx-boards-col__count nx-mono">{count}</span>
          </>
        )}
        <IconButton small label={t('boards.columnMenu', { title: column.title })} aria-haspopup="menu" onClick={(e) => onMenu(column.id, anchorFrom(e.currentTarget, 'end'))}>
          <IMore />
        </IconButton>
      </header>
      <Cards boardId={boardId} column={column} asOf={asOf} openId={openId} list={list} />
      <AddCard boardId={boardId} column={column} list={list} />
    </section>
  )
})

function AddColumn({ boardId, open, setOpen, canvas }: { boardId: string; open: boolean; setOpen: (v: boolean) => void; canvas: RefObject<HTMLDivElement> }) {
  const t = useT()
  if (!open) {
    return (
      <button type="button" className="nx-boards-addcol" onClick={() => setOpen(true)}>
        <IPlus />
        {t('boards.addColumn')}
      </button>
    )
  }
  return (
    <div className="nx-boards-addcol nx-boards-addcol--edit">
      <InlineEdit
        label={t('boards.addColumn')}
        placeholder={t('boards.columnPlaceholder')}
        onSave={async (v) => {
          await useBoards.getState().addColumn(boardId, v)
          requestAnimationFrame(() => canvas.current?.scrollTo({ left: canvas.current.scrollWidth, behavior: 'smooth' }))
        }}
        onDone={() => setOpen(false)}
      />
    </div>
  )
}

function PhoneColumn({ boardId, column, count, asOf, openId, renaming, setRenaming, onMenu }: {
  boardId: string
  column: BoardColumn
  count: number
  asOf: string
  openId: string | null
  renaming: boolean
  setRenaming: (columnId: string | null) => void
  onMenu: (columnId: string, anchor: MenuAnchor) => void
}) {
  const t = useT()
  const list = useRef<HTMLDivElement>(null)
  const status = t(kindLabel(column.kind))
  return (
    <section className="nx-boards-pcol" data-col={column.id} aria-label={column.title}>
      <header className="nx-boards-pcol__head">
        <KindDot kind={column.kind} />
        {renaming ? (
          <InlineEdit
            className="nx-boards-col__edit"
            initial={column.title}
            label={t('boards.renameColumn')}
            placeholder={t('boards.columnPlaceholder')}
            onSave={(v) => useBoards.getState().renameColumn(boardId, column.id, v)}
            onDone={() => setRenaming(null)}
          />
        ) : (
          <span className="nx-boards-pcol__line">{t(count === 1 ? 'boards.columnLineOne' : 'boards.columnLine', { status, n: count })}</span>
        )}
        <IconButton label={t('boards.columnMenu', { title: column.title })} aria-haspopup="menu" onClick={(e) => onMenu(column.id, anchorFrom(e.currentTarget, 'end'))}>
          <IMore />
        </IconButton>
      </header>
      <Cards boardId={boardId} column={column} asOf={asOf} openId={openId} list={list} />
      <AddCard boardId={boardId} column={column} list={list} />
    </section>
  )
}

function BoardHeader({ boardId, stack, refreshing, onShowList, onAddColumn, onDelete }: {
  boardId: string
  stack: boolean
  refreshing: boolean
  onShowList?: () => void
  onAddColumn: () => void
  onDelete: () => void
}) {
  const t = useT()
  const title = useBoards((s) => s.snapshots[boardId]?.title ?? s.list.find((b) => b.id === boardId)?.title ?? '')
  const description = useBoards((s) => s.snapshots[boardId]?.description ?? s.list.find((b) => b.id === boardId)?.description ?? '')
  const [editing, setEditing] = useState<'title' | 'description' | null>(null)
  const [anchor, setAnchor] = useState<MenuAnchor | null>(null)
  const entries: MenuEntry[] = [
    { key: 'rename', label: t('boards.rename'), icon: <IPencil />, onSelect: () => setEditing('title') },
    { key: 'description', label: t('boards.editDescription'), icon: <IPencil />, onSelect: () => setEditing('description') },
    { key: 'column', label: t('boards.addColumn'), icon: <IPlus />, onSelect: onAddColumn },
    'sep',
    { key: 'delete', label: t('boards.deleteBoard'), icon: <ITrash />, danger: true, onSelect: onDelete },
  ]
  return (
    <header className="nx-boards-head" data-stack={stack || undefined}>
      {stack && <IconButton label={t('boards.back')} onClick={() => goBack(LIBRARY)}><IChevronLeft /></IconButton>}
      {onShowList && (
        <>
          <MeAvatar phone={false} />
          <IconButton label={t('boards.showList')} tipPlace="below" onClick={onShowList}><IPanelLeft /></IconButton>
        </>
      )}
      <div className="nx-boards-head__text">
        {editing === 'title' ? (
          <InlineEdit
            initial={title}
            label={t('boards.rename')}
            placeholder={t('boards.namePlaceholder')}
            onSave={(v) => useBoards.getState().updateBoard(boardId, { title: v })}
            onDone={() => setEditing(null)}
          />
        ) : (
          <h2 className="nx-boards-head__title"><button type="button" onClick={() => setEditing('title')}>{title}</button></h2>
        )}
        {editing === 'description' ? (
          <InlineEdit
            optional
            initial={description ?? ''}
            label={t('boards.boardDescription')}
            placeholder={t('boards.descriptionPlaceholder')}
            onSave={(v) => useBoards.getState().updateBoard(boardId, { description: v })}
            onDone={() => setEditing(null)}
          />
        ) : editing === null && (description ? (
          <p className="nx-boards-head__desc">
            <span className="nx-boards-head__desc-text"><RichText text={description} /></span>
            {!stack && <IconButton small className="nx-boards-head__edit" label={t('boards.editDescription')} onClick={() => setEditing('description')}><IPencil /></IconButton>}
          </p>
        ) : !stack && (
          <button type="button" className="nx-boards-head__add" onClick={() => setEditing('description')}>{t('boards.addDescription')}</button>
        ))}
      </div>
      {refreshing && <Spinner label={t('boards.refreshing')} />}
      {!stack && (
        <button type="button" className="nx-btn nx-btn--sm nx-btn--outline" onClick={onAddColumn}>
          <IPlus />
          {t('boards.addColumn')}
        </button>
      )}
      <IconButton
        label={t('boards.boardMenu')}
        tipPlace="below"
        ring={stack}
        aria-haspopup="menu"
        onClick={(e) => setAnchor(anchor ? null : anchorFrom(e.currentTarget, 'end'))}
      >
        <IMore />
      </IconButton>
      <Menu open={anchor !== null} anchor={anchor} onClose={() => setAnchor(null)} entries={entries} />
    </header>
  )
}

function BoardSkeleton() {
  return (
    <div className="nx-boards-canvas" aria-busy="true">
      {[3, 1, 2].map((n, i) => (
        <div key={i} className="nx-boards-col nx-boards-col--skel">
          <span className="nx-skel nx-boards-skel-title" />
          {Array.from({ length: n }, (_, j) => <span key={j} className="nx-skel nx-boards-skel-card" />)}
        </div>
      ))}
    </div>
  )
}

function countsOf(cards: BoardCard[] | undefined): Record<string, number> {
  const out: Record<string, number> = {}
  for (const c of cards ?? []) out[c.columnId] = (out[c.columnId] ?? 0) + 1
  return out
}

export function BoardView({ boardId, cardId, stack, onShowList }: { boardId: string; cardId: string | null; stack: boolean; onShowList?: () => void }) {
  const t = useT()
  const coarse = useCoarse()
  const hasSnap = useBoards((s) => Boolean(s.snapshots[boardId]))
  const columns = useBoards((s) => s.snapshots[boardId]?.columns ?? NO_COLUMNS)
  const title = useBoards((s) => s.snapshots[boardId]?.title ?? '')
  const counts = useBoards(useShallow((s) => countsOf(s.snapshots[boardId]?.cards)))
  const openColumn = useBoards((s) => (cardId ? s.snapshots[boardId]?.cards.find((c) => c.id === cardId)?.columnId ?? null : null))
  const asOf = useToday()
  const canvas = useRef<HTMLDivElement>(null)
  const [load, setLoad] = useState<{ status: 'loading' | 'ready' | 'error'; error: string }>({ status: 'loading', error: '' })
  const [notice, setNotice] = useState<string | null>(null)
  const [said, setSaid] = useState('')
  const [menu, setMenu] = useState<{ id: string; anchor: MenuAnchor } | null>(null)
  const [colMenu, setColMenu] = useState<{ id: string; anchor: MenuAnchor } | null>(null)
  const [renamingCol, setRenamingCol] = useState<string | null>(null)
  const [addingColumn, setAddingColumn] = useState(false)
  const [ask, setAsk] = useState<Ask | null>(null)
  const [phoneCol, setPhoneCol] = useState<string | null>(null)
  const tabs = useRef<HTMLDivElement>(null)

  const reload = useCallback(() => {
    setLoad({ status: 'loading', error: '' })
    useBoards.getState().loadBoard(boardId).then(
      () => setLoad({ status: 'ready', error: '' }),
      (e) => setLoad({ status: 'error', error: errorText(e) }),
    )
  }, [boardId])
  useEffect(reload, [reload])

  if (hasSnap && !primed.has(boardId)) {
    primed.add(boardId)
    for (const c of useBoards.getState().snapshots[boardId]?.cards ?? []) seen.add(c.id)
  }

  const moveTo = useCallback((id: string, to: string, index: number) => {
    useBoards.getState().moveCardOptimistic(boardId, id, to, index).catch((e) => {
      setSaid('')
      setNotice(errorText(e))
    })
    const snap = useBoards.getState().snapshots[boardId]
    const list = cardsIn(snap, to)
    const col = snap?.columns.find((c) => c.id === to)
    setSaid(t('boards.moved', { column: col?.title ?? '', pos: list.findIndex((c) => c.id === id) + 1, total: list.length }))
    if (stack) setPhoneCol(to)
    else requestAnimationFrame(() => canvas.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(id)}"]`)?.focus())
  }, [boardId, stack, t])

  const nudge = useCallback((id: string, dCol: number, dIdx: number) => {
    const snap = useBoards.getState().snapshots[boardId]
    const card = snap?.cards.find((c) => c.id === id)
    if (!snap || !card) return
    const index = cardsIn(snap, card.columnId).findIndex((c) => c.id === id)
    const target = nudgeTarget(snap.columns.map((c) => c.id), countsOf(snap.cards), card.columnId, index, dCol, dIdx)
    if (target) moveTo(id, target.to, target.index)
  }, [boardId, moveTo])

  const snapshot = useBoards((s) => s.snapshots[boardId])
  const drag = useCardDrag(canvas, (card, to, index) => moveTo(card.id, to, index), snapshot)
  const actions = useMemo<BoardActions>(
    () => ({ menu: (id, anchor) => setMenu({ id, anchor }), nudge, drag: drag.onPointerDown, coarse }),
    [nudge, drag.onPointerDown, coarse],
  )

  const lastOpen = useRef<string | null>(null)
  useEffect(() => {
    if (!cardId) {
      const id = lastOpen.current
      lastOpen.current = null
      if (id && !stack) canvas.current?.querySelector<HTMLElement>(`[data-card="${CSS.escape(id)}"]`)?.focus({ preventScroll: true })
      return
    }
    lastOpen.current = cardId
    if (!stack) canvas.current?.querySelector(`[data-card="${CSS.escape(cardId)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'smooth' })
  }, [cardId, hasSnap, stack])

  const menuCard = useBoards((s) => (menu ? s.snapshots[boardId]?.cards.find((c) => c.id === menu.id) : undefined))
  const entries = useMemo<MenuEntry[]>(() => {
    if (!menuCard) return []
    const snap = useBoards.getState().snapshots[boardId]
    const here = cardsIn(snap, menuCard.columnId)
    const idx = here.findIndex((c) => c.id === menuCard.id)
    const alt = isMac ? '⌥' : 'Alt+'
    const steps: MenuEntry[] = [
      ...(idx > 0 ? [{ key: 'up', label: t('boards.moveUp'), icon: <IArrowUp />, shortcut: `${alt}↑`, onSelect: () => nudge(menuCard.id, 0, -1) }] : []),
      ...(idx < here.length - 1 ? [{ key: 'down', label: t('boards.moveDown'), icon: <IArrowDown />, shortcut: `${alt}↓`, onSelect: () => nudge(menuCard.id, 0, 1) }] : []),
    ]
    return [
      ...(stack ? [{ label: menuCard.title }] : []),
      { key: 'open', label: t('boards.open'), icon: <IPanelRight />, onSelect: () => openCard(menuCard.id) },
      'sep',
      { label: t('boards.moveTo') },
      ...columns.map((col): MenuEntry => ({
        key: `to-${col.id}`,
        label: col.title,
        icon: col.id === menuCard.columnId ? <ICheck /> : <KindDot kind={col.kind} />,
        detail: col.id === menuCard.columnId ? undefined : <span className="nx-mono">{counts[col.id] ?? 0}</span>,
        onSelect: () => { if (col.id !== menuCard.columnId) moveTo(menuCard.id, col.id, cardsIn(snap, col.id).length) },
      })),
      ...(steps.length ? ['sep' as const, ...steps] : []),
      'sep',
      { key: 'delete', label: t('boards.deleteCard'), icon: <ITrash />, danger: true, onSelect: () => setAsk({ kind: 'card', card: menuCard }) },
    ]
  }, [menuCard, columns, counts, boardId, stack, t, moveTo, nudge])

  const openColumnMenu = useCallback((id: string, anchor: MenuAnchor) => setColMenu({ id, anchor }), [])
  const menuCol = colMenu ? columns.find((c) => c.id === colMenu.id) : undefined
  const colEntries = useMemo<MenuEntry[]>(() => {
    if (!menuCol) return []
    const at = columns.indexOf(menuCol)
    const move = (to: number) => useBoards.getState().moveColumn(boardId, menuCol.id, to).catch((e) => setNotice(errorText(e)))
    const remove = () => {
      const n = cardsIn(useBoards.getState().snapshots[boardId], menuCol.id).length
      if (n > 0) setAsk({ kind: 'column', column: menuCol, n })
      else useBoards.getState().deleteColumn(boardId, menuCol.id).catch((e) => setNotice(errorText(e)))
    }
    return [
      { key: 'rename', label: t('boards.renameColumn'), icon: <IPencil />, onSelect: () => setRenamingCol(menuCol.id) },
      'sep',
      { label: t('boards.status') },
      ...KINDS.map((k): MenuEntry => ({
        key: `kind-${k ?? 'none'}`,
        label: t(kindLabel(k)),
        icon: menuCol.kind === k ? <ICheck /> : <KindDot kind={k} />,
        onSelect: () => { useBoards.getState().setColumnKind(boardId, menuCol.id, k).catch((e) => setNotice(errorText(e))) },
      })),
      ...(columns.length > 1 ? ['sep' as const] : []),
      ...(at > 0 ? [{ key: 'left', label: t('boards.moveLeft'), icon: <IArrowLeft />, onSelect: () => { void move(at - 1) } }] : []),
      ...(at < columns.length - 1 ? [{ key: 'right', label: t('boards.moveRight'), icon: <IArrowRight />, onSelect: () => { void move(at + 1) } }] : []),
      'sep',
      { key: 'delete', label: t('boards.deleteColumn'), icon: <ITrash />, danger: true, onSelect: remove },
    ]
  }, [menuCol, columns, boardId, t])

  const addColumn = () => {
    setAddingColumn(true)
    if (!stack) requestAnimationFrame(() => canvas.current?.scrollTo({ left: canvas.current.scrollWidth, behavior: 'smooth' }))
  }

  const confirm = ask?.kind === 'card'
    ? { title: t('boards.deleteCardConfirm', { title: ask.card.title }), body: t('boards.deleteCardBody'), action: t('boards.deleteCard') }
    : ask?.kind === 'column'
      ? { title: t('boards.deleteColumnConfirm', { title: ask.column.title }), body: ask.n === 1 ? t('boards.deleteColumnBodyOne') : t('boards.deleteColumnBody', { n: ask.n }), action: t('boards.deleteColumn') }
      : { title: t('boards.deleteBoardConfirm', { title }), body: t('boards.deleteBoardBody'), action: t('boards.deleteBoard') }
  const runAsk = async () => {
    if (!ask) return
    const s = useBoards.getState()
    if (ask.kind === 'card') {
      await s.deleteCard(boardId, ask.card.id)
      if (getRoute().search.get('card') === ask.card.id) closeCard()
    } else if (ask.kind === 'column') {
      await s.deleteColumn(boardId, ask.column.id)
    } else {
      await s.deleteBoard(boardId)
      if (stack) goBack(LIBRARY)
      else navigate(href({ section: 'boards' }), { replace: true })
    }
  }

  const shownColumn = columns.find((c) => c.id === phoneCol) ?? columns.find((c) => c.id === openColumn) ?? columns[0]
  const shownId = shownColumn?.id
  useEffect(() => {
    tabs.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [shownId])
  let body: JSX.Element
  if (!hasSnap && load.status === 'error') {
    body = (
      <div className="nx-empty nx-boards-fill" role="alert">
        <b>{t('boards.boardFailed')}</b>
        {load.error}
        <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={reload}>{t('boards.retry')}</button>
      </div>
    )
  } else if (!hasSnap) {
    body = <BoardSkeleton />
  } else if (stack) {
    body = (
      <>
        <div ref={tabs} className="nx-boards-tabs nx-scroll" role="tablist" aria-label={t('boards.columns')}>
          {columns.map((col) => (
            <button
              key={col.id}
              type="button"
              role="tab"
              className="nx-boards-tab"
              aria-selected={col.id === shownColumn?.id}
              onClick={() => setPhoneCol(col.id)}
            >
              <KindDot kind={col.kind} />
              <span>{col.title}</span>
              <span className="nx-mono">{counts[col.id] ?? 0}</span>
            </button>
          ))}
          <button type="button" className="nx-boards-tab" aria-label={t('boards.addColumn')} onClick={addColumn}><IPlus /></button>
        </div>
        {addingColumn && (
          <div className="nx-boards-pcol__new">
            <InlineEdit
              label={t('boards.addColumn')}
              placeholder={t('boards.columnPlaceholder')}
              onSave={async (v) => {
                await useBoards.getState().addColumn(boardId, v)
                const cols = useBoards.getState().snapshots[boardId]?.columns ?? []
                setPhoneCol(cols[cols.length - 1]?.id ?? null)
              }}
              onDone={() => setAddingColumn(false)}
            />
          </div>
        )}
        <div ref={canvas} className="nx-boards-pcanvas">
          {shownColumn && (
            <PhoneColumn
              key={shownColumn.id}
              boardId={boardId}
              column={shownColumn}
              count={counts[shownColumn.id] ?? 0}
              asOf={asOf}
              openId={cardId}
              renaming={renamingCol === shownColumn.id}
              setRenaming={setRenamingCol}
              onMenu={openColumnMenu}
            />
          )}
        </div>
      </>
    )
  } else {
    body = (
      <div ref={canvas} className="nx-boards-canvas nx-scroll">
        {columns.map((col) => (
          <Column
            key={col.id}
            boardId={boardId}
            column={col}
            count={counts[col.id] ?? 0}
            asOf={asOf}
            openId={cardId}
            renaming={renamingCol === col.id}
            setRenaming={setRenamingCol}
            onMenu={openColumnMenu}
          />
        ))}
        <AddColumn boardId={boardId} open={addingColumn} setOpen={setAddingColumn} canvas={canvas} />
      </div>
    )
  }

  const carry = drag.carry
  const carryKind = carry ? columns.find((c) => c.id === carry.card.columnId)?.kind ?? null : null
  return (
    <BoardCtx.Provider value={actions}>
      <section className="nx-boards-board" data-stack={stack || undefined} aria-label={title}>
        <BoardHeader
          boardId={boardId}
          stack={stack}
          refreshing={hasSnap && load.status === 'loading'}
          onShowList={onShowList}
          onAddColumn={addColumn}
          onDelete={() => setAsk({ kind: 'board' })}
        />
        {notice && (
          <div className="nx-boards-notice" role="alert">
            <span>{notice}</span>
            <IconButton small label={t('boards.dismiss')} onClick={() => setNotice(null)}><IX /></IconButton>
          </div>
        )}
        {hasSnap && load.status === 'error' && (
          <div className="nx-boards-notice" role="alert">
            <span>{t('boards.refreshFailed', { error: load.error })}</span>
            <button type="button" className="nx-btn nx-btn--sm nx-btn--outline" onClick={reload}>{t('boards.retry')}</button>
          </div>
        )}
        {body}
        <div className="nx-sr" aria-live="polite">{said}</div>
        <Menu open={menu !== null && menuCard !== undefined} anchor={menu?.anchor ?? null} onClose={() => setMenu(null)} entries={entries} />
        <Menu open={menuCol !== undefined} anchor={colMenu?.anchor ?? null} onClose={() => setColMenu(null)} entries={colEntries} />
        <ConfirmDialog open={ask !== null} title={confirm.title} body={confirm.body} action={confirm.action} onClose={() => setAsk(null)} onConfirm={runAsk} />
        {carry && (
          <Portal>
            <motion.div className="nx-boards-ghost" style={{ x: carry.x, y: carry.y, width: carry.w }} aria-hidden>
              <div className="nx-board__card nx-boards-card nx-boards-card--lifted"><CardFace card={carry.card} kind={carryKind} asOf={asOf} quiet /></div>
            </motion.div>
          </Portal>
        )}
      </section>
    </BoardCtx.Provider>
  )
}
