/**
 * A board in the panel: its description and its columns of cards, from the
 * board's snapshot. A card's due date edits in place. Opened from a card
 * link, that card is marked and scrolled into view.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocale, useT, type MessageKey } from '@/lib/i18n'
import { boardDueStatus, localCalendarDay, type BoardDueStatus } from '@/lib/board-due-date'
import { useBoards } from '@/stores/boards'
import { useParticipants } from '@/stores/participants'
import type { BoardCard, BoardColumn } from '@/types'
import { dateFormatter } from '../format'
import { haptic } from '../haptics'
import { openPeek } from '../router'
import { Avatar } from '../ui/Avatar'
import { DateField } from '../ui/DateTime'
import { IChat } from '../ui/icons'
import { Gone, Waiting } from './parts'

const DUE: Record<Exclude<BoardDueStatus, 'none'>, MessageKey> = {
  date: 'boards.dueDate',
  today: 'boards.dueToday',
  overdue: 'boards.overdue',
  unclassified: 'boards.pastDueUnclassified',
}

function Card({ boardId, card, kind, asOf, focused }: {
  boardId: string
  card: BoardCard
  kind: BoardColumn['kind']
  asOf: string
  focused: boolean
}) {
  const t = useT()
  const assignee = useParticipants((s) => (card.assigneeId ? s.byId[card.assigneeId] : undefined))
  const ref = useRef<HTMLElement>(null)
  const [saving, setSaving] = useState(false)
  const [failed, setFailed] = useState(false)
  const status = boardDueStatus(card.dueOn, kind, asOf)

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

  return (
    <article ref={ref} className="nx-board__card" aria-current={focused || undefined}>
      {focused && <span className="nx-board__opened">{t('panel.openedCard')}</span>}
      <p className="nx-board__title">{card.title}</p>
      <div className="nx-board__due" data-s={status}>
        {status !== 'none' && <span>{t(DUE[status])}</span>}
        <DateField
          value={card.dueOn ?? ''}
          onChange={(v) => void save(v)}
          label={t('boards.dueDate')}
          placeholder={t('panel.addDue')}
          clearable
          disabled={saving}
          className="nx-board__date"
        />
      </div>
      {failed && <p className="nx-board__error" role="alert">{t('boards.dueSaveFailed')}</p>}
      {(assignee || card.commentCount > 0 || card.mentions.length > 0) && (
        <div className="nx-board__meta">
          {assignee ? (
            <button type="button" className="nx-board__who" onClick={() => openPeek({ kind: 'agent', id: assignee.id })}>
              <Avatar p={assignee} size={16} />
              {assignee.name}
            </button>
          ) : card.mentions.length > 0 && <span>@{card.mentions.slice(0, 2).join(' @')}</span>}
          {card.commentCount > 0 && <span className="nx-board__comments"><IChat />{t('panel.comments', { n: card.commentCount })}</span>}
        </div>
      )}
    </article>
  )
}

export function BoardPeek({ id, cardId }: { id: string; cardId: string | null }) {
  const t = useT()
  const locale = useLocale()
  const snap = useBoards((s) => s.snapshots[id])
  const [failed, setFailed] = useState(false)
  const [asOf, setAsOf] = useState(localCalendarDay)

  useEffect(() => {
    const timer = window.setInterval(() => setAsOf(localCalendarDay()), 60_000)
    return () => window.clearInterval(timer)
  }, [])
  useEffect(() => {
    if (useBoards.getState().snapshots[id]) return
    let live = true
    setFailed(false)
    useBoards.getState().loadBoard(id).catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [id])

  const byColumn = useMemo(() => {
    const m = new Map<string, BoardCard[]>()
    if (!snap) return m
    for (const col of snap.columns) m.set(col.id, [])
    for (const card of snap.cards) m.get(card.columnId)?.push(card)
    for (const cards of m.values()) cards.sort((a, b) => a.position - b.position)
    return m
  }, [snap])

  if (!snap) return failed ? <Gone title={t('panel.boardGone')} /> : <Waiting label={t('panel.openingBoard')} />
  const updated = dateFormatter(locale, { month: 'short', day: 'numeric' }).format(new Date(snap.updatedAt))
  return (
    <div className="nx-board nx-scroll">
      <p className="nx-board__line">{t('panel.boardMeta', { columns: snap.columns.length, cards: snap.cards.length, time: updated })}</p>
      {snap.description && <p className="nx-board__desc">{snap.description}</p>}
      <div className="nx-board__cols">
        {snap.columns.map((col) => {
          const cards = byColumn.get(col.id) ?? []
          return (
            <section key={col.id} className="nx-board__col" aria-label={col.title}>
              <header className="nx-board__col-head">
                <b>{col.title}</b>
                <span className="nx-mono">{cards.length}</span>
              </header>
              <div className="nx-board__cards">
                {cards.length === 0
                  ? <p className="nx-board__empty">{t('panel.emptyColumn')}</p>
                  : cards.map((card) => <Card key={card.id} boardId={id} card={card} kind={col.kind} asOf={asOf} focused={card.id === cardId} />)}
              </div>
            </section>
          )
        })}
      </div>
    </div>
  )
}
