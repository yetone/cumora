/**
 * The phone's More sheet: the sections that are not tabs, over a copy of the
 * tab bar that lies where the bar itself does. It is also where a person
 * chooses their tabs. A section dragged onto the bar becomes a tab and a tab
 * dragged off it leaves; in edit mode a tap does the same, through a menu
 * where there is a choice to make.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { motion } from 'framer-motion'
import { useT } from '@/lib/i18n'
import { NAV_META } from './Rail'
import type { RailSection } from './railLayout'
import { ensureRailPrefsLoaded, useRailEditable } from './railStore'
import { unreadBadge } from './shellState'
import { useTabBarDrag } from './tabBarDrag'
import {
  DEFAULT_TAB_BAR_LAYOUT, moveTab, placeTab, removeTab, replaceTab, resetTabBar, splitTabBar,
  type TabBarChange, type TabBarLayout, type TabBarView, type TabDrop,
} from './tabBarLayout'
import { updateTabBarLayout } from './tabBarStore'
import { anchorFrom, Dialog, IconButton, Menu, Portal, useMenu, type MenuEntry, type MenuItem } from './ui/primitives'
import { IArrowLeft, IArrowRight, IExpand, ILock, IMore, IPencil, IPlus, IRefresh, IX } from './ui/icons'

interface SheetProps {
  view: TabBarView
  layout: TabBarLayout
  /** The section on screen. */
  current: RailSection | null
  unreadOf: (section: RailSection) => number
  /** Leave the sheet for a section. */
  onOpen: (section: RailSection) => void
  onClose: () => void
}

export function TabBarSheet({ open, ...sheet }: SheetProps & { open: boolean }) {
  const t = useT()
  return (
    <Dialog open={open} onClose={sheet.onClose} title={t('nav.more')} bare className="nx-tabsheet">
      <Sheet {...sheet} />
    </Dialog>
  )
}

const dropChange = (view: TabBarView, section: RailSection, drop: TabDrop): TabBarChange =>
  drop.kind === 'place' ? placeTab(view, section, drop.before)
    : drop.kind === 'replace' ? replaceTab(view, section, drop.target)
      : removeTab(section)

