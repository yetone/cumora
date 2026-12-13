/** Profile, Account (sign out, delete account) and About. */
import { useEffect, useState } from 'react'
import { api, getServerOrigin } from '@/api/client'
import { teardownPushNotifications } from '@/lib/push'
import { useT } from '@/lib/i18n'
import type { AppUpdateInfo } from '@/lib/runtime'
import { useAuth } from '@/stores/auth'
import { useConversations } from '@/stores/conversations'
import { useParticipants } from '@/stores/participants'
import { useWhispers } from '@/stores/whispers'
import { haptic } from '../../haptics'
import type { Route } from '../../router'
import { useMeParticipant } from '../../shellState'
import { Avatar } from '../../ui/Avatar'
import { Dialog, Spinner } from '../../ui/primitives'
import { IExternal } from '../../ui/icons'
import { Badge, Block, closeSheet, count, ErrorLine, errorText, List, openSheet, Row, SkeletonRows } from './parts'

/** Brand names stay as written in every locale. */
const PROVIDER_LABEL: Record<string, string> = { google: 'Google', github: 'GitHub', gitlab: 'GitLab', apple: 'Apple' }

const DISCORD_URL = 'https://discord.gg/hzfcsB6vMr'

/** Who is signed in, with what they look after in this workspace. */
export function Identity() {
  const t = useT()
  const user = useAuth((s) => s.user)
  const me = useMeParticipant()
  const agents = useParticipants((s) => Object.values(s.byId).filter((p) => p.kind === 'agent' && !p.departedAt).length)
  const rooms = useConversations((s) => s.list.length)
  const whispers = useWhispers((s) => s.list.length)
  const facts = [
    agents ? count(t, agents, 'me.profile.agentOne', 'me.profile.agents') : null,
    rooms ? count(t, rooms, 'me.profile.roomOne', 'me.profile.rooms') : null,
    whispers ? count(t, whispers, 'me.profile.whisperOne', 'me.profile.whispers') : null,
  ].filter(Boolean)
  if (!user) return null
  return (
    <div className="nx-me-identity">
      <Avatar p={me} size={48} />
      <span className="nx-me-identity__text">
        <b>{user.name}</b>
        <span>{user.email}</span>
        <span>{facts.length ? facts.join(' · ') : t('me.profile.quiet')}</span>
      </span>
    </div>
  )
}

export function ProfilePage() {
  const t = useT()
  const providers = useAuth((s) => s.user?.providers ?? [])
  return (
    <>
      <Identity />
      <List>
        <Row label={t('me.profile.signIn')} hint={t('me.profile.signInHint')}>
          <span className="nx-me-badges">
            {providers.length > 0
              ? providers.map((p) => <Badge key={p}>{PROVIDER_LABEL[p] ?? p}</Badge>)
              : <span className="nx-me-value">{t('me.profile.noProviders')}</span>}
          </span>
        </Row>
      </List>
    </>
  )
}

export function AccountPage({ route }: { route: Route }) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  // Empty origin = the API is this page's own origin (or the dev proxy).
  const server = getServerOrigin() || location.host
  const signOut = async () => {
    setBusy(true)
    // Revoke while the token is still attached: clearing first would send the
    // logout unauthenticated. A hung network must not keep anyone signed in.
    await Promise.race([
      Promise.allSettled([
        teardownPushNotifications(),
        api.authLogout().catch((e) => console.warn('[me] sign-out request failed', e)),
      ]),
      new Promise((resolve) => window.setTimeout(resolve, 4000)),
    ])
    useAuth.getState().clear()
    location.reload()
  }
  return (
    <>
      <List>
        <Row label={t('common.signOut')} hint={t('me.account.signOutHint', { server })}>
          <button type="button" className="nx-me-btn" disabled={busy} onClick={() => void signOut()}>
            {busy && <Spinner />}
            {t('common.signOut')}
          </button>
        </Row>
        <Row label={t('me.account.delete')} hint={t('me.account.deleteHint')}>
          <button type="button" className="nx-me-btn nx-me-btn--text nx-me-btn--danger" onClick={() => openSheet(route, 'delete-account')}>
            {t('me.account.deleteOpen')}
          </button>
        </Row>
      </List>
      <Dialog open={route.search.get('sheet') === 'delete-account'} onClose={() => closeSheet('delete-account')} title={t('me.account.deleteTitle')}>
        <DeleteAccountForm />
      </Dialog>
    </>
  )
}

function DeleteAccountForm() {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const remove = async () => {
    setBusy(true)
    setError(null)
    try {
      await api.deleteAccount()
    } catch (e) {
      haptic('error')
      setError(errorText(e))
      setBusy(false)
      return
    }
    haptic('success')
    // The server has ended every session already; push cleanup is best effort.
    useAuth.getState().clear()
    await teardownPushNotifications()
    location.reload()
  }
  return (
    <div className="nx-form">
      <p className="nx-me-text">{t('me.account.deleteBody')}</p>
      {error && <ErrorLine message={error} />}
      <div className="nx-form__actions">
        <button type="button" className="nx-btn nx-btn--outline" disabled={busy} onClick={() => closeSheet('delete-account')}>{t('common.cancel')}</button>
        <button type="button" className="nx-btn nx-me-destroy" disabled={busy} onClick={() => void remove()}>
          {busy && <Spinner />}
          {t('me.account.delete')}
        </button>
      </div>
    </div>
  )
}

/** Only the desktop app has a version and an updater; the web build has neither. */
function useAppInfo(): { bridge: boolean; info: AppUpdateInfo | null } {
  const bridge = window.cumora?.update
  const [info, setInfo] = useState<AppUpdateInfo | null>(null)
  useEffect(() => {
    if (!bridge) return
    let live = true
    bridge.getAppInfo().then(
      (i) => { if (live) setInfo(i) },
      (e) => console.warn('[me] app info unavailable', e),
    )
    return () => { live = false }
  }, [bridge])
  return { bridge: Boolean(bridge), info }
}

export function useAppVersion(): string | null {
  return useAppInfo().info?.version ?? null
}

export function AboutPage() {
  const t = useT()
  const { bridge, info } = useAppInfo()
  return (
    <>
      {bridge && (
        info ? (
          <List>
            <Row label={t('me.about.version')} hint={t(info.autoUpdateSupported ? 'me.about.autoUpdate' : 'me.about.noAutoUpdate')}>
              <span className="nx-me-value nx-mono">{info.version}</span>
              {/* App.tsx owns the updater dialog and listens for this event. */}
              <button type="button" className="nx-me-btn" onClick={() => window.dispatchEvent(new CustomEvent('cumora:open-updater'))}>
                {t('me.about.check')}
              </button>
            </Row>
          </List>
        ) : <SkeletonRows n={1} />
      )}
      <Block title={t('me.about.community')}>
        <List>
          <Row label={t('me.about.discord')} hint={t('me.about.discordHint')}>
            <a className="nx-me-btn" href={DISCORD_URL} target="_blank" rel="noopener noreferrer">
              {t('me.about.join')}
              <IExternal />
            </a>
          </Row>
        </List>
      </Block>
    </>
  )
}
