/**
 * A room's panel, opened from the header pill and button: the room's glyph,
 * or a DM peer's avatar that opens their profile, its name (with a gear for
 * person settings in a 1:1 DM), a channel's member count and a group's topic,
 * and the tabs its kind gets (tabs.ts) with Details first. At 1280px and wider
 * a desktop docks it in the right column beside the chat and keeps it open
 * across rooms (layout.ts); below 1280px it stays hidden until opened, when it
 * floats over the chat (RoomPopup). A thread or peek takes its place while it
 * is open. A phone shows it as a full-height sheet over one room (`?room`),
 * which Back closes.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { useT } from '@/lib/i18n'
import { useMe } from '@/stores/auth'
import { useCalendar } from '@/stores/calendar'
import { useConversations } from '@/stores/conversations'
import { useParticipants } from '@/stores/participants'
import type { Conversation } from '@/types'
import { useAdmin } from '../hooks'
import { ROOM_SHEET, closePanel, getRoute, goBack, navigate, openPeek, useRoute, withRoute, type Route } from '../router'
import { canEditAgent } from '../sections/agents/model'
import { openAgentSettings } from '../sections/agents/SettingsDialog'
import { Avatar } from '../ui/Avatar'
import { Dialog, IconButton, Segmented, dialogOpen } from '../ui/primitives'
import { IHash, IMail, ISettings, IX } from '../ui/icons'
import { CodingTab } from './CodingTab'
import { ComputerTab } from './ComputerTab'
import { DetailsTab } from './DetailsTab'
import { FilesTab } from './FilesTab'
import { isPanelDocked, roomPanelOpen, setRoomPanel, setRoomPopup, usePanelDocked, useRoomPanel } from './layout'
import { MembersTab } from './MembersTab'
import { hasRoomRoutines } from './routines'
import { RoutinesTab } from './RoutinesTab'
import { InPanel } from './state'
import { isHumanDirect, shownTab, tabsOf, type Tab } from './tabs'

function panelShown(r: Route, open: boolean): boolean {
  return open && r.section === 'chats' && r.id !== null && r.stack.length === 0
}

/** Whether a desktop shows the room panel now (docked at 1280px+, or as a popup below). */
export function useRoomPanelShown(): boolean {
  const docked = usePanelDocked()
  const route = useRoute()
  const open = useRoomPanel((s) => roomPanelOpen(s, docked))
  return panelShown(route, open)
}

/** The desktop's pill, header button and close button. The room panel is the
 *  floor of the panel's stack, so opening it closes the stack. */
export function toggleRoomPanel(): void {
  const r = getRoute()
  const docked = isPanelDocked()
  const open = roomPanelOpen(useRoomPanel.getState(), docked)
  if (panelShown(r, open)) {
    if (docked) setRoomPanel({ open: false })
    else setRoomPopup(false)
    return
  }
  if (docked) setRoomPanel({ open: true })
  else setRoomPopup(true)
  if (r.stack.length > 0) closePanel()
}

function sheetShown(r: Route): boolean {
  return r.search.has(ROOM_SHEET) && r.stack.length === 0
}

/** The phone's pill. A push, so Back closes the sheet. */
export function openRoomSheet(): void {
  navigate(withRoute(getRoute(), { params: { [ROOM_SHEET]: '1' }, stack: [] }))
}

function Identity({ c, onEditTopic }: { c: Conversation; onEditTopic: () => void }) {
  const t = useT()
  const me = useMe()
  const admin = useAdmin()
  const peer = useParticipants((s) => (c.kind === 'direct' ? s.byId[c.members.find((m) => m !== me) ?? ''] : undefined))
  const agents = useParticipants((s) => c.members.filter((m) => s.byId[m]?.kind === 'agent').length)
  const people = useParticipants((s) => c.members.filter((m) => s.byId[m]?.kind === 'human').length)
  return (
    <div className="nx-panel__who">
      {peer
        ? (
          <button type="button" className="nx-panel__peer" aria-label={t('panel.profile')} onClick={() => openPeek({ kind: 'agent', id: peer.id })}>
            <Avatar p={peer} size={48} presence />
          </button>
        )
        : <span className="nx-panel__room">{c.kind === 'email' ? <IMail /> : <IHash />}</span>}
      <div className="nx-panel__name" data-gear={peer ? '' : undefined}>
        <b>{c.title}</b>
        {peer && (
          <IconButton small label={t('panel.personSettings', { name: peer.name })} onClick={() => (canEditAgent(peer, admin) ? openAgentSettings(peer.id) : openPeek({ kind: 'agent', id: peer.id }))}>
            <ISettings />
          </IconButton>
        )}
      </div>
      {c.kind !== 'direct' && (
        <span className="nx-panel__count">{t('panel.memberKinds', { n: c.members.length, agents, people })}</span>
      )}
      {c.kind === 'group' && (
        <button type="button" className="nx-panel__topic" data-empty={c.topic ? undefined : ''} onClick={onEditTopic}>
          {c.topic || t('panel.addTopic')}
        </button>
      )}
    </div>
  )
}

