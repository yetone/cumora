/**
 * The desktop left section rail. Every available section can be hidden or
 * reordered from its right-click menu (long-press on touch, Shift+F10 / Menu
 * key on keyboard) and dragged with a mouse. When one or more sections are
 * hidden, a chevron toggle at the bottom of the section list expands them
 * inline for direct navigation; right-clicking or long-pressing empty space,
 * the toggle, or a hidden section restores hidden sections or resets the layout.
 */
import { useCallback, useEffect, useId, useMemo, useState, type DragEvent, type KeyboardEvent } from 'react'
import { useT, type MessageKey } from '@/lib/i18n'
import { useAppearanceStore, type Appearance } from '@/lib/theme'
import { useDevtools } from '@/stores/devtools'
import { useHold } from './hooks'
import {
  DEFAULT_RAIL_ORDER, hideRailSection, isRailCustomized, moveRailSection, nextSectionAfterHide,
  partitionRailSections, placeRailSection, railDropSide, resetRailLayout, showAllRailSections,
  showRailSection, type RailSection,
} from './railLayout'
import {
  ensureRailPrefsLoaded, updateRailLayout, useRailDrag, useRailEditable, useRailLayout,
  type DropSide,
} from './railStore'
import { openSettings } from './MeAvatar'
import { href, isSettingsOpen, linkClick, navigate, selectedRoom, useRoute, useSelectedRoom } from './router'
import { unreadBadge, useIsOwner, useMailUnread, useUnreadTotal } from './shellState'
import {
  IArrowDown, IArrowUp, IBoard, ICalendar, IChat, ICheck, IChevronDown, IDoc, IEye, IEyeOff, IGear,
  IMail, IMonitor, IMoon, IObserve, IRefresh, IShip, ISun, IWhisper,
} from './ui/icons'
import {
  anchorFrom, Menu, useCoarse, useMenu, useTooltip,
  type MenuAnchor, type MenuEntry,
} from './ui/primitives'

interface NavMeta { label: MessageKey; icon: JSX.Element }

const NAV_META: Record<RailSection, NavMeta> = {
  chats: { label: 'nav.chats', icon: <IChat /> },
  mail: { label: 'nav.mail', icon: <IMail /> },
  whispers: { label: 'nav.whispers', icon: <IWhisper /> },
  shipping: { label: 'nav.ship', icon: <IShip /> },
  observability: { label: 'nav.observe', icon: <IObserve /> },
  boards: { label: 'nav.boards', icon: <IBoard /> },
  calendar: { label: 'nav.calendar', icon: <ICalendar /> },
  docs: { label: 'nav.docs', icon: <IDoc /> },
}

const RAIL_MIME = 'application/x-nx-rail-section'
const carriesRailSection = (e: DragEvent) => e.dataTransfer.types.includes(RAIL_MIME)

let dragFrame = 0

function sectionHref(section: RailSection, room: string | null): string {
  return href({ section, id: section === 'chats' ? room : null })
}

/** Whispers are for the workspace owner (the server gates them), observability
 *  for workspaces with devtools on. */
function useAvailableSections(): RailSection[] {
  const owner = useIsOwner()
  const devtools = useDevtools((s) => s.enabled)
  return useMemo(
    () => DEFAULT_RAIL_ORDER.filter((s) => (s !== 'whispers' || owner) && (s !== 'observability' || devtools)),
    [owner, devtools],
  )
}

type RailMenuTarget = { kind: 'item'; section: RailSection } | { kind: 'empty' }