function Sheet({ view, layout, current, unreadOf, onOpen, onClose }: SheetProps) {
  const t = useT()
  const box = useRef<HTMLDivElement>(null)
  const grid = useRef<HTMLDivElement>(null)
  const loaded = useRailEditable()
  const [editing, setEditing] = useState(false)
  const menu = useMenu()
  /** The section the menu is for. */
  const [picked, setPicked] = useState<RailSection | null>(null)
  const moved = useRef<RailSection | null>(null)
  const { tabs, overflow, more } = useMemo(() => splitTabBar(view, layout), [view, layout])
  const full = tabs.length >= view.limit

  useEffect(ensureRailPrefsLoaded, [])
  // While the bar is edited the tiles never get shorter: a row that empties
  // would bring Reset or Done down to where a tile was, under the next tap.
  useLayoutEffect(() => {
    const el = grid.current
    if (editing && el) el.style.minHeight = getComputedStyle(el).height
  })
  // A section a tap or a menu moved keeps the focus where it lands. The first
  // section takes it when the button that had it leaves or is disabled.
  useLayoutEffect(() => {
    const section = moved.current
    moved.current = null
    if (section) box.current?.querySelector<HTMLElement>(`[data-section="${section}"]`)?.focus({ preventScroll: true })
  }, [layout, editing])

  const act = (section: RailSection, change: TabBarChange) => {
    if (updateTabBarLayout(change)) moved.current = section
  }
  /** The first section a layout shows here: a tile, or the last tab when every section is one. */
  const first = (of: TabBarLayout): RailSection => {
    const shown = splitTabBar(view, of)
    return shown.more[0] ?? shown.tabs[shown.tabs.length - 1]
  }
  const pick = (el: Element, section: RailSection) => {
    setPicked(section)
    menu.openAt(anchorFrom(el))
  }
  const drag = useTabBarDrag(box, view, layout, {
    hold: !editing,
    lift: () => setEditing(true),
    drop: (section, drop) => updateTabBarLayout(dropChange(view, section, drop)),
  })

  const remove = (section: RailSection): MenuItem => ({
    key: 'remove', label: t('nav.tabBar.remove'), icon: <IX />, onSelect: () => act(section, removeTab(section)),
  })
  const at = picked === null ? -1 : tabs.indexOf(picked)
  const entries: MenuEntry[] = picked === null ? [] : at >= 0 ? [
    { key: 'left', label: t('nav.tabBar.moveLeft'), icon: <IArrowLeft />, disabled: at <= 1, onSelect: () => act(picked, moveTab(view, picked, -1)) },
    { key: 'right', label: t('nav.tabBar.moveRight'), icon: <IArrowRight />, disabled: at === tabs.length - 1, onSelect: () => act(picked, moveTab(view, picked, 1)) },
    'sep',
    remove(picked),
  ] : [
    { label: t('nav.tabBar.replace') },
    ...tabs.slice(1).map((target): MenuEntry => ({
      key: target, label: t(NAV_META[target].label), icon: NAV_META[target].icon, onSelect: () => act(picked, replaceTab(view, picked, target)),
    })),
    ...(overflow.includes(picked) ? ['sep' as const, remove(picked)] : []),
  ]

  return (
    <div ref={box} className="nx-tabsheet__box" data-editing={editing || undefined} onContextMenu={(e) => e.preventDefault()}>
      <header className="nx-dialog__head">
        {editing ? (
          <>
            <h2>{t('nav.tabBar.hint')}</h2>
            <span className="nx-mono nx-tabsheet__count" role="img" aria-label={t('nav.tabBar.count', { count: tabs.length, limit: view.limit })}>
              {tabs.length}/{view.limit}
            </span>
            <IconButton
              label={t('nav.rail.reset')}
              disabled={layout.tabs.join() === DEFAULT_TAB_BAR_LAYOUT.tabs.join()}
              onClick={() => act(first(DEFAULT_TAB_BAR_LAYOUT), resetTabBar())}
            >
              <IRefresh />
            </IconButton>
            <button type="button" className="nx-btn nx-btn--primary nx-btn--sm" onClick={onClose}>{t('common.done')}</button>
          </>
        ) : (
          <>
            <h2>{t('nav.more')}</h2>
            <button
              type="button"
              className="nx-btn nx-btn--outline nx-btn--sm"
              disabled={!loaded}
              onClick={() => {
                moved.current = first(layout)
                setEditing(true)
              }}
            >
              <IPencil />{t('nav.tabBar.edit')}
            </button>
          </>
        )}
      </header>
      <div className="nx-tabsheet__tiles nx-scroll">
        <div ref={grid} className="nx-mesheet__grid nx-tabsheet__grid">
          {more.map((section) => (
            <button
              key={section}
              type="button"
              className="nx-mesheet__tile nx-tabsheet__item"
              data-section={section}
              data-haptic
              data-lifted={drag.carry?.section === section || undefined}
              aria-current={section === current ? 'page' : undefined}
              aria-haspopup={editing && full ? 'menu' : undefined}
              onPointerDown={loaded ? (e) => drag.onPointerDown(e, section) : undefined}
              onClick={(e) => {
                if (!editing) onOpen(section)
                else if (full) pick(e.currentTarget, section)
                else act(section, placeTab(view, section, null))
              }}
            >
              <span className="nx-mesheet__icon">
                {NAV_META[section].icon}
                {unreadOf(section) > 0 && <span className="nx-badge nx-tabsheet__badge">{unreadBadge(unreadOf(section))}</span>}
              </span>
              {t(NAV_META[section].label)}
              {editing && <i className="nx-tabsheet__mark nx-tabsheet__mark--add" role="img" aria-label={t('nav.tabBar.add')}><IPlus /></i>}
              {editing && overflow.includes(section) && (
                <i className="nx-tabsheet__mark nx-tabsheet__mark--wide" role="img" aria-label={t('nav.tabBar.wide')}><IExpand /></i>
              )}
            </button>
          ))}
        </div>
      </div>
      <div className="nx-tabsheet__dock">
        <div className="nx-tabsheet__bar" role="group" aria-label={t('nav.sections')} data-tab-bar>
          {tabs.map((section) => {
            const fixed = section === 'chats'
            return (
              <button
                key={section}
                type="button"
                className="nx-tabsheet__tab nx-tabsheet__item"
                data-section={section}
                data-haptic
                data-lifted={drag.carry?.section === section || undefined}
                aria-current={section === current ? 'page' : undefined}
                aria-haspopup={editing && !fixed ? 'menu' : undefined}
                aria-disabled={(editing && fixed) || undefined}
                onPointerDown={loaded && !fixed ? (e) => drag.onPointerDown(e, section) : undefined}
                onClick={(e) => {
                  if (!editing) onOpen(section)
                  else if (!fixed) pick(e.currentTarget, section)
                }}
              >
                <span className="nx-tabbar__icon">
                  {NAV_META[section].icon}
                  {unreadOf(section) > 0 && <span className="nx-badge nx-tabbar__badge">{unreadBadge(unreadOf(section))}</span>}
                </span>
                <span className="nx-tabsheet__label">{t(NAV_META[section].label)}</span>
                {editing && (fixed
                  ? <i className="nx-tabsheet__mark" role="img" aria-label={t('nav.tabBar.fixed')}><ILock /></i>
                  : <i className="nx-tabsheet__mark" aria-hidden><IMore /></i>)}
              </button>
            )
          })}
        </div>
        <IconButton ring label={t('common.close')} className="nx-tabsheet__close" onClick={onClose}><IX /></IconButton>
      </div>
      <Menu open={menu.open} anchor={menu.anchor} onClose={menu.close} entries={entries} />
      {drag.carry && (
        <Portal>
          <motion.div
            className="nx-tabsheet__carry"
            style={{ x: drag.carry.x, y: drag.carry.y, width: drag.carry.width, height: drag.carry.height }}
            aria-hidden
          >
            <span className="nx-tabbar__icon">{NAV_META[drag.carry.section].icon}</span>
            <span className="nx-tabsheet__label">{t(NAV_META[drag.carry.section].label)}</span>
          </motion.div>
        </Portal>
      )}
    </div>
  )
}
