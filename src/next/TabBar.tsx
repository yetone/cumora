/** The phone tab bar: four destinations, a sheet with the rest, and you. */
import { Avatar } from '@/components/Avatar'
import { useT, type MessageKey } from '@/lib/i18n'
import { href, linkClick, navigate, useRoute, type Route } from './router'
import { unreadBadge, useDaemonOutdated, useIsOwner, useMeParticipant, useUnreadTotal } from './shellState'
import { Menu, useMenu } from './ui/primitives'
import { IAgents, IBoard, ICalendar, IChat, IDoc, IGrid, IShip, IWhisper } from './ui/icons'

/** The phone's library holds documents, boards and the calendar, one at a time. */
export type LibraryTab = 'documents' | 'boards' | 'calendar'

export function libraryTabOf(route: Route): LibraryTab {
  const tab = route.search.get('tab')
  return tab === 'boards' || tab === 'calendar' ? tab : 'documents'
}

const libraryHref = (tab: LibraryTab) => href({ section: 'library', params: { tab } })

interface MoreItem { key: string; label: MessageKey; icon: JSX.Element; to: string }

export function TabBar() {
  const t = useT()
  const route = useRoute()
  const unread = useUnreadTotal()
  const owner = useIsOwner()
  const outdated = useDaemonOutdated()
  const me = useMeParticipant()
  const menu = useMenu()
  const onBoards = route.section === 'library' && libraryTabOf(route) === 'boards'
  const more: MoreItem[] = [
    ...(owner ? [{ key: 'whispers', label: 'nav.whispers' as const, icon: <IWhisper />, to: href({ section: 'whispers' }) }] : []),
    { key: 'shipping', label: 'nav.ship', icon: <IShip />, to: href({ section: 'shipping' }) },
    { key: 'calendar', label: 'nav.calendar', icon: <ICalendar />, to: libraryHref('calendar') },
    { key: 'docs', label: 'nav.docs', icon: <IDoc />, to: libraryHref('documents') },
  ]
  const moreActive = route.section === 'whispers' || route.section === 'shipping' || (route.section === 'library' && !onBoards)
  // Tabs replace the history entry, so Back leaves the section instead of
  // walking through every tab the user touched.
  const tab = (to: string, active: boolean, label: string, icon: JSX.Element, badge?: string) => (
    <a
      href={to}
      onClick={(e) => linkClick(e, { replace: true })}
      className="nx-tabbar__item"
      aria-current={active ? 'page' : undefined}
      data-haptic
    >
      <span className="nx-tabbar__icon">
        {icon}
        {badge && <span className="nx-badge nx-tabbar__badge">{badge}</span>}
      </span>
      <span>{label}</span>
    </a>
  )
  return (
    <nav className="nx-tabbar" aria-label={t('nav.sections')}>
      {tab(href({ section: 'chats' }), route.section === 'chats', t('nav.chats'), <IChat />, unread > 0 ? unreadBadge(unread) : undefined)}
      {tab(href({ section: 'agents' }), route.section === 'agents', t('nav.agents'), <IAgents />)}
      {tab(libraryHref('boards'), onBoards, t('nav.boards'), <IBoard />)}
      <button
        type="button"
        className="nx-tabbar__item"
        aria-current={moreActive ? 'page' : undefined}
        aria-haspopup="menu"
        data-haptic
        onClick={(e) => menu.toggleFrom(e.currentTarget)}
      >
        <span className="nx-tabbar__icon"><IGrid /></span>
        <span>{t('nav.more')}</span>
      </button>
      {tab(
        href({ section: 'me' }),
        route.section === 'me',
        t('nav.me'),
        <span className="nx-tabbar__me">
          <Avatar p={me} size={22} showStatus={false} ringColor="transparent" />
          {outdated && <span className="nx-tabbar__alert" aria-hidden />}
        </span>,
      )}
      <Menu
        open={menu.open}
        anchor={menu.anchor}
        onClose={menu.close}
        entries={more.map((m) => ({
          key: m.key,
          label: t(m.label),
          icon: m.icon,
          onSelect: () => navigate(m.to, { replace: true }),
        }))}
      />
    </nav>
  )
}