export function Rail() {
  const t = useT()
  const coarse = useCoarse()
  const available = useAvailableSections()
  const layout = useRailLayout()
  const editable = useRailEditable()
  const route = useRoute()
  const settingsOpen = isSettingsOpen(route)

  const { visible, hidden } = useMemo(
    () => partitionRailSections(available, layout),
    [available, layout],
  )
  const customized = useMemo(
    () => isRailCustomized(available, layout),
    [available, layout],
  )

  const [hiddenOpen, setHiddenOpen] = useState(false)
  const hiddenListId = useId()
  const showingHidden = hiddenOpen && hidden.length > 0

  useEffect(() => {
    if (hidden.length === 0) setHiddenOpen(false)
  }, [hidden.length])

  const [menuState, setMenuState] = useState<{ target: RailMenuTarget | null; anchor: MenuAnchor | null }>({
    target: null,
    anchor: null,
  })
  const closeMenu = useCallback(() => setMenuState((s) => ({ ...s, anchor: null })), [])
  const openItemMenu = useCallback((section: RailSection, anchor: MenuAnchor) => {
    ensureRailPrefsLoaded()
    setMenuState({ target: { kind: 'item', section }, anchor })
  }, [])
  const openEmptyMenu = useCallback((anchor: MenuAnchor) => {
    ensureRailPrefsLoaded()
    setMenuState({ target: { kind: 'empty' }, anchor })
  }, [])

  const railHold = useHold((x, y) => openEmptyMenu({ x, y }))

  const hideSection = useCallback((section: RailSection) => {
    const next = nextSectionAfterHide(available, layout, section, route.section)
    if (!updateRailLayout(hideRailSection(section))) return
    if (next) navigate(sectionHref(next, selectedRoom()), { replace: true })
  }, [available, layout, route.section])

  const hiddenEntries: MenuEntry[] = hidden.map((s) => ({
    key: `show-${s}`,
    label: t(NAV_META[s].label),
    icon: NAV_META[s].icon,
    disabled: !editable,
    onSelect: () => { updateRailLayout(showRailSection(s)) },
  }))
  const showAllEntry: MenuEntry[] = hidden.length > 1
    ? [{
        key: 'show-all',
        label: t('nav.rail.showAll'),
        icon: <IEye />,
        disabled: !editable,
        onSelect: () => { updateRailLayout(showAllRailSections(available)) },
      }]
    : []
  const resetEntry: MenuEntry = {
    key: 'reset',
    label: t('nav.rail.reset'),
    icon: <IRefresh />,
    disabled: !editable || !customized,
    onSelect: () => { updateRailLayout(resetRailLayout()) },
  }

  let entries: MenuEntry[] = []
  if (menuState.target?.kind === 'item') {
    const { section } = menuState.target
    const at = visible.indexOf(section)
    const isHidden = hidden.includes(section)
    entries = [
      { label: t(NAV_META[section].label) },
      ...(at > 0
        ? [{
            key: 'up',
            label: t('nav.rail.moveUp'),
            icon: <IArrowUp />,
            disabled: !editable,
            onSelect: () => { updateRailLayout(moveRailSection(available, section, -1)) },
          }]
        : []),
      ...(at >= 0 && at < visible.length - 1
        ? [{
            key: 'down',
            label: t('nav.rail.moveDown'),
            icon: <IArrowDown />,
            disabled: !editable,
            onSelect: () => { updateRailLayout(moveRailSection(available, section, 1)) },
          }]
        : []),
      isHidden
        ? {
            key: 'show',
            label: t('nav.rail.show'),
            icon: <IEye />,
            disabled: !editable,
            onSelect: () => { updateRailLayout(showRailSection(section)) },
          }
        : {
            key: 'hide',
            label: t('nav.rail.hide'),
            icon: <IEyeOff />,
            disabled: !editable,
            onSelect: () => hideSection(section),
          },
      'sep',
      ...(hidden.length > 0
        ? [{
            key: 'hidden',
            label: t('nav.rail.hidden'),
            icon: <IEye />,
            detail: String(hidden.length),
            submenu: [
              ...hiddenEntries,
              ...(showAllEntry.length > 0 ? ['sep' as const, ...showAllEntry] : []),
            ],
          }]
        : []),
      resetEntry,
    ]
  } else if (menuState.target?.kind === 'empty') {
    entries = hidden.length > 0
      ? [
          { label: t('nav.rail.showHidden') },
          ...hiddenEntries,
          'sep',
          ...showAllEntry,
          resetEntry,
        ]
      : [
          { label: t('nav.sections') },
          resetEntry,
        ]
  }

  const onListDragOver = (e: DragEvent<HTMLDivElement>) => {
    if (coarse || !editable || !carriesRailSection(e)) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    const last = visible[visible.length - 1]
    if (!last) return
    const links = e.currentTarget.querySelectorAll<HTMLElement>('[data-rail-section]:not([data-rail-hidden])')
    const lastEl = links[links.length - 1]
    if (!lastEl || e.clientY < lastEl.getBoundingClientRect().bottom) return
    const nextSide = railDropSide(visible, useRailDrag.getState().dragging, last, 'after')
    useRailDrag.getState().setDrop(nextSide ? last : null, nextSide)
  }

  const onListDragLeave = (e: DragEvent<HTMLDivElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
      useRailDrag.getState().setDrop(null, null)
    }
  }

  const onListDrop = (e: DragEvent<HTMLDivElement>) => {
    if (coarse || !editable || !carriesRailSection(e)) return
    e.preventDefault()
    const moved = e.dataTransfer.getData(RAIL_MIME) as RailSection
    const { target, side } = useRailDrag.getState()
    const last = visible[visible.length - 1]
    const links = e.currentTarget.querySelectorAll<HTMLElement>('[data-rail-section]:not([data-rail-hidden])')
    const lastEl = links[links.length - 1]
    const belowLast = lastEl !== undefined && e.clientY >= lastEl.getBoundingClientRect().bottom
    cancelAnimationFrame(dragFrame)
    useRailDrag.getState().clear()
    if (!moved) return
    if (belowLast && last && railDropSide(visible, moved, last, 'after')) {
      updateRailLayout(placeRailSection(moved, last, 'after'))
    } else if (target && side && railDropSide(visible, moved, target, side)) {
      updateRailLayout(placeRailSection(moved, target, side))
    }
  }

  return (
    <nav
      className="nx-rail"
      aria-label={t('nav.sections')}
      {...railHold}
      onTouchStart={(e) => {
        if (e.target instanceof Element && e.target.closest('[data-rail-section], button')) return
        railHold.onTouchStart(e)
      }}
      onContextMenu={(e) => {
        if (e.target instanceof Element && e.target.closest('[data-rail-section], .nx-rail__foot')) return
        railHold.onContextMenu(e)
      }}
    >
      <div
        className="nx-rail__items"
        onDragOver={onListDragOver}
        onDragLeave={onListDragLeave}
        onDrop={onListDrop}
      >
        <RailSectionList
          visible={visible}
          hidden={hidden}
          hiddenOpen={showingHidden}
          hiddenListId={hiddenListId}
          activeSection={settingsOpen ? null : route.section}
          editable={editable}
          onToggleHidden={() => setHiddenOpen((v) => !v)}
          onOpenItemMenu={openItemMenu}
          onOpenEmptyMenu={openEmptyMenu}
        />
      </div>
      <div className="nx-rail__foot">
        <AppearanceButton />
        <SettingsButton active={settingsOpen} />
      </div>
      <Menu
        open={menuState.anchor !== null}
        anchor={menuState.anchor}
        onClose={closeMenu}
        entries={entries}
      />
    </nav>
  )
}

