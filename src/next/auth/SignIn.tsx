/**
 * The sign-in screen, from opgginc/cumora's `auth/SignIn.tsx`: the app mark,
 * the welcome, a button per provider and the API server switch. The admin
 * console signs in here too. A server that does not answer shows the wait
 * card in its place, with the switch to pick another.
 */
import { useState } from 'react'
import { api } from '@/api/client'
import { useT } from '@/lib/i18n'
import { AppMark, EntryPage } from './Card'
import { ProviderButtons, SignInError, useSignIn } from './providers'
import { ServerSwitch } from './ServerSwitch'
import { useProbe } from './session'
import { WaitCard } from './WaitCard'

/** Whether this server offers GitLab, and the wait while it does not answer.
 *  A server too old to list its providers offers the default two. */
export function useProviders() {
  const [gitlab, setGitlab] = useState(false)
  const probe = useProbe('providers', () => api.authProviders(), (r) => setGitlab(r.providers.includes('gitlab')), () => setGitlab(false))
  return { gitlab, probe }
}

export function SignIn() {
  const t = useT()
  const signIn = useSignIn(null)
  const { gitlab, probe } = useProviders()
  if (probe.wait) {
    return <EntryPage><WaitCard wait={probe.wait} trying={probe.trying} onRetry={probe.retry} /></EntryPage>
  }
  return (
    <EntryPage>
      <AppMark />
      <h1 className="nx-entry__title nx-entry__title--hero">{t('auth.title')}</h1>
      <p className="nx-entry__sub">{t('auth.subtitle')}</p>
      <ProviderButtons signIn={signIn} gitlab={gitlab} />
      <SignInError err={signIn.err} />
      <p className="nx-signin__note">{t('auth.note')}</p>
      <ServerSwitch />
    </EntryPage>
  )
}
