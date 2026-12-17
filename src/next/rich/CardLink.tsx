import { useT } from '@/lib/i18n'
import { useEffect, useRef } from 'react'
import { useApp } from '@/stores/app'
import { useBoards } from '@/stores/boards'
import { href, navigate } from '../router'
import { useResolvedCardId } from '@/lib/useArtifactId'
import { IBoard } from '../ui/icons'
import type { BoardCardLookup } from '@/types'

export function CardLink({ id: rawId }: { id: string }) {
  const t = useT()
  // Resolve a git-style short id to the full card id (best-effort: cards are
  // only loaded per opened board, so an unopened board's card stays short).
  const id = useResolvedCardId(rawId)
  const view = useApp((s) => s.view)
  const openBoardPeek = useApp((s) => s.openBoardPeek)
  const loadCard = useBoards((s) => s.loadCard)
  const loadingCardId = useBoards((s) => s.loadingCardId)
  const lookup = useBoards((s) => s.cardLookups[id])
  const didRequestCard = useRef(false)

  useEffect(() => {
    if (!lookup && loadingCardId !== id && !didRequestCard.current) {
      didRequestCard.current = true
      void loadCard(id).catch(() => { /* stale or missing card reference */ })
    }
  }, [id, loadCard, loadingCardId, lookup])

  const label = lookup?.card.title.trim() || id

  const open = (resolved: BoardCardLookup) => {
    if (view === 'conversations') openBoardPeek(resolved.board.id, id)
    else navigate(href({ section: 'boards', id: resolved.board.id, params: { card: id } }))
  }

  return (
    <a
      href={`#cards/${id}`}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        if (lookup) {
          open(lookup)
          return
        }
        void loadCard(id)
          .then(open)
          .catch(() => {
            if (view !== 'conversations' && view !== 'boards') navigate(href({ section: 'boards' }))
          })
      }}
      className="nx-artlink"
      title={t('msgview.openCard', { title: id })}
      aria-label={t('msgview.openCard', { title: label })}
    >
      <IBoard aria-hidden />
      <span>{label}</span>
    </a>
  )
}