function TabBody({ tab, c, phone, topicFocus }: { tab: Tab; c: Conversation; phone: boolean; topicFocus: number }) {
  switch (tab) {
    case 'details': return <DetailsTab key={c.id} c={c} focusTopic={topicFocus} />
    case 'routines': return <RoutinesTab c={c} phone={phone} />
    case 'members': return <MembersTab c={c} />
    case 'files': return <FilesTab key={c.id} c={c} phone={phone} />
    case 'computer': return <ComputerTab c={c} />
    case 'coding': return <CodingTab key={c.id} c={c} phone={phone} />
    default: {
      const _exhaustive: never = tab
      return _exhaustive
    }
  }
}

function PanelContent({ c, phone }: { c: Conversation; phone: boolean }) {
  const t = useT()
  const [topicFocus, setTopicFocus] = useState(0)
  const stored = useRoomPanel((s) => s.tab)
  const humanDirect = useParticipants((s) => isHumanDirect(c, s.byId))
  useEffect(() => {
    if (!humanDirect) return
    const cal = useCalendar.getState()
    if (!cal.loaded && !cal.loading && !cal.error) void cal.load()
  }, [humanDirect])
  const hasRoutines = useCalendar((s) => (humanDirect && s.loaded ? hasRoomRoutines(s.events, c) : false))
  const tabs = useParticipants((s) => tabsOf(c, s.byId, { hasRoutines }))
  const tab = useParticipants((s) => shownTab(c, s.byId, stored, { hasRoutines }))
  const editTopic = useCallback(() => {
    setRoomPanel({ tab: 'details' })
    setTopicFocus((n) => n + 1)
  }, [])
  return (
    <InPanel.Provider value>
    <div className="nx-room-panel">
      <Identity c={c} onEditTopic={editTopic} />
      {tabs.length > 1 && (
        <Segmented
          label={t('chat.details')}
          value={tab}
          onChange={(k) => setRoomPanel({ tab: k })}
          items={tabs.map((k) => ({ key: k, label: t(`panel.${k}`) }))}
        />
      )}
      <TabBody tab={tab} c={c} phone={phone} topicFocus={topicFocus} />
    </div>
    </InPanel.Provider>
  )
}

/** The desktop's right column; its left edge is a grip that resizes it. */
export function RightPanel({ convoId, onResizeStart }: { convoId: string; onResizeStart: (e: React.MouseEvent) => void }) {
  const t = useT()
  const c = useConversations((s) => s.list.find((x) => x.id === convoId))
  if (!c) return null
  return (
    <aside className="nx-panel" aria-label={t('chat.details')}>
      <div className="nx-panel__grip" onMouseDown={onResizeStart} aria-hidden />
      <div className="nx-panel__scroll nx-scroll">
        <div className="nx-panel__bar">
          <IconButton small label={t('common.close')} onClick={toggleRoomPanel}><IX /></IconButton>
        </div>
        <PanelContent c={c} phone={false} />
      </div>
    </aside>
  )
}

/** Below 1280px the panel opens floating over the chat on demand
 *  (chat/ChatsLayout.tsx); a click beside it or Esc closes it. */
export function RoomPopup({ convoId, left, width, onResizeStart }: {
  convoId: string
  left: number
  width: string
  onResizeStart: (e: React.MouseEvent) => void
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !dialogOpen()) setRoomPopup(false)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return (
    <>
      <div className="nx-panel-scrim" style={{ left }} onPointerDown={() => setRoomPopup(false)} aria-hidden />
      <div className="nx-panel-pop" style={{ width }}>
        <RightPanel convoId={convoId} onResizeStart={onResizeStart} />
      </div>
    </>
  )
}

/** The phone's sheet. */
export function RoomSheet({ c }: { c: Conversation }) {
  const t = useT()
  const open = sheetShown(useRoute())
  // A second goBack before the first lands (a double tap) would also leave the room.
  const closing = useRef(false)
  useEffect(() => { closing.current = false }, [open])
  const close = useCallback(() => {
    const r = getRoute()
    if (closing.current || !r.search.has(ROOM_SHEET)) return
    closing.current = true
    goBack(withRoute(r, { params: { [ROOM_SHEET]: null } }))
  }, [])
  return (
    <Dialog open={open} onClose={close} title={t('chat.details')} full>
      <PanelContent c={c} phone />
    </Dialog>
  )
}
