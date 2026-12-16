import { useEffect, useMemo, useRef, useState } from 'react'
import { Virtuoso } from 'react-virtuoso'
import { ResizeHandle } from '@/components/ResizeHandle'
import { useT } from '@/lib/i18n'
import { useResizableWidth } from '@/lib/useResizableWidth'
import { useDocuments } from '@/stores/documents'
import { useListLoad, type ListLoad } from '../../hooks'
import { MeAvatar } from '../../MeAvatar'
import { getRoute, linkClick, navigate, useRoute, withRoute, type Route } from '../../router'
import { IconButton, Menu, Spinner, useMenu } from '../../ui/primitives'
import { ICheck, IDoc, IListFilter, IPlus, ISearch } from '../../ui/icons'
import { errorText } from '../me/parts'
import { DocEditor } from './Editor'
import { DocRow } from './parts'

type Sort = 'recent' | 'title'

export const loadDocs = () => useDocuments.getState().reload()

function useCreateDoc(): { creating: boolean; error: string; create: () => void } {
  const t = useT()
  const [creating, setCreating] = useState(false)
  const [error, setError] = useState('')
  const create = () => {
    if (creating) return
    setCreating(true)
    setError('')
    useDocuments.getState().create({ title: t('docs.untitled') }).then(
      (d) => navigate(withRoute(getRoute(), { id: d.id })),
      (e) => setError(t('docs.createFailed', { msg: errorText(e) })),
    ).finally(() => setCreating(false))
  }
  return { creating, error, create }
}

/** The document the URL names; with none, the newest. A document deleted while open gives way to the newest. */
function useDefaultDoc(route: Route, load: ListLoad, here: boolean): void {
  const list = useDocuments((s) => s.list)
  const loaded = useDocuments((s) => s.loaded)
  const docId = route.id
  const known = list.some((d) => d.id === docId)
  const lastShown = useRef<string | null>(null)
  useEffect(() => {
    if (!here || !loaded || load.status === 'error') return
    if (known) {
      lastShown.current = docId
      return
    }
    const neverListed = docId !== null && lastShown.current !== docId
    if (neverListed) return
    const newest = list.reduce<typeof list[number] | null>((a, d) => (!a || d.updatedAt > a.updatedAt ? d : a), null)
    navigate(withRoute(route, { id: newest?.id ?? null }), { replace: true })
  }, [here, loaded, load.status, known, docId, list, route])
}

function SortButton({ sort, onSort }: { sort: Sort; onSort: (s: Sort) => void }) {
  const t = useT()
  const menu = useMenu()
  const label = (s: Sort) => t(s === 'title' ? 'docs.sortTitle' : 'docs.sortRecent')
  return (
    <>
      <IconButton
        label={`${t('docs.sort')}: ${label(sort)}`}
        tipPlace="below"
        aria-haspopup="menu"
        aria-expanded={menu.open}
        onClick={(e) => menu.toggleFrom(e.currentTarget, 'end')}
      >
        <IListFilter />
      </IconButton>
      <Menu
        open={menu.open}
        anchor={menu.anchor}
        onClose={menu.close}
        entries={[
          { label: t('docs.sort') },
          ...(['recent', 'title'] as const).map((s) => ({
            key: s,
            label: label(s),
            icon: s === sort ? <ICheck /> : <span className="nx-docs-sort__blank" />,
            onSelect: () => onSort(s),
          })),
        ]}
      />
    </>
  )
}

