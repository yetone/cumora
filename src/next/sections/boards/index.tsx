import { useCallback, useEffect, useRef, useState } from 'react'
import { AnimatePresence, motion, useTransform } from 'framer-motion'
import { useSwipeBackProps } from '@/mobile/useSwipeBack'
import { useT } from '@/lib/i18n'
import { useResizableWidth } from '@/lib/useResizableWidth'
import { useAuth } from '@/stores/auth'
import { useBoards } from '@/stores/boards'
import { goBack, href, navigate, useRoute, type Route } from '../../router'
import { INERT, IconButton, SPRING_SHEET, Spinner, useMedia } from '../../ui/primitives'
import { IBoard, IChevronLeft, IPlus } from '../../ui/icons'
import { errorText } from '../me/parts'
import { BoardList, type ListLoad } from './BoardList'
import { BoardView, LIBRARY, closeCard } from './BoardView'
import { CardSheet } from './CardSheet'
import { MentionProvider } from './parts'

const LAST_BOARD_KEY = 'nx.lastBoard'

function useListLoad(): ListLoad {
  const epoch = useAuth((s) => s.contextEpoch)
  const [state, setState] = useState<{ status: ListLoad['status']; error: string }>({ status: 'loading', error: '' })
  const seq = useRef(0)
  const retry = useCallback(() => {
    const n = ++seq.current
    setState({ status: 'loading', error: '' })
    useBoards.getState().loadList().then(
      () => { if (seq.current === n) setState({ status: 'ready', error: '' }) },
      (e) => { if (seq.current === n) setState({ status: 'error', error: errorText(e) }) },
    )
  }, [])
  useEffect(retry, [retry, epoch])
  return { ...state, retry }
}

function useLastBoardsRoute(): Route {
  const live = useRoute()
  const last = useRef(live)
  if (live.section === 'boards') last.current = live
  return last.current
}

function useDefaultBoard(stack: boolean): void {
  const route = useRoute()
  const first = useBoards((s) => s.list[0]?.id ?? null)
  const here = route.section === 'boards'
  useEffect(() => {
    if (!here) return
    if (route.id) {
      localStorage.setItem(LAST_BOARD_KEY, route.id)
      return
    }
    if (stack || !first) return
    const last = localStorage.getItem(LAST_BOARD_KEY)
    const id = useBoards.getState().list.some((b) => b.id === last) ? last : first
    navigate(href({ section: 'boards', id }), { replace: true })
  }, [here, route.id, stack, first])
}

function useWidth(): number {
  const [w, setW] = useState(() => window.innerWidth)
  useEffect(() => {
    const on = () => setW(window.innerWidth)
    window.addEventListener('resize', on)
    return () => window.removeEventListener('resize', on)
  }, [])
  return w
}

function NoBoard({ load, onCreate }: { load: ListLoad; onCreate: () => void }) {
  const t = useT()
  const count = useBoards((s) => s.list.length)
  if (count > 0) return <section className="nx-boards-board" />
  return (
    <section className="nx-boards-board nx-boards-board--empty">
      {load.status === 'loading' ? (
        <Spinner large label={t('boards.loading')} />
      ) : load.status === 'error' ? (
        <div className="nx-empty" role="alert">
          <b>{t('boards.loadFailed')}</b>
          {load.error}
          <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={load.retry}>{t('boards.retry')}</button>
        </div>
      ) : (
        <div className="nx-empty">
          <span className="nx-boards-empty-icon"><IBoard /></span>
          <b>{t('boards.empty')}</b>
          {t('boards.emptyBody')}
          <button type="button" className="nx-btn nx-btn--primary nx-btn--sm" onClick={onCreate}>
            <IPlus />
            {t('boards.createFirst')}
          </button>
        </div>
      )}
    </section>
  )
}

