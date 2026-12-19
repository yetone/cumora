/**
 * A room's panel, opened from the header pill and button: the room's glyph,
 * or a DM peer's avatar that opens their profile, its name, a channel's
 * member count and a group's topic, a gear for its settings (EditDialog.tsx),
 * and the tabs its kind gets (tabs.ts). A desktop shows it in the right
 * column beside the chat, or floating over the chat below 1280px, and keeps
 * it open across rooms (layout.ts); a thread or peek takes its place while it
 * is open. A phone shows it as a full-height sheet over one room (`?room`),
 * which Back closes.
 */
import { useCallback, useEffect, useRef } from 'react'
import { useT } from '@/lib/i18n'
import { useMe } from '@/stores/auth'
import { useConversations } from '@/stores/conversations'
import { useParticipants } from '@/stores/participants'
import type { Conversation } from '@/types'
import { ROOM_SHEET, closePanel, getRoute, goBack, navigate, openPeek, useRoute, withRoute, type Route } from '../router'
import { Avatar } from '../ui/Avatar'
import { Dialog, IconButton, Segmented, dialogOpen } from '../ui/primitives'
import { IHash, IMail, ISettings, IX } from '../ui/icons'
import { openEdit } from './EditDialog'
import { setRoomPanel, useRoomPanel } from './layout'
import { MembersTab } from './MembersTab'
import { ComingSoon } from './parts'
import { RoutinesTab } from './RoutinesTab'
import { InPanel } from './state'
import { shownTab, tabsOf, type Tab } from './tabs'

function panelShown(r: Route, open: boolean): boolean {
  return open && r.section === 'chats' && r.id !== null && r.stack.length === 0
}

/** Whether a desktop shows the panel in its right column now. */
export function useRoomPanelShown(): boolean {
  return panelShown(useRoute(), useRoomPanel((s) => s.open))
}

/** The desktop's pill, header button and close button. The room panel is the
 *  floor of the panel's stack, so opening it closes the stack. */
export function toggleRoomPanel(): void {
  const r = getRoute()
  if (panelShown(r, useRoomPanel.getState().open)) {
    setRoomPanel({ open: false })
    return
  }
  setRoomPanel({ open: true })
  if (r.stack.length > 0) closePanel()
}

function sheetShown(r: Route): boolean {
  return r.search.has(ROOM_SHEET) && r.stack.length === 0
}

/** The phone's pill. A push, so Back closes the sheet. */
export function openRoomSheet(): void {
  navigate(withRoute(getRoute(), { params: { [ROOM_SHEET]: '1' }, stack: [] }))
}

function Identity({ c }: { c: Conversation }) {
  const t = useT()
  const me = useMe()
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
      <div className="nx-panel__name">
        <b>{c.title}</b>
        <IconButton small label={t('room.title', { room: c.title })} onClick={openEdit}><ISettings /></IconButton>
      </div>
      {c.kind !== 'direct' && (
        <span className="nx-panel__count">{t('panel.memberKinds', { n: c.members.length, agents, people })}</span>
      )}
      {c.kind === 'group' && (
        <button type="button" className="nx-panel__topic" data-empty={c.topic ? undefined : ''} onClick={openEdit}>
          {c.topic || t('panel.addTopic')}
        </button>
      )}
    </div>
  )
}

function TabBody({ tab, c, phone }: { tab: Tab; c: Conversation; phone: boolean }) {
  switch (tab) {
    case 'routines': return <RoutinesTab c={c} phone={phone} />
    case 'members': return <MembersTab c={c} />
    case 'coding':
    case 'computer':
    case 'files': return <ComingSoon />
    default: {
      const _exhaustive: never = tab
      return _exhaustive
    }
  }
}

function PanelContent({ c, phone }: { c: Conversation; phone: boolean }) {
  const t = useT()
  const tab = shownTab(c.kind, useRoomPanel((s) => s.tab))
  return (
    <InPanel.Provider value>
    <div className="nx-room-panel">
      <Identity c={c} />
      <Segmented
        label={t('chat.details')}
        value={tab}
        onChange={(k) => setRoomPanel({ tab: k })}
        items={tabsOf(c.kind).map((k) => ({ key: k, label: t(`panel.${k}`) }))}
      />
      <TabBody tab={tab} c={c} phone={phone} />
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

/** Below 1280px a desktop's panel floats over the chat instead of taking a
 *  column (chat/ChatsLayout.tsx); a click beside it or Esc closes it. */
export function RoomPopup({ convoId, left, width, onResizeStart }: {
  convoId: string
  left: number
  width: string
  onResizeStart: (e: React.MouseEvent) => void
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !dialogOpen()) setRoomPanel({ open: false })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  return (
    <>
      <div className="nx-panel-scrim" style={{ left }} onPointerDown={() => setRoomPanel({ open: false })} aria-hidden />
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