function DocList({ route, load, width, onResizeStart, creator }: {
  route: Route
  load: ListLoad
  width: number
  onResizeStart: (e: React.MouseEvent) => void
  creator: ReturnType<typeof useCreateDoc>
}) {
  const t = useT()
  const list = useDocuments((s) => s.list)
  const q = route.search.get('q') ?? ''
  const sort: Sort = route.search.get('sort') === 'title' ? 'title' : 'recent'
  const rows = useMemo(() => {
    const needle = q.trim().toLocaleLowerCase()
    const hits = needle ? list.filter((d) => (d.title || t('docs.untitled')).toLocaleLowerCase().includes(needle)) : [...list]
    return hits.sort((a, b) => (sort === 'title'
      ? (a.title || t('docs.untitled')).localeCompare(b.title || t('docs.untitled'))
      : b.updatedAt.localeCompare(a.updatedAt)))
  }, [list, q, sort, t])

  let body: JSX.Element
  if (list.length === 0 && load.status === 'loading') {
    body = (
      <div className="nx-docs-list__rows" aria-busy="true">
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="nx-room nx-room--skel">
            <span className="nx-skel nx-room-glyph" />
            <span className="nx-room__main">
              <span className="nx-skel" style={{ width: '55%', height: 12 }} />
              <span className="nx-skel" style={{ width: '35%', height: 10 }} />
            </span>
          </div>
        ))}
      </div>
    )
  } else if (list.length === 0 && load.status === 'error') {
    body = (
      <div className="nx-empty" role="alert">
        <b>{t('docs.loadFailed')}</b>
        {load.error}
        <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={load.retry}>{t('common.tryAgain')}</button>
      </div>
    )
  } else if (rows.length === 0 && q) {
    body = <p className="nx-docs-list__none">{t('docs.noMatches')}</p>
  } else {
    body = (
      <Virtuoso
        className="nx-docs-list__rows nx-scroll"
        data={rows}
        computeItemKey={(_, d) => d.id}
        itemContent={(_, d) => (
          <DocRow
            doc={d}
            to={withRoute(route, { id: d.id })}
            active={d.id === route.id}
            onOpen={(e) => linkClick(e, { replace: d.id === route.id })}
          />
        )}
      />
    )
  }

  return (
    <aside className="nx-sidebar nx-docs-list" style={{ width }} aria-label={t('nav.docs')}>
      <ResizeHandle onMouseDown={onResizeStart} />
      <header className="nx-sidebar__head">
        <MeAvatar phone={false} />
        {load.status === 'loading' && list.length > 0 && <Spinner label={t('docs.refreshing')} />}
        <button type="button" className="nx-btn nx-btn--sm nx-btn--primary" disabled={creator.creating} aria-busy={creator.creating || undefined} onClick={creator.create}>
          {creator.creating ? <Spinner /> : <IPlus />}
          {t('docs.newDocument')}
        </button>
      </header>
      <div className="nx-docs-list__tools">
        <label className="nx-docs-search">
          <ISearch />
          <input
            className="nx-input"
            type="search"
            value={q}
            placeholder={t('docs.search')}
            aria-label={t('docs.search')}
            onChange={(e) => navigate(withRoute(route, { params: { q: e.target.value || null } }), { replace: true })}
          />
        </label>
        <SortButton sort={sort} onSort={(s) => navigate(withRoute(route, { params: { sort: s === 'title' ? 'title' : null } }), { replace: true })} />
      </div>
      {load.status === 'error' && list.length > 0 && (
        <p className="nx-docs-list__note" role="alert">
          <span>{t('docs.loadFailed')}</span>
          <button type="button" className="nx-btn nx-btn--sm" onClick={load.retry}>{t('common.tryAgain')}</button>
        </p>
      )}
      {creator.error && <p className="nx-docs-list__note" role="alert"><span>{creator.error}</span></p>}
      {body}
    </aside>
  )
}

function Main({ route, load, creator }: { route: Route; load: ListLoad; creator: ReturnType<typeof useCreateDoc> }) {
  const t = useT()
  const doc = useDocuments((s) => s.list.find((d) => d.id === route.id) ?? null)
  const loaded = useDocuments((s) => s.loaded)
  const count = useDocuments((s) => s.list.length)
  if (doc) return <DocEditor key={doc.id} doc={doc} />
  if (!loaded) {
    return load.status === 'error' ? (
      <div className="nx-empty nx-docs-main__state" role="alert">
        <b>{t('docs.loadFailed')}</b>
        {load.error}
        <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={load.retry}>{t('common.tryAgain')}</button>
      </div>
    ) : <div className="nx-center"><Spinner large label={t('docs.loading')} /></div>
  }
  if (route.id) {
    return (
      <div className="nx-empty nx-docs-main__state" role="alert">
        <span className="nx-docs-empty-icon"><IDoc /></span>
        <b>{t('docs.notFound')}</b>
        {t('docs.notFoundBody')}
        {count > 0 && (
          <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={() => navigate(withRoute(route, { id: null }), { replace: true })}>
            {t('docs.openLatest')}
          </button>
        )}
      </div>
    )
  }
  if (count > 0) return null
  return (
    <div className="nx-empty nx-docs-main__state">
      <span className="nx-docs-empty-icon"><IDoc /></span>
      <b>{t('docs.empty')}</b>
      {t('docs.emptyBody')}
      <button type="button" className="nx-btn nx-btn--primary nx-btn--sm" disabled={creator.creating} onClick={creator.create}>
        <IPlus />
        {t('docs.createFirst')}
      </button>
    </div>
  )
}

export function DocsSection() {
  const t = useT()
  const live = useRoute()
  const last = useRef(live)
  if (live.section === 'docs') last.current = live
  const route = last.current
  const load = useListLoad(loadDocs)
  const creator = useCreateDoc()
  const { width, onResizeStart } = useResizableWidth('sidebar:docs', 280, { min: 220, max: 480 })
  useDefaultDoc(route, load, live.section === 'docs')
  return (
    <div className="nx-docs">
      <DocList route={route} load={load} width={width} onResizeStart={onResizeStart} creator={creator} />
      <section className="nx-docs-main" aria-label={t('nav.docs')}>
        <Main route={route} load={load} creator={creator} />
      </section>
    </div>
  )
}
