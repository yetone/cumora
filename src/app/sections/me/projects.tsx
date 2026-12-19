/** Projects: named, tinted bundles of related rooms. */
import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { api, type ApiProject } from '@/api/client'
import { useT } from '@/lib/i18n'
import { haptic } from '../../haptics'
import type { Route } from '../../router'
import { Dialog, Spinner } from '../../ui/primitives'
import { IPlus } from '../../ui/icons'
import { Badge, closeSheet, count, ErrorLine, errorText, List, LongList, openSheet, Row, SkeletonRows } from './parts'

const ProjectRow = memo(function ProjectRow({ p, onArchive }: { p: ApiProject; onArchive: (p: ApiProject) => void }) {
  const t = useT()
  const archived = p.status === 'archived'
  return (
    <Row
      find={false}
      dim={archived}
      lead={<span className="nx-me-swatch" style={p.color ? { background: p.color } : undefined} aria-hidden />}
      label={<>{p.name}{archived && <Badge>{t('me.projects.archived')}</Badge>}</>}
      hint={`${p.description || t('me.projects.noDescription')} · ${count(t, p.conversationCount, 'me.projects.roomOne', 'me.projects.rooms')}`}
    >
      <button type="button" className="nx-me-btn" onClick={() => onArchive(p)}>
        {t(archived ? 'me.projects.restore' : 'me.projects.archive')}
      </button>
    </Row>
  )
})

function NewProjectForm({ onCreated }: { onCreated: () => Promise<void> }) {
  const t = useT()
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async () => {
    const trimmed = name.trim()
    if (!trimmed) return
    setBusy(true)
    setError(null)
    try {
      await api.createProject({ name: trimmed, description: description.trim() })
      await onCreated()
      haptic('success')
      closeSheet('new-project')
    } catch (e) {
      haptic('error')
      setError(errorText(e))
      setBusy(false)
    }
  }
  return (
    <form className="nx-form" onSubmit={(e) => { e.preventDefault(); void submit() }}>
      <label className="nx-field">
        <span className="nx-field__label">{t('me.projects.name')}</span>
        <input className="nx-input" value={name} disabled={busy} placeholder={t('me.projects.namePh')} autoFocus onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="nx-field">
        <span className="nx-field__label">{t('me.projects.description')}</span>
        <input className="nx-input" value={description} disabled={busy} placeholder={t('me.projects.descriptionPh')} onChange={(e) => setDescription(e.target.value)} />
      </label>
      {error && <ErrorLine message={error} />}
      <div className="nx-form__actions">
        <button type="button" className="nx-btn nx-btn--outline" onClick={() => closeSheet('new-project')}>{t('common.cancel')}</button>
        <button type="submit" className="nx-btn nx-btn--primary" disabled={busy || !name.trim()}>
          {busy && <Spinner />}
          {t('me.projects.create')}
        </button>
      </div>
    </form>
  )
}

export function ProjectsPage({ route }: { route: Route }) {
  const t = useT()
  const [projects, setProjects] = useState<ApiProject[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [showArchived, setShowArchived] = useState(false)

  const load = useCallback(async () => {
    setLoadError(null)
    try {
      setProjects(await api.listProjects())
    } catch (e) {
      setLoadError(errorText(e))
    }
  }, [])
  useEffect(() => { void load() }, [load])

  // Optimistic: the row changes at once and changes back if the server refuses.
  const archive = useCallback(async (p: ApiProject) => {
    const next = p.status === 'archived' ? 'active' : 'archived'
    const put = (status: ApiProject['status']) => setProjects((cur) => cur && cur.map((x) => (x.id === p.id ? { ...x, status } : x)))
    setActionError(null)
    put(next)
    try {
      await api.archiveProject(p.id, next === 'archived')
    } catch (e) {
      put(p.status)
      setActionError(errorText(e))
    }
  }, [])

  const visible = useMemo(() => (projects ?? []).filter((p) => showArchived || p.status === 'active'), [projects, showArchived])
  const archivedCount = useMemo(() => (projects ?? []).filter((p) => p.status === 'archived').length, [projects])

  return (
    <>
      <p className="nx-me-intro">{t('me.projects.intro')}</p>
      <div className="nx-me-acts nx-me-acts--start">
        <button type="button" className="nx-me-btn nx-me-btn--primary" onClick={() => openSheet(route, 'new-project')}>
          <IPlus />
          {t('me.projects.new')}
        </button>
        {(archivedCount > 0 || showArchived) && (
          <button type="button" className="nx-me-btn nx-me-btn--text" aria-pressed={showArchived} onClick={() => setShowArchived((v) => !v)}>
            {t(showArchived ? 'me.projects.hideArchived' : 'me.projects.showArchived', { n: archivedCount })}
          </button>
        )}
      </div>
      {loadError && <ErrorLine message={loadError} onRetry={() => void load()} />}
      {actionError && <ErrorLine message={actionError} />}
      {projects === null ? (
        !loadError && <SkeletonRows n={3} />
      ) : (
        <List>
          {visible.length === 0
            ? <p className="nx-me-empty">{t('me.projects.empty')}</p>
            : <LongList items={visible} itemKey={(p) => p.id}>{(p) => <ProjectRow p={p} onArchive={archive} />}</LongList>}
        </List>
      )}
      <Dialog open={route.search.get('sheet') === 'new-project'} onClose={() => closeSheet('new-project')} title={t('me.projects.new')}>
        <NewProjectForm onCreated={load} />
      </Dialog>
    </>
  )
}
