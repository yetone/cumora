/**
 * Shows the app to a signed-in person and the sign-in screen to anyone else.
 * It takes a session from the provider's `#token=` fragment, the desktop
 * app's loopback or the phone's in-app tab, then checks it with /auth/me.
 * A check that gets no answer waits and tries again; only the server
 * refusing the session signs the person out.
 */
import { useEffect, useState, type ReactNode } from 'react'
import { api } from '@/api/client'
import { useT } from '@/lib/i18n'
import { isElectron } from '@/lib/runtime'
import { useAuth } from '@/stores/auth'
import { Spinner } from '../ui/primitives'
import { EntryPage, signOutHere } from './Card'
import { useProbe } from './session'
import { SignIn } from './SignIn'
import { WaitCard } from './WaitCard'

interface CarriedSession { token: string; companyId: string | null }

/** The session in `#token=…&companyId=…`, scrubbed from the address bar. */
function consumeOAuthFragment(): CarriedSession | null {
  const params = new URLSearchParams(location.hash.replace(/^#/, ''))
  const token = params.get('token')
  if (!token) return null
  history.replaceState(history.state, '', location.pathname + location.search)
  return { token, companyId: params.get('companyId') }
}

const PLACEHOLDER = { id: '', email: '', name: '' }

export function AuthGate({ children, unauthFallback }: { children: ReactNode; unauthFallback?: ReactNode }) {
  const token = useAuth((s) => s.token)
  const ready = useAuth((s) => s.ready)
  const setSession = useAuth((s) => s.setSession)
  const markReady = useAuth((s) => s.markReady)

  useState(() => {
    const carried = consumeOAuthFragment()
    if (carried) setSession(carried.token, PLACEHOLDER, carried.companyId)
    return null
  })

  const probe = useProbe(
    token,
    () => api.authMe(),
    (r) => {
      const auth = useAuth.getState()
      auth.setMe(r.user, r.companies, r.activeCompanyId)
      auth.setServerCapabilities(r.serverCapabilities)
      auth.markReady()
    },
    () => useAuth.getState().clear(),
  )
  useEffect(() => { if (!token) markReady() }, [token, markReady])

  useEffect(() => {
    const auth = isElectron ? window.cumora?.auth : undefined
    if (!auth) return
    return auth.onToken(({ token: t, companyId }) => { if (t) setSession(t, PLACEHOLDER, companyId) })
  }, [setSession])

  useEffect(() => {
    const onNativeToken = () => {
      const carried = consumeOAuthFragment()
      if (carried) setSession(carried.token, PLACEHOLDER, carried.companyId)
    }
    window.addEventListener('cumora:oauth-token', onNativeToken)
    return () => window.removeEventListener('cumora:oauth-token', onNativeToken)
  }, [setSession])

  if (!ready) {
    return (
      <EntryPage busy>
        {probe.wait
          ? <WaitCard wait={probe.wait} trying={probe.trying} onRetry={probe.retry} onSignOut={signOutHere} />
          : <LoadingMark />}
      </EntryPage>
    )
  }
  if (!token) return <>{unauthFallback ?? <SignIn />}</>
  return <>{children}</>
}

function LoadingMark() {
  const t = useT()
  return <span className="nx-entry__loading"><Spinner large label={t('session.loading')} /></span>
}