/** Top section group inside `.nx-rail__items`: visible section links, followed
 *  by the inline hidden-sections chevron toggle and expandable hidden links
 *  whenever at least one section is hidden. */
export function RailSectionList({
  visible,
  hidden,
  hiddenOpen,
  hiddenListId,
  activeSection,
  editable,
  onToggleHidden,
  onOpenItemMenu,
  onOpenEmptyMenu,
}: {
  visible: readonly RailSection[]
  hidden: readonly RailSection[]
  hiddenOpen: boolean
  hiddenListId: string
  activeSection: string | null
  editable: boolean
  onToggleHidden: () => void
  onOpenItemMenu: (section: RailSection, anchor: MenuAnchor) => void
  onOpenEmptyMenu?: (anchor: MenuAnchor) => void
}) {
  const showingHidden = hiddenOpen && hidden.length > 0
  return (
    <>
      {visible.map((section) => (
        <RailLink
          key={section}
          section={section}
          active={activeSection === section}
          visible={visible}
          editable={editable}
          onOpenMenu={onOpenItemMenu}
        />
      ))}
      {hidden.length > 0 && (
        <HiddenRailToggle
          open={showingHidden}
          controlsId={hiddenListId}
          onToggle={onToggleHidden}
          onOpenMenu={onOpenEmptyMenu}
        />
      )}
      {showingHidden && (
        <div id={hiddenListId} className="nx-rail__hidden">
          {hidden.map((section) => (
            <RailLink
              key={section}
              section={section}
              active={activeSection === section}
              visible={visible}
              editable={editable}
              hidden
              onOpenMenu={onOpenItemMenu}
            />
          ))}
        </div>
      )}
    </>
  )
}

