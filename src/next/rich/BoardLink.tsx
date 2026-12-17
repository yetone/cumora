import { useT } from '@/lib/i18n'
import { useEffect, useRef } from 'react'
import { useApp } from '@/stores/app'
import { useBoards } from '@/stores/boards'
import { href, navigate } from '../router'
import { useResolvedBoardId } from '@/lib/useArtifactId'
import { IBoard } from '../ui/icons'

export function BoardLink({ id: rawId }: { id: string }) {
  const t = useT()
  // Resolve a git-style short id (e.g. `board-ab12`) to the full board id.
  const id = useResolvedBoardId(rawId)
  const view = useApp((s) => s.view)
  const openBoardPeek = useApp((s) => s.openBoardPeek)
  const loadList = useBoards((s) => s.loadList)
  const loadingList = useBoards((s) => s.loadingList)
  const summary = useBoards((s) => s.list.find((b) => b.id === id))
  const snapshot = useBoards((s) => s.snapshots[id])
  const label = snapshot?.title?.trim() || summary?.title?.trim() || id
  const didRequestList = useRef(false)

  useEffect(() => {
    if (!summary && !loadingList && !didRequestList.current) {
      didRequestList.current = true
      void loadList().catch(() => { /* stale or missing board reference */ })
    }
  }, [loadList, loadingList, summary])

  return (
    <a
      href={`#boards/${id}`}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        if (view === 'conversations') openBoardPeek(id)
        else navigate(href({ section: 'boards', id }))
      }}
      className="nx-artlink"
      title={t('msgview.openBoard', { title: id })}
      aria-label={t('msgview.openBoard', { title: label })}
    >
      <IBoard aria-hidden />
      <span>{label}</span>
    </a>
  )
}
