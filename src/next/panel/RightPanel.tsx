/**
 * A room's panel (`?room=<tab>`), opened from the header pill: the room's
 * glyph, name and member count, a gear for its settings (EditDialog.tsx), and
 * two tabs, Routines and Members. A desktop shows it in the right column
 * beside the chat, a phone as a full-height sheet. A thread or peek opened
 * later takes the desktop's column, and the panel comes back when it closes.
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
import { MembersTab } from './MembersTab'
import { RoutinesTab } from './RoutinesTab'

const ROOM_PARAM = 'room'
const TABS = ['routines', 'members'] as const
type Tab = (typeof TABS)[number]

function tabOf(r: Route): Tab {
  return TABS.find((x) => x === r.search.get(ROOM_PARAM)) ?? TABS[0]
}

export function roomPanelShown(r: Route): boolean {
  return r.search.has(ROOM_PARAM) && !r.threadId && !r.peek
}

/** Opens the panel, in place of a thread or peek on a desktop. A push, so Back closes it. */
export function openRoomPanel(): void {
  const r = getRoute()
  navigate(withRoute(r, { params: { [ROOM_PARAM]: tabOf(r) }, threadId: null, peek: null }))
}

/** The desktop's pill and close button. Closing replaces the entry: Back could
 *  land on a thread or peek that was opened over the panel. */
export function toggleRoomPanel(): void {
  const r = getRoute()
  if (roomPanelShown(r)) navigate(withRoute(r, { params: { [ROOM_PARAM]: null } }), { replace: true })
  else openRoomPanel()
}

/** What a row opens. On a desktop it covers the panel, which comes back when
 *  it closes. A phone's peek is a screen under the sheet's layer, so it takes
 *  the sheet's place. */
export function openFromPanel(peek: Peek, phone: boolean): void {
  const r = getRoute()
  if (phone) navigate(withRoute(r, { peek, threadId: null, params: { [ROOM_PARAM]: null } }), { replace: true })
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
  const tab = tabOf(useRoute())
  return (
    <div className="nx-room-panel">
      <Identity c={c} />
      <Segmented
        label={t('chat.details')}
        value={tab}
        onChange={(k) => navigate(withRoute(getRoute(), { params: { [ROOM_PARAM]: k } }), { replace: true })}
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
  const open = roomPanelShown(useRoute())
  // A second goBack before the first lands (a double tap) would also leave the room.
  const closing = useRef(false)
  useEffect(() => { closing.current = false }, [open])
  const close = useCallback(() => {
    const r = getRoute()
    if (closing.current || !r.search.has(ROOM_PARAM)) return
    closing.current = true
    goBack(withRoute(r, { params: { [ROOM_PARAM]: null } }))
  }, [])
  return (
    <Dialog open={open} onClose={close} title={t('chat.details')} full>
      <PanelContent c={c} phone />
    </Dialog>
  )
}
