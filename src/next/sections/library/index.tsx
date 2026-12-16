/**
 * The phone's Library: documents and boards, one tab at a time. A document
 * opens in the panel sheet over it; a board opens as its own screen.
 */
import { useState, type ReactNode } from 'react'
import { Virtuoso } from 'react-virtuoso'
import { useT, type MessageKey } from '@/lib/i18n'
import { useBoards } from '@/stores/boards'
import { useDocuments } from '@/stores/documents'
import { useListLoad, type ListLoad } from '../../hooks'
import { MeAvatar } from '../../MeAvatar'
import { getRoute, href, navigate, useRoute } from '../../router'
import { libraryTabOf, type LibraryTab } from '../../TabBar'
import { IconButton, Segmented, Spinner } from '../../ui/primitives'
import { IBoard, IDoc, IPlus } from '../../ui/icons'
import { errorText } from '../me/parts'
import { loadBoards } from '../boards'
import { BoardRow } from '../boards/BoardList'
import { loadDocs } from '../docs'
import { DocRow } from '../docs/parts'
import './library.css'

const docHref = (id: string) => href({ section: 'library', stack: [{ kind: 'doc', id }], params: { tab: 'documents' } })

interface Ctx { load: ListLoad; error: string; failed: MessageKey }

function ListHead({ context }: { context: Ctx }) {
  return (
    <>
      <div className="nx-sidebar__clear" />
      <Notes {...context} />
    </>
  )
}
const Foot = () => <div className="nx-library__foot" />
const LIST_PARTS = { Header: ListHead, Footer: Foot }

function Skeleton() {
  return (
    <div className="nx-library__body" aria-busy="true">
      {Array.from({ length: 6 }, (_, i) => (
        <div key={i} className="nx-room nx-room--skel">
          <span className="nx-skel nx-room-glyph" />
          <span className="nx-room__main">
            <span className="nx-skel" style={{ width: '55%', height: 14 }} />
            <span className="nx-skel" style={{ width: '35%', height: 12 }} />
          </span>
        </div>
      ))}
    </div>
  )
}

function State({ children, alert }: { children: ReactNode; alert?: boolean }) {
  return <div className="nx-library__body nx-empty" role={alert ? 'alert' : undefined}>{children}</div>
}

/** What a tab shows while its list is not on screen yet, or is empty. */
function Gate({ count, load, loaded, error, failed, empty, children }: {
  failed: MessageKey
  count: number
  load: ListLoad
  loaded: boolean
  error: string
  empty: ReactNode
  children: ReactNode
}) {
  const t = useT()
  if (count === 0 && !loaded && load.status === 'loading') return <Skeleton />
  if (count === 0 && load.status === 'error') {
    return (
      <State alert>
        <b>{t(failed)}</b>
        {load.error}
        <button type="button" className="nx-btn nx-btn--outline" onClick={load.retry}>{t('common.tryAgain')}</button>
      </State>
    )
  }
  if (count === 0) return <State>{empty}{error && <p className="nx-form__error" role="alert">{error}</p>}</State>
  return <>{children}</>
}

function Notes({ load, error, failed }: Ctx) {
  const t = useT()
  return (
    <>
      {load.status === 'error' && (
        <p className="nx-library__note" role="alert">
          <span>{t(failed)}</span>
          <button type="button" className="nx-btn nx-btn--sm" onClick={load.retry}>{t('common.tryAgain')}</button>
        </p>
      )}
      {error && <p className="nx-library__note" role="alert"><span>{error}</span></p>}
    </>
  )
}

interface TabProps { load: ListLoad; error: string; onCreate: () => void }

function Docs({ load, error, onCreate }: TabProps) {
  const t = useT()
  const list = useDocuments((s) => s.list)
  const loaded = useDocuments((s) => s.loaded)
  return (
    <Gate
      count={list.length}
      load={load}
      loaded={loaded}
      error={error}
      failed="docs.loadFailed"
      empty={(
        <>
          <span className="nx-library__icon"><IDoc /></span>
          <b>{t('docs.empty')}</b>
          {t('docs.emptyBody')}
          <button type="button" className="nx-btn nx-btn--primary" onClick={onCreate}><IPlus />{t('docs.createFirst')}</button>
        </>
      )}
    >
      <Virtuoso
        className="nx-library__rows nx-scroll"
        data={list}
        context={{ load, error, failed: 'docs.loadFailed' }}
        components={LIST_PARTS}
        computeItemKey={(_, d) => d.id}
        itemContent={(_, d) => <DocRow doc={d} to={docHref(d.id)} active={false} />}
      />
    </Gate>
  )
}

