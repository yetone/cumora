/**
 * The person's own avatar, at the top left of every top-level screen. On a
 * phone it opens Settings as its own section; on a desktop it opens a menu
 * with Settings and Sign out.
 */
import { api } from '@/api/client'
import { useT } from '@/lib/i18n'
import { useAuth } from '@/stores/auth'
import { getRoute, href, linkClick, ME_SHEET, navigate, useRoute, withRoute } from './router'
import { useDaemonOutdated, useMeParticipant } from './shellState'
import { Avatar } from './ui/Avatar'
import { Menu, useMenu, useTooltip } from './ui/primitives'

/** Opens Settings on group `group` over the screen in the URL. */
export const openSettings = (group: string) => navigate(withRoute(getRoute(), { params: { [ME_SHEET]: group } }))

async function signOut(): Promise<void> {
  // Revoke the session on the server before clearing local state, so a leaked
  // token stops working everywhere. Local sign-out still happens offline.
  try { await api.authLogout() } catch (e) { console.warn('[signout] server call failed', e) }
  useAuth.getState().clear()
  location.assign('/')
}

export function MeAvatar({ phone }: { phone: boolean }) {
  return phone ? <MeLink /> : <MeMenuButton />
}

function MeLink() {
  const t = useT()
  const me = useMeParticipant()
  const outdated = useDaemonOutdated()
  return (
    <a
      href={href({ section: 'me' })}
      onClick={(e) => linkClick(e)}
      className="nx-self"
      aria-label={outdated ? `${t('nav.me')} · ${t('common.daemonOutdatedTip')}` : t('nav.me')}
      data-haptic
    >
      <Avatar p={me} size={32} />
      {outdated && <span className="nx-self__alert" aria-hidden />}
    </a>
  )
}

function MeMenuButton() {
  const t = useT()
  const me = useMeParticipant()
  const outdated = useDaemonOutdated()
  const settingsOpen = useRoute().search.has(ME_SHEET)
  const menu = useMenu()
  const tip = useTooltip(outdated ? t('common.daemonOutdatedTip') : me.name, 'below')
  return (
    <>
      <button
        type="button"
        className="nx-self"
        data-haptic
        aria-current={settingsOpen ? 'page' : undefined}
        aria-label={me.name}
        aria-haspopup="menu"
        onClick={(e) => menu.toggleFrom(e.currentTarget)}
        {...tip}
      >
        <Avatar p={me} size={32} />
        {outdated && <span className="nx-self__alert" aria-hidden />}
      </button>
      <Menu
        open={menu.open}
        anchor={menu.anchor}
        onClose={menu.close}
        entries={[
          ...(outdated ? [{ label: t('common.daemonOutdatedTip') }] : []),
          { key: 'me', label: t('nav.me'), onSelect: () => openSettings('profile') },
          'sep',
          { key: 'signout', label: t('common.signOut'), danger: true, onSelect: () => void signOut() },
        ]}
      />
    </>
  )
}