/** Expand/collapse toggle pinned directly below the visible rail icons when
 *  at least one available section is hidden. */
export function HiddenRailToggle({ open, controlsId, onToggle, onOpenMenu }: {
  open: boolean
  controlsId: string
  onToggle: () => void
  onOpenMenu?: (anchor: MenuAnchor) => void
}) {
  const t = useT()
  const label = t(open ? 'nav.rail.collapseHidden' : 'nav.rail.expandHidden')
  const tip = useTooltip(label)
  const hold = useHold((x, y) => onOpenMenu?.({ x, y }))

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!onOpenMenu) return
    if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return
    e.preventDefault()
    onOpenMenu(anchorFrom(e.currentTarget))
  }

  return (
    <button
      type="button"
      className="nx-rail__item nx-rail__toggle"
      data-haptic
      aria-label={label}
      aria-expanded={open}
      aria-controls={open ? controlsId : undefined}
      onClick={onToggle}
      onKeyDown={onKeyDown}
      {...tip}
      {...(onOpenMenu ? hold : {})}
      onTouchStart={onOpenMenu ? (e) => { e.stopPropagation(); hold.onTouchStart(e) } : undefined}
      onContextMenu={onOpenMenu ? (e) => { e.stopPropagation(); hold.onContextMenu(e) } : undefined}
    >
      <IChevronDown className="nx-rail__chev" />
    </button>
  )
}

