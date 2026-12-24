/**
 * The phone tab bar: Chats and the sections the person chose, on a bar of
 * liquid glass (glisse's TabBar), and a round glass button beside it with a
 * sheet of the rest, as iOS 26 sets a tab bar's search apart. It floats over
 * the screen it switches.
 * Its glass bends nothing, not even the labels under the lens that lifts with
 * a finger (styles/shell.css): a phone needs longer than a frame to draw the
 * filters that do.
 */
import { forwardRef, useMemo, useState, type AnchorHTMLAttributes, type CSSProperties } from 'react'
import { Button, TabBar as GlassTabBar } from 'glisse'
import { useT } from '@/lib/i18n'
import { NAV_META, useAvailableSections } from './Rail'
import { DEFAULT_RAIL_ORDER, type RailSection } from './railLayout'
import { href, linkClick, navigate, useRoute, type Route } from './router'
import { unreadBadge, useMailUnread, useUnreadTotal } from './shellState'
import { splitTabBar, tabBarLimit, WIDE_TAB_BAR_QUERY } from './tabBarLayout'
import { TabBarSheet } from './TabBarSheet'
import { useTabBarLayout } from './tabBarStore'
import { useMedia } from './ui/primitives'
import { IGrid } from './ui/icons'

/** The phone's library holds documents and boards, one at a time. */
export type LibraryTab = 'documents' | 'boards'

export function libraryTabOf(route: Route): LibraryTab {
  return route.search.get('tab') === 'boards' ? 'boards' : 'documents'
}

const libraryHref = (tab: LibraryTab) => href({ section: 'library', params: { tab } })

/** Where a section opens on a phone: documents and boards share the library. */
function sectionHref(section: RailSection): string {
  if (section === 'docs') return libraryHref('documents')
  if (section === 'boards') return libraryHref('boards')
  return href({ section })
}

/** The section a phone route shows. */
function sectionOf(route: Route): RailSection | null {
  if (route.section === 'library') return libraryTabOf(route) === 'boards' ? 'boards' : 'docs'
  return DEFAULT_RAIL_ORDER.find((s) => s === route.section) ?? null
}

/** Tabs replace the history entry, so Back leaves the section instead of
 *  walking through every tab the user touched. */
const TabLink = forwardRef<HTMLAnchorElement, AnchorHTMLAttributes<HTMLAnchorElement>>(function TabLink({ href, ...props }, ref) {
  return <a ref={ref} href={href} {...props} data-haptic onClick={(e) => linkClick(e, { replace: true })} />
})

/** `column`: a split screen's bar, which lies under the chat list. */
export function TabBar({ column = false }: { column?: boolean }) {
  const t = useT()
  const route = useRoute()
  const unread = useUnreadTotal()
  const mailUnread = useMailUnread()
  const available = useAvailableSections()
  const layout = useTabBarLayout()
  const limit = tabBarLimit(useMedia(WIDE_TAB_BAR_QUERY), column)
  const view = useMemo(() => ({ available, limit }), [available, limit])
  const { tabs, more } = useMemo(() => splitTabBar(view, layout), [view, layout])
  const [sheet, setSheet] = useState(false)
  const current = sectionOf(route)
  const selected = current !== null && tabs.includes(current) ? current : null
  const unreadOf = (section: RailSection) => (section === 'chats' ? unread : section === 'mail' ? mailUnread : 0)
  const moreUnread = more.includes('mail') ? mailUnread : 0
  const moreActive = selected === null
  return (
    <div className="nx-tabbar" data-glisse-refraction="off" style={{ '--nx-tabs': tabs.length } as CSSProperties}>
      <GlassTabBar
        className="nx-tabbar__tabs"
        aria-label={t('nav.sections')}
        link={TabLink}
        value={selected}
        items={tabs.map((section) => ({
          value: section,
          label: t(NAV_META[section].label),
          href: sectionHref(section),
          icon: (
            <span className="nx-tabbar__icon">
              {NAV_META[section].icon}
              {unreadOf(section) > 0 && <span className="nx-badge nx-tabbar__badge">{unreadBadge(unreadOf(section))}</span>}
            </span>
          ),
        }))}
      />
      <Button
        className="nx-tabbar__more"
        icon={(
          <span className="nx-tabbar__icon">
            <IGrid />
            {moreUnread > 0 && <span className="nx-badge nx-tabbar__badge">{unreadBadge(moreUnread)}</span>}
          </span>
        )}
        aria-label={t('nav.more')}
        aria-haspopup="dialog"
        aria-current={moreActive ? 'page' : undefined}
        tint={moreActive ? 'var(--primary)' : undefined}
        data-haptic
        onClick={() => setSheet(true)}
      />
      <TabBarSheet
        open={sheet}
        onClose={() => setSheet(false)}
        view={view}
        layout={layout}
        current={current}
        unreadOf={unreadOf}
        onOpen={(section) => {
          setSheet(false)
          navigate(sectionHref(section), { replace: true })
        }}
      />
    </div>
  )
}
