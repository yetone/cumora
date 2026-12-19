/**
 * Signed in with no workspace (the last one was left or deleted): name a new
 * one to go on.
 */
import { useEffect, useRef, useState } from 'react'
import { api } from '@/api/client'
import { useT } from '@/lib/i18n'
import { useAuth } from '@/stores/auth'
import { Spinner } from '../ui/primitives'
import { AppMark, EntryAvatar, EntryPage } from './Card'

export function NoWorkspace() {
  const t = useT()
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const create = async () => {
    const trimmed = name.trim()
    if (!trimmed || busy) return
    setBusy(true); setError(null)
    try {
      await api.createCompany(trimmed)
      const session = await api.authMe()
      const auth = useAuth.getState()
      auth.setMe(session.user, session.companies, session.activeCompanyId)
      auth.setServerCapabilities(session.serverCapabilities)
    } catch (reason) {
      if (alive.current) setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      if (alive.current) setBusy(false)
    }
  }

  return (
    <EntryPage head={<EntryAvatar />}>
      <AppMark />
      <h1 className="nx-entry__title">{t('workspace.emptyTitle')}</h1>
      <p className="nx-entry__sub">{t('workspace.emptyHelp')}</p>
      <form className="nx-entry__acts nx-entry__acts--col" onSubmit={(e) => { e.preventDefault(); void create() }}>
        <input
          className="nx-input"
          autoFocus
          value={name}
          disabled={busy}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('company.workspaceNamePh')}
          aria-label={t('company.workspaceNamePh')}
        />
        <button type="submit" className="nx-btn nx-btn--primary" disabled={busy || !name.trim()} aria-busy={busy || undefined}>
          {busy && <Spinner />}{busy ? t('workspace.emptyCreating') : t('company.createBtn')}
        </button>
      </form>
      {error && <p className="nx-signin__error" role="alert">{error}</p>}
    </EntryPage>
  )
}
