/**
 * Signing in with a provider, from the sign-in, invite and web pages. The
 * browser leaves for the provider and comes back with `#token=`; the desktop
 * app opens the system browser and gets the token over its loopback; the
 * phone app runs the provider in an in-app browser tab, or Apple's own sheet.
 */
import { useEffect, useState } from 'react'
import { api, getPairingServerOrigin } from '@/api/client'
import { translate, useLocaleStore, useT } from '@/lib/i18n'
import { isNativePlatform, nativePlatform, runAppleSignIn, runOAuth } from '@/lib/native'
import { isCapacitorIOS, isElectron } from '@/lib/runtime'
import { useAuth } from '@/stores/auth'
import { Spinner } from '../ui/primitives'
import { stashPendingInvite } from './invites'

type Provider = 'google' | 'github' | 'gitlab' | 'apple'

const PRODUCTION = 'https://api.cumora.ai'
const LOOPBACK = 'http://127.0.0.1:47823/auth/done'

export function useSignIn(invite: string | null) {
  const [busy, setBusy] = useState<Provider | null>(null)
  const [err, setErr] = useState<string | null>(() => {
    const error = new URLSearchParams(location.hash.replace(/^#/, '')).get('error')
    return error ? decodeURIComponent(error) : null
  })

  // An abandoned provider tab leaves the desktop app on this screen with every
  // button busy: coming back to the window, or 90 s, re-arms them.
  useEffect(() => {
    if (busy === null) return
    const reset = () => setBusy(null)
    const onVisibility = () => { if (document.visibilityState === 'visible') reset() }
    window.addEventListener('focus', reset)
    document.addEventListener('visibilitychange', onVisibility)
    const safety = window.setTimeout(reset, 90_000)
    return () => {
      window.removeEventListener('focus', reset)
      document.removeEventListener('visibilitychange', onVisibility)
      window.clearTimeout(safety)
    }
  }, [busy])

  const startUrl = (provider: Exclude<Provider, 'apple'>, ret: string) => {
    const origin = getPairingServerOrigin() || PRODUCTION
    return `${origin}/api/auth/start/${provider}?return=${encodeURIComponent(ret)}${invite ? `&invite=${encodeURIComponent(invite)}` : ''}`
  }

  const go = (provider: Exclude<Provider, 'apple'>) => {
    setBusy(provider); setErr(null)
    if (invite) stashPendingInvite(invite)
    const auth = isElectron ? window.cumora?.auth : undefined
    if (auth) {
      // The nonce rides the return URL and must come back with the token, so
      // the app rejects a deep link it never asked for (session fixation).
      void (async () => {
        let ret = LOOPBACK
        try {
          const nonce = await auth.arm?.()
          if (nonce) ret += `?n=${encodeURIComponent(nonce)}`
        } catch { /* unarmed: the app rejects the token and the person tries again */ }
        void auth.openExternal(startUrl(provider, ret))
      })()
      return
    }
    if (isNativePlatform()) {
      void (async () => {
        try {
          const callbackUrl = await runOAuth({ url: startUrl(provider, 'cumora://auth'), callbackScheme: 'cumora' })
          if (!callbackUrl) { setBusy(null); return }
          const u = new URL(callbackUrl)
          const hash = u.hash || (u.search ? `#${u.search.replace(/^\?/, '')}` : '')
          if (!hash) {
            setErr(translate(useLocaleStore.getState().locale, 'auth.noTokenReturned'))
            setBusy(null)
            return
          }
          history.replaceState(history.state, '', location.pathname + location.search + hash)
          window.dispatchEvent(new CustomEvent('cumora:oauth-token', { detail: hash }))
        } catch (e) {
          setErr(e instanceof Error ? e.message : translate(useLocaleStore.getState().locale, 'auth.failed'))
          setBusy(null)
        }
      })()
      return
    }
    // The server sends the browser back to `return` (an allow-listed origin),
    // so a sign-in from the admin host lands on the admin host.
    location.assign(invite
      ? api.authStartUrl(provider, { inviteToken: invite })
      : api.authStartUrl(provider, { returnUrl: `${location.origin}${location.pathname}` }))
  }

  const goApple = async () => {
    setBusy('apple'); setErr(null)
    if (invite) stashPendingInvite(invite)
    try {
      const { identityToken, name } = await runAppleSignIn()
      const r = await api.authAppleNative({ identityToken, name, inviteToken: invite })
      useAuth.getState().setSession(r.token, { id: r.user.id, email: r.user.email, name: r.user.displayName }, r.companyId)
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (msg !== 'canceled' && !msg.includes('USER_CANCELLED')) setErr(msg)
      setBusy(null)
    }
  }

  return { busy, err, go, goApple }
}

/** Google, GitHub, GitLab when the server offers it, and Apple in the iOS app. */
export function ProviderButtons({ signIn, gitlab, apple = true }: {
  signIn: ReturnType<typeof useSignIn>
  gitlab: boolean
  apple?: boolean
}) {
  const t = useT()
  const { busy, go, goApple } = signIn
  const button = (provider: Provider, label: string, mark: JSX.Element, onClick: () => void) => (
    <button
      type="button"
      className="nx-signin__provider"
      data-provider={provider}
      disabled={busy !== null}
      aria-busy={busy === provider || undefined}
      onClick={onClick}
    >
      {busy === provider ? <Spinner /> : mark}
      <span>{busy === provider ? t(provider === 'apple' ? 'auth.signingIn' : 'auth.redirecting') : label}</span>
    </button>
  )
  return (
    <div className="nx-signin__providers">
      {apple && isCapacitorIOS && nativePlatform() === 'ios' && button('apple', t('auth.continueWithApple'), <AppleMark />, () => void goApple())}
      {button('google', t('auth.continueWithGoogle'), <GoogleMark />, () => go('google'))}
      {button('github', t('auth.continueWithGithub'), <GitHubMark />, () => go('github'))}
      {gitlab && button('gitlab', t('auth.continueWithGitlab'), <GitLabMark />, () => go('gitlab'))}
    </div>
  )
}

/** The error a provider attempt came back with (server text, shown as is). */
export function SignInError({ err }: { err: string | null }) {
  return err ? <p className="nx-signin__error" role="alert">{err}</p> : null
}

function GoogleMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden>
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  )
}

function GitLabMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M12 21.4 8.7 11.2H15.3L12 21.4zM3.6 11.2 2.3 15.3a.9.9 0 0 0 .33 1L12 21.4 3.6 11.2zM3.6 11.2h5.1L6.5 4.4a.45.45 0 0 0-.86 0L3.6 11.2zM20.4 11.2l1.3 4.1a.9.9 0 0 1-.33 1L12 21.4l8.4-10.2zM20.4 11.2h-5.1l2.2-6.8a.45.45 0 0 1 .86 0l2.04 6.8z" />
    </svg>
  )
}

function GitHubMark() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden>
      <path d="M12 .5C5.65.5.5 5.65.5 12c0 5.08 3.29 9.39 7.86 10.91.58.11.79-.25.79-.55 0-.27-.01-1-.02-1.95-3.2.69-3.88-1.54-3.88-1.54-.52-1.32-1.28-1.67-1.28-1.67-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.55-.29-5.23-1.28-5.23-5.69 0-1.26.45-2.29 1.19-3.1-.12-.29-.52-1.47.11-3.06 0 0 .97-.31 3.18 1.18.92-.26 1.91-.39 2.9-.39.99 0 1.97.13 2.9.39 2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.77.12 3.06.74.81 1.18 1.84 1.18 3.1 0 4.42-2.69 5.4-5.25 5.68.41.36.78 1.07.78 2.16 0 1.56-.01 2.81-.01 3.19 0 .31.21.67.8.55C20.22 21.39 23.5 17.08 23.5 12 23.5 5.65 18.35.5 12 .5z" />
    </svg>
  )
}

function AppleMark() {
  return (
    <svg width="16" height="20" viewBox="0 0 384 512" fill="currentColor" aria-hidden>
      <path d="M318.7 268.7c-.2-36.7 16.4-64.4 50-84.8-18.8-26.9-47.2-41.7-84.7-44.6-35.5-2.8-74.3 20.7-88.5 20.7-15 0-49.4-19.7-76.4-19.7C63.3 141.2 4 184.8 4 273.5q0 39.3 14.4 81.2c12.8 36.7 59 126.7 107.2 125.2 25.2-.6 43-17.9 75.8-17.9 31.8 0 48.3 17.9 76.4 17.9 48.6-.7 90.4-82.5 102.6-119.3-65.2-30.7-61.7-90-61.7-91.9zM236.1 86.7c25.5-30.3 23.2-57.9 22.4-67.9-22.5 1.3-48.6 15.3-63.5 32.5-16.4 18.4-26 41.2-23.9 66.6 24.3 1.9 46.5-10.6 65-31.2z" />
    </svg>
  )
}