function NotFound({ stack }: { stack: boolean }) {
  const t = useT()
  return (
    <section className="nx-boards-board" data-stack={stack || undefined}>
      {stack && (
        <header className="nx-boards-head" data-stack>
          <IconButton label={t('boards.back')} onClick={() => goBack(LIBRARY)}><IChevronLeft /></IconButton>
        </header>
      )}
      <div className="nx-empty nx-boards-fill" role="alert">
        <span className="nx-boards-empty-icon"><IBoard /></span>
        <b>{t('boards.notFound')}</b>
        {t('boards.notFoundBody')}
        <button
          type="button"
          className="nx-btn nx-btn--outline nx-btn--sm"
          onClick={() => (stack ? goBack(LIBRARY) : navigate(href({ section: 'boards' }), { replace: true }))}
        >
          {t(stack ? 'boards.back' : 'boards.openLatest')}
        </button>
      </div>
    </section>
  )
}

function useGone(boardId: string | null, load: ListLoad): boolean {
  const listed = useBoards((s) => boardId !== null && s.list.some((b) => b.id === boardId))
  return boardId !== null && load.status === 'ready' && !listed
}

function Wide({ route, load }: { route: Route; load: ListLoad }) {
  const boardId = route.id
  const cardId = boardId ? route.search.get('card') : null
  const gone = useGone(boardId, load)
  const roomy = useMedia('(min-width: 1440px)')
  const [shown, setShown] = useState(false)
  const [creating, setCreating] = useState(false)
  const { width, onResizeStart } = useResizableWidth('sidebar:boards', 280, { min: 220, max: 480 })
  useEffect(() => { if (!cardId) setShown(false) }, [cardId])
  const docked = cardId !== null && !gone
  const folded = docked && !roomy && !shown
  const columns = [folded ? null : `${width}px`, 'minmax(0, 1fr)', docked ? '400px' : null].filter(Boolean).join(' ')
  return (
    <div className="nx-boards" style={{ gridTemplateColumns: columns }}>
      <div style={{ display: folded ? 'none' : 'contents' }}>
        <BoardList
          activeId={boardId}
          load={load}
          creating={creating}
          setCreating={setCreating}
          onResizeStart={onResizeStart}
          onHide={docked && !roomy ? () => setShown(false) : undefined}
        />
      </div>
      {gone ? <NotFound stack={false} />
        : boardId ? <BoardView key={boardId} boardId={boardId} cardId={cardId} stack={false} onShowList={folded ? () => setShown(true) : undefined} />
          : <NoBoard load={load} onCreate={() => setCreating(true)} />}
      {docked && boardId && (
        <div className="nx-boards-dock">
          <CardSheet key={cardId} boardId={boardId} cardId={cardId} stack={false} onClose={closeCard} />
        </div>
      )}
    </div>
  )
}

function Stack({ route, load }: { route: Route; load: ListLoad }) {
  const w = useWidth()
  const boardId = route.id
  const cardId = boardId ? route.search.get('card') : null
  const gone = useGone(boardId, load)
  const swipe = useSwipeBackProps(closeCard)
  const baseX = useTransform(swipe.x, (v) => -w * 0.3 + (Math.min(v, w) / w) * w * 0.3)
  if (!boardId) return null
  const open = cardId !== null && !gone
  return (
    <div className="nx-boards-stack">
      <motion.div className="nx-boards-stack__base" style={{ x: open ? baseX : 0 }} {...(open ? INERT : {})}>
        {gone ? <NotFound stack /> : <BoardView key={boardId} boardId={boardId} cardId={cardId} stack />}
      </motion.div>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key="card"
            className="nx-boards-stack__pushed"
            initial={{ x: w }}
            animate={{ x: 0 }}
            exit={{ x: w }}
            transition={SPRING_SHEET}
            {...swipe.props}
            style={{ ...swipe.props.style, zIndex: 1 }}
          >
            <CardSheet key={cardId} boardId={boardId} cardId={cardId} stack onClose={closeCard} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

export function BoardsSection({ stack }: { stack: boolean }) {
  const route = useLastBoardsRoute()
  const load = useListLoad()
  useDefaultBoard(stack)
  return (
    <MentionProvider>
      {stack ? <Stack route={route} load={load} /> : <Wide route={route} load={load} />}
    </MentionProvider>
  )
}