function Boards({ load, error, onCreate }: TabProps) {
  const t = useT()
  const list = useBoards((s) => s.list)
  return (
    <Gate
      count={list.length}
      load={load}
      loaded={load.status !== 'loading'}
      error={error}
      failed="boards.loadFailed"
      empty={(
        <>
          <span className="nx-library__icon"><IBoard /></span>
          <b>{t('boards.empty')}</b>
          {t('boards.emptyBody')}
          <button type="button" className="nx-btn nx-btn--primary" onClick={onCreate}><IPlus />{t('boards.createFirst')}</button>
        </>
      )}
    >
      <Virtuoso
        className="nx-library__rows nx-scroll"
        data={list}
        context={{ load, error, failed: 'boards.loadFailed' }}
        components={LIST_PARTS}
        computeItemKey={(_, b) => b.id}
        itemContent={(_, b) => <div className="nx-library__item"><BoardRow b={b} active={false} /></div>}
      />
    </Gate>
  )
}

function Shell({ tab, load, count, children, onCreate, creating }: {
  tab: LibraryTab
  load: ListLoad
  count: number
  creating: boolean
  onCreate: () => void
  children: ReactNode
}) {
  const t = useT()
  return (
    <section className="nx-sidebar nx-library" data-phone aria-label={t(tab === 'documents' ? 'nav.docs' : 'nav.boards')}>
      <header className="nx-sidebar__head">
        <MeAvatar phone />
        {(creating || (load.status === 'loading' && count > 0)) && <Spinner label={t(creating ? 'library.creating' : tab === 'documents' ? 'docs.refreshing' : 'boards.refreshing')} />}
        <Segmented
          label={t('library.label')}
          value={tab}
          onChange={(next) => navigate(href({ section: 'library', params: { tab: next } }), { replace: true })}
          items={[{ key: 'documents', label: t('nav.docs') }, { key: 'boards', label: t('nav.boards') }]}
        />
        <IconButton ring label={t(tab === 'documents' ? 'docs.newDocument' : 'boards.new')} disabled={creating} onClick={onCreate}>
          <IPlus />
        </IconButton>
      </header>
      {children}
    </section>
  )
}

function useCreate(tab: LibraryTab) {
  const t = useT()
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  const create = () => {
    if (creating) return
    setCreating(true)
    setError('')
    const made = tab === 'documents'
      ? useDocuments.getState().create({ title: t('docs.untitled') }).then((d) => { if (getRoute().section === 'library') navigate(docHref(d.id)) })
      : useBoards.getState().createBoard(t('boards.untitled')).then((id) => { if (getRoute().section === 'library') navigate(href({ section: 'boards', id })) })
    made.catch((e) => setError(t('library.createFailed', { msg: errorText(e) }))).finally(() => setCreating(false))
  }
  return { creating, error, create }
}

function DocsLibrary() {
  const load = useListLoad(loadDocs)
  const { creating, error, create } = useCreate('documents')
  const count = useDocuments((s) => s.list.length)
  return <Shell tab="documents" load={load} count={count} creating={creating} onCreate={create}><Docs load={load} error={error} onCreate={create} /></Shell>
}

function BoardsLibrary() {
  const load = useListLoad(loadBoards)
  const { creating, error, create } = useCreate('boards')
  const count = useBoards((s) => s.list.length)
  return <Shell tab="boards" load={load} count={count} creating={creating} onCreate={create}><Boards load={load} error={error} onCreate={create} /></Shell>
}

export function LibrarySection() {
  return libraryTabOf(useRoute()) === 'documents' ? <DocsLibrary key="documents" /> : <BoardsLibrary key="boards" />
}
