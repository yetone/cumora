/**
 * The phone tab bar: two destinations on a bar of liquid glass (glisse's
 * TabBar), and a round glass button beside it with a sheet of the rest, as
 * iOS 26 sets a tab bar's search apart. It floats over the screen it switches.
 * Its glass bends nothing, not even the labels under the lens that lifts with
 * a finger (styles/shell.css): a phone needs longer than a frame to draw the
 * filters that do.
 */
import { forwardRef, type AnchorHTMLAttributes } from 'react'
import { Button, TabBar as GlassTabBar } from 'glisse'
import { useT, type MessageKey } from '@/lib/i18n'
import { useDevtools } from '@/stores/devtools'
import { href, linkClick, navigate, useRoute, type Route } from './router'
import { unreadBadge, useIsOwner, useMailUnread, useUnreadTotal } from './shellState'
import { Menu, useMenu } from './ui/primitives'
import { IBoard, ICalendar, IChat, IDoc, IGrid, IMail, IObserve, IShip, IWhisper } from './ui/icons'

/** The phone's library holds documents and boards, one at a time. */
export type LibraryTab = 'documents' | 'boards'

export function libraryTabOf(route: Route): LibraryTab {
  return route.search.get('tab') === 'boards' ? 'boards' : 'documents'
}

const libraryHref = (tab: LibraryTab) => href({ section: 'library', params: { tab } })

interface MoreItem { key: string; label: MessageKey; icon: JSX.Element; to: string; unread?: number }

/** Tabs replace the history entry, so Back leaves the section instead of
 *  walking through every tab the user touched. */
const TabLink = forwardRef<HTMLAnchorElement, AnchorHTMLAttributes<HTMLAnchorElement>>(function TabLink({ href, ...props }, ref) {
  return <a ref={ref} href={href} {...props} data-haptic onClick={(e) => linkClick(e, { replace: true })} />
})

function selectedTab(route: Route): 'chats' | 'boards' | null {
  if (route.section === 'chats') return 'chats'
  if (route.section === 'library' && libraryTabOf(route) === 'boards') return 'boards'
  return null
}

export function TabBar() {
  const t = useT()
  const route = useRoute()
  const unread = useUnreadTotal()
  const mailUnread = useMailUnread()
  const owner = useIsOwner()
  const devtools = useDevtools((s) => s.enabled)
  const menu = useMenu()
  const selected = selectedTab(route)
  const more: MoreItem[] = [
    { key: 'mail', label: 'nav.mail', icon: <IMail />, to: href({ section: 'mail' }), unread: mailUnread },
    ...(owner ? [{ key: 'whispers', label: 'nav.whispers' as const, icon: <IWhisper />, to: href({ section: 'whispers' }) }] : []),
    { key: 'shipping', label: 'nav.ship', icon: <IShip />, to: href({ section: 'shipping' }) },
    { key: 'calendar', label: 'nav.calendar', icon: <ICalendar />, to: href({ section: 'calendar' }) },
    { key: 'docs', label: 'nav.docs', icon: <IDoc />, to: libraryHref('documents') },
    ...(devtools ? [{ key: 'observability', label: 'nav.observe' as const, icon: <IObserve />, to: href({ section: 'observability' }) }] : []),
  ]
  const moreActive = selected === null
  return (
    <div className="nx-tabbar" data-glisse-refraction="off">
      <GlassTabBar
        className="nx-tabbar__tabs"
        aria-label={t('nav.sections')}
        link={TabLink}
        value={selected}
        items={[
          {
            value: 'chats',
            label: t('nav.chats'),
            href: href({ section: 'chats' }),
            icon: (
              <span className="nx-tabbar__icon">
                <IChat />
                {unread > 0 && <span className="nx-badge nx-tabbar__badge">{unreadBadge(unread)}</span>}
              </span>
            ),
          },
          { value: 'boards', label: t('nav.boards'), href: libraryHref('boards'), icon: <IBoard /> },
        ]}
      />
      <Button
        className="nx-tabbar__more"
        icon={(
          <span className="nx-tabbar__icon">
            <IGrid />
            {mailUnread > 0 && <span className="nx-badge nx-tabbar__badge">{unreadBadge(mailUnread)}</span>}
          </span>
        )}
        aria-label={t('nav.more')}
        aria-haspopup="menu"
        aria-current={moreActive ? 'page' : undefined}
        tint={moreActive ? 'var(--primary)' : undefined}
        data-haptic
        onClick={(e) => menu.toggleFrom(e.currentTarget)}
      />
      <Menu
        open={menu.open}
        anchor={menu.anchor}
        onClose={menu.close}
        entries={more.map((m) => ({
          key: m.key,
          label: t(m.label),
          icon: m.icon,
          detail: m.unread ? <span className="nx-badge">{unreadBadge(m.unread)}</span> : undefined,
          onSelect: () => navigate(m.to, { replace: true }),
        }))}
      />
    </div>
  )
}
