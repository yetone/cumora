/**
 * A board in the panel: its description and its columns of cards, from the
 * board's snapshot. A card's due date edits in place. Opened from a card
 * link, that card is marked and scrolled into view.
 */
import { useEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useLocale, useT } from '@/lib/i18n'
import { useBoards } from '@/stores/boards'
import type { BoardCard, BoardColumn } from '@/types'
import { dateFormatter } from '../format'
import { haptic } from '../haptics'
import { openPeek } from '../router'
import { cardsIn } from '../sections/boards/model'
import { CardFace, MentionProvider, RichText, useToday } from '../sections/boards/parts'
import { DateField } from '../ui/DateTime'
import { Gone, Waiting } from './parts'

function Card({ boardId, card, kind, asOf, focused }: {
  boardId: string
  card: BoardCard
  kind: BoardColumn['kind']
  asOf: string
  focused: boolean
}) {
  const t = useT()
  const ref = useRef<HTMLElement>(null)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!focused) return
    const timer = window.setTimeout(() => ref.current?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'smooth' }), 80)
    return () => window.clearTimeout(timer)
  }, [focused])

  const save = async (value: string) => {
    if (saving) return
    setSaving(true)
    setFailed(false)
    try {
      await useBoards.getState().patchCard(boardId, card.id, { dueOn: value || null })
    } catch {
      haptic('error')
      setFailed(true)
    } finally {
      setSaving(false)
    }
  }

  const due = (
    <DateField
      value={card.dueOn ?? ''}
      onChange={(v) => void save(v)}
      label={t('boards.dueDate')}
      placeholder={t('boards.addDue')}
      clearable
      disabled={saving}
      className="nx-board__date"
    />
  )
  return (
    <article ref={ref} className="nx-board__card" aria-current={focused || undefined}>
      {focused && <span className="nx-board__opened">{t('panel.openedCard')}</span>}
      <CardFace card={card} kind={kind} asOf={asOf} due={due} onPerson={(id) => openPeek({ kind: 'agent', id })} />
      {failed && <p className="nx-board__error" role="alert">{t('boards.dueSaveFailed')}</p>}
    </article>
  )
}

function Column({ boardId, column, asOf, cardId }: { boardId: string; column: BoardColumn; asOf: string; cardId: string | null }) {
  const t = useT()
  const cards = useBoards(useShallow((s) => cardsIn(s.snapshots[boardId], column.id)))
  return (
    <section className="nx-board__col" aria-label={column.title}>
      <header className="nx-board__col-head">
        <b>{column.title}</b>
        <span className="nx-mono">{cards.length}</span>
      </header>
      <div className="nx-board__cards">
        {cards.length === 0
          ? <p className="nx-board__empty">{t('boards.emptyColumn')}</p>
          : cards.map((card) => <Card key={card.id} boardId={boardId} card={card} kind={column.kind} asOf={asOf} focused={card.id === cardId} />)}
      </div>
    </section>
  )
}

export function BoardPeek({ id, cardId }: { id: string; cardId: string | null }) {
  const t = useT()
  const locale = useLocale()
  const snap = useBoards((s) => s.snapshots[id])
  const [failed, setFailed] = useState(false)
  const asOf = useToday()

  useEffect(() => {
    if (useBoards.getState().snapshots[id]) return
    let live = true
    setFailed(false)
    useBoards.getState().loadBoard(id).catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [id])

  if (!snap) return failed ? <Gone title={t('panel.boardGone')} /> : <Waiting label={t('panel.openingBoard')} />
  const updated = dateFormatter(locale, { month: 'short', day: 'numeric' }).format(new Date(snap.updatedAt))
  return (
    <MentionProvider>
      <div className="nx-board nx-scroll">
        <p className="nx-board__line">{t('panel.boardMeta', { columns: snap.columns.length, cards: snap.cards.length, time: updated })}</p>
        {snap.description && <p className="nx-board__desc"><RichText text={snap.description} /></p>}
        <div className="nx-board__cols">
          {snap.columns.map((col) => <Column key={col.id} boardId={id} column={col} asOf={asOf} cardId={cardId} />)}
        </div>
      </div>
    </MentionProvider>
  )
}
