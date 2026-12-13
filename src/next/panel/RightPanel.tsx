/**
 * A room's panel, opened from the header pill and button: the room's glyph,
 * name and member count, a gear for its settings (EditDialog.tsx), and two
 * tabs, Routines and Members. A desktop shows it in the right column beside
 * the chat and keeps it open across rooms (layout.ts); a thread or peek takes
 * the column while it is open. A phone shows it as a full-height sheet over
 * one room (`?room`), which Back closes.
 */
import { useCallback, useEffect, useRef } from 'react'
import { useT } from '@/lib/i18n'
import { useMe } from '@/stores/auth'
import { useConversations } from '@/stores/conversations'
import { useParticipants } from '@/stores/participants'
import type { Conversation } from '@/types'
import { getRoute, goBack, navigate, useRoute, withRoute, type Peek, type Route } from '../router'
import { Avatar } from '../ui/Avatar'
import { Dialog, IconButton, Segmented } from '../ui/primitives'
import { IHash, IMail, ISettings, IX } from '../ui/icons'
import { openEdit } from './EditDialog'
import { TABS, setRoomPanel, useRoomPanel } from './layout'
import { MembersTab } from './MembersTab'
import { RoutinesTab } from './RoutinesTab'

const SHEET_PARAM = 'room'

function panelShown(r: Route, open: boolean): boolean {
  return open && r.section === 'chats' && r.id !== null && !r.threadId && !r.peek
}

/** Whether a desktop shows the panel in its right column now. */
export function useRoomPanelShown(): boolean {
  return panelShown(useRoute(), useRoomPanel((s) => s.open))
}

/** The desktop's pill, header button and close button. Opening takes the
 *  column from a thread or peek, which Back brings back. */
export function toggleRoomPanel(): void {
  const r = getRoute()
  if (panelShown(r, useRoomPanel.getState().open)) {
    setRoomPanel({ open: false })
    return
  }
  setRoomPanel({ open: true })
  if (r.threadId || r.peek) navigate(withRoute(r, { threadId: null, peek: null }))
}

function sheetShown(r: Route): boolean {
  return r.search.has(SHEET_PARAM) && !r.threadId && !r.peek
}

/** The phone's pill. A push, so Back closes the sheet. */
export function openRoomSheet(): void {
  navigate(withRoute(getRoute(), { params: { [SHEET_PARAM]: '1' }, threadId: null, peek: null }))
}

/** What a row opens. On a desktop it covers the panel, which comes back when
 *  it closes. A phone's peek is a screen under the sheet's layer, so it takes
 *  the sheet's place. */
export function openFromPanel(peek: Peek, phone: boolean): void {
  const r = getRoute()
  if (phone) navigate(withRoute(r, { peek, threadId: null, params: { [SHEET_PARAM]: null } }), { replace: true })
  else navigate(withRoute(r, { peek, threadId: null }))
}

function Identity({ c }: { c: Conversation }) {
  const t = useT()
  const me = useMe()
  const peer = useParticipants((s) => (c.kind === 'direct' ? s.byId[c.members.find((m) => m !== me) ?? ''] : undefined))
  return (
    <div className="nx-panel__who">
      {peer
        ? <Avatar p={peer} size={48} presence />
        : <span className="nx-panel__room">{c.kind === 'email' ? <IMail /> : <IHash />}</span>}
      <div className="nx-panel__name">
        <b>{c.title}</b>
        <IconButton small label={t('room.title', { room: c.title })} onClick={openEdit}><ISettings /></IconButton>
      </div>
      <span className="nx-panel__count">{t('panel.memberCount', { n: c.members.length })}</span>
    </div>
  )
}

function PanelContent({ c, phone }: { c: Conversation; phone: boolean }) {
  const t = useT()
  const tab = useRoomPanel((s) => s.tab)
  return (
    <div className="nx-room-panel">
      <Identity c={c} />
      <Segmented
        label={t('chat.details')}
        value={tab}
        onChange={(k) => setRoomPanel({ tab: k })}
        items={TABS.map((k) => ({ key: k, label: t(`panel.${k}`) }))}
      />
      {tab === 'routines' ? <RoutinesTab c={c} phone={phone} /> : <MembersTab c={c} phone={phone} />}
    </div>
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

/** The phone's sheet. */
export function RoomSheet({ c }: { c: Conversation }) {
  const t = useT()
  const open = sheetShown(useRoute())
  // A second goBack before the first lands (a double tap) would also leave the room.
  const closing = useRef(false)
  useEffect(() => { closing.current = false }, [open])
  const close = useCallback(() => {
    const r = getRoute()
    if (closing.current || !r.search.has(SHEET_PARAM)) return
    closing.current = true
    goBack(withRoute(r, { params: { [SHEET_PARAM]: null } }))
  }, [])
  return (
    <Dialog open={open} onClose={close} title={t('chat.details')} full>
      <PanelContent c={c} phone />
    </Dialog>
  )
}