function RailLink({ section, active, visible, editable, hidden = false, onOpenMenu }: {
  section: RailSection
  active: boolean
  visible: readonly RailSection[]
  editable: boolean
  hidden?: boolean
  onOpenMenu: (section: RailSection, anchor: MenuAnchor) => void
}) {
  const t = useT()
  const coarse = useCoarse()
  const meta = NAV_META[section]
  const tip = useTooltip(t(meta.label))
  const chats = useUnreadTotal()
  const mail = useMailUnread()
  const unread = section === 'chats' ? chats : section === 'mail' ? mail : 0
  // Coming back to chats reopens the room that was open.
  const room = useSelectedRoom()
  const hold = useHold((x, y) => onOpenMenu(section, { x, y }))
  const dragging = useRailDrag((s) => !hidden && s.dragging === section)
  const dropSide = useRailDrag((s) => (!hidden && s.target === section ? s.side : null))
  const canDrag = !coarse && editable && !hidden

  const onKeyDown = (e: KeyboardEvent<HTMLAnchorElement>) => {
    if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return
    e.preventDefault()
    onOpenMenu(section, anchorFrom(e.currentTarget))
  }

  const dragProps = canDrag
    ? {
        draggable: true,
        'data-dragging': dragging || undefined,
        'data-drop-side': dropSide ?? undefined,
        onDragStart: (e: DragEvent<HTMLAnchorElement>) => {
          e.dataTransfer.clearData()
          e.dataTransfer.setData(RAIL_MIME, section)
          const r = e.currentTarget.getBoundingClientRect()
          e.dataTransfer.setDragImage(e.currentTarget, e.clientX - r.left, e.clientY - r.top)
          e.dataTransfer.effectAllowed = 'move'
          dragFrame = requestAnimationFrame(() => useRailDrag.getState().setDragging(section))
        },
        onDragEnd: () => {
          cancelAnimationFrame(dragFrame)
          useRailDrag.getState().clear()
        },
        onDragOver: (e: DragEvent<HTMLAnchorElement>) => {
          if (!carriesRailSection(e)) return
          e.preventDefault()
          e.stopPropagation()
          e.dataTransfer.dropEffect = 'move'
          const r = e.currentTarget.getBoundingClientRect()
          const rawSide: DropSide = e.clientY < r.top + r.height / 2 ? 'before' : 'after'
          const nextSide = railDropSide(visible, useRailDrag.getState().dragging, section, rawSide)
          useRailDrag.getState().setDrop(nextSide ? section : null, nextSide)
        },
        onDragLeave: (e: DragEvent<HTMLAnchorElement>) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null) && useRailDrag.getState().target === section) {
            useRailDrag.getState().setDrop(null, null)
          }
        },
        onDrop: (e: DragEvent<HTMLAnchorElement>) => {
          if (!carriesRailSection(e)) return
          e.preventDefault()
          e.stopPropagation()
          const moved = e.dataTransfer.getData(RAIL_MIME) as RailSection
          const r = e.currentTarget.getBoundingClientRect()
          const rawSide: DropSide = e.clientY < r.top + r.height / 2 ? 'before' : 'after'
          const nextSide = railDropSide(visible, moved, section, rawSide)
          cancelAnimationFrame(dragFrame)
          useRailDrag.getState().clear()
          if (moved && nextSide) updateRailLayout(placeRailSection(moved, section, nextSide))
        },
      }
    : {}

  return (
    <a
      href={sectionHref(section, room)}
      onClick={linkClick}
      onKeyDown={onKeyDown}
      className="nx-rail__item"
      data-haptic
      data-rail-section={section}
      data-rail-hidden={hidden || undefined}
      aria-current={active ? 'page' : undefined}
      aria-label={t(meta.label)}
      {...tip}
      {...hold}
      {...dragProps}
      onTouchStart={(e) => { e.stopPropagation(); hold.onTouchStart(e) }}
      onContextMenu={(e) => { e.stopPropagation(); hold.onContextMenu(e) }}
    >
      {meta.icon}
      {unread > 0 && <span className="nx-badge nx-rail__badge">{unreadBadge(unread)}</span>}
    </a>
  )
}

/** System / Light / Dark, one click from anywhere on a desktop. */
function AppearanceButton() {
  const t = useT()
  const appearance = useAppearanceStore((s) => s.appearance)
  const setAppearance = useAppearanceStore((s) => s.setAppearance)
  const menu = useMenu()
  const tip = useTooltip(t('common.appearance'))
  const icon = appearance === 'dark' ? <IMoon /> : appearance === 'light' ? <ISun /> : <IMonitor />
  const option = (key: Appearance, label: MessageKey, glyph: JSX.Element) => ({
    key,
    label: t(label),
    icon: appearance === key ? <ICheck /> : glyph,
    onSelect: () => setAppearance(key),
  })
  return (
    <>
      <button
        type="button"
        className="nx-rail__item"
        aria-label={t('common.appearance')}
        aria-haspopup="menu"
        onClick={(e) => menu.toggleFrom(e.currentTarget)}
        {...tip}
      >
        {icon}
      </button>
      <Menu
        open={menu.open}
        anchor={menu.anchor}
        onClose={menu.close}
        entries={[
          { label: t('common.appearance') },
          option('system', 'common.appearance.system', <IMonitor />),
          option('light', 'common.appearance.light', <ISun />),
          option('dark', 'common.appearance.dark', <IMoon />),
        ]}
      />
    </>
  )
}

/** Direct Settings entry pinned at the bottom of the desktop rail. */
export function SettingsButton({ active }: { active: boolean }) {
  const t = useT()
  const label = t('nav.me')
  const tip = useTooltip(label)
  return (
    <button
      type="button"
      className="nx-rail__item"
      data-haptic
      aria-label={label}
      aria-current={active ? 'page' : undefined}
      aria-haspopup="dialog"
      onClick={() => openSettings()}
      {...tip}
    >
      <IGear />
    </button>
  )
}
