/**
 * The public web host (`app.` or `?webonly=1`): Cumora runs as a desktop app,
 * so the web signs a person in and hands the session to the app through a
 * `cumora://` link. A link from the welcome email (`?approved`) also opens
 * the download, which the waitlist gate otherwise intercepts.
 */
import { useEffect } from 'react'
import { useT } from '@/lib/i18n'
import { useAuth } from '@/stores/auth'
import { Spinner } from '../ui/primitives'
import { DownloadLink, openDesktopApp } from '../desktopApp'
import { AppMark, EntryAvatar, EntryPage, signOutHere } from './Card'
import { AuthGate } from './AuthGate'
import { ProviderButtons, SignInError, useSignIn } from './providers'
import { useProviders } from './SignIn'
import { WaitCard } from './WaitCard'

function authLink(token: string, companyId: string | null): string {
  const frag = new URLSearchParams({ token })
  if (companyId) frag.set('companyId', companyId)
  return `cumora://auth#${frag.toString()}`
}

export function WebShell() {
  return (
    <AuthGate unauthFallback={<WebLanding />}>
      <WebHandoff />
    </AuthGate>
  )
}

function WebHandoff() {
  const t = useT()
  const token = useAuth((s) => s.token)
  const companyId = useAuth((s) => s.activeCompanyId)
  useEffect(() => { if (token) openDesktopApp(authLink(token, companyId)) }, [token, companyId])
  return (
    <EntryPage head={<EntryAvatar />}>
      <AppMark />
      <h1 className="nx-entry__title nx-entry__title--hero">{t('web.signedIn')}</h1>
      <p className="nx-entry__status" aria-busy="true"><Spinner />{t('web.openingDesktop')}</p>
      <div className="nx-entry__acts nx-entry__acts--col">
        <button type="button" className="nx-btn nx-btn--primary" onClick={() => { if (token) openDesktopApp(authLink(token, companyId)) }}>{t('web.openDesktop')}</button>
      </div>
      <p className="nx-entry__hint">
        <DownloadLink />{' · '}
        <button type="button" className="nx-link" onClick={signOutHere}>{t('common.signOut')}</button>
      </p>
      <p className="nx-signin__note">{t('web.onlyDesktopNote')}</p>
    </EntryPage>
  )
}

function WebLanding() {
  const t = useT()
  const signIn = useSignIn(null)
  const { gitlab, probe } = useProviders()
  const approved = new URLSearchParams(location.search).has('approved')
  if (probe.wait) {
    return <EntryPage><WaitCard wait={probe.wait} trying={probe.trying} onRetry={probe.retry} /></EntryPage>
  }
  return (
    <EntryPage>
      <AppMark mood="wave" />
      <h1 className="nx-entry__title nx-entry__title--hero">{t('web.desktopApp')}</h1>
      <p className="nx-entry__sub">{t('web.desktopAppSub')}</p>
      <ProviderButtons signIn={signIn} gitlab={gitlab} apple={false} />
      <SignInError err={signIn.err} />
      <p className="nx-entry__or">{t('web.or')}</p>
      <div className="nx-entry__acts nx-entry__acts--col">
        <button type="button" className="nx-btn nx-btn--outline" onClick={() => openDesktopApp()}>{t('web.openDesktop')}</button>
      </div>
      <p className="nx-entry__hint"><DownloadLink gated={!approved} /></p>
      <p className="nx-signin__note">{t('auth.note')}</p>
    </EntryPage>
  )
}
