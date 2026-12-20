import { useEffect, useLayoutEffect } from 'react'
import { useResizableWidth } from '@/lib/useResizableWidth'
import { useConversations } from '@/stores/conversations'
import { useRoute } from '../router'
import { useMedia } from '../ui/primitives'
import { dockRoomPopup, panelWidthKey, setRoomPopup, usePanelDocked } from '../panel/layout'
import { PanelStack } from '../panel/PanelStack'
import { RightPanel, RoomPopup, useRoomPanelShown } from '../panel/RightPanel'
import { ChatEmpty, ChatView } from './ChatView'
import { Sidebar } from './Sidebar'

function ChatColumn() {
  const id = useRoute().id
  const listed = useConversations((s) => id !== null && s.list.some((c) => c.id === id))
  return id && listed ? <ChatView convoId={id} /> : <ChatEmpty />
}

export function ChatsLayout() {
  const route = useRoute()
  const listed = useConversations((s) => route.id !== null && s.list.some((c) => c.id === route.id))
  const roomOpen = useRoomPanelShown() && listed
  const top = route.stack[route.stack.length - 1]
  const stackOpen = route.section === 'chats' && top !== undefined && (listed || top.kind !== 'thread')
  const wide = top?.kind === 'doc' || top?.kind === 'board'
  const docked = usePanelDocked()
  const roomy = useMedia('(min-width: 1440px)')
  useLayoutEffect(() => {
    if (docked) dockRoomPopup()
  }, [docked])
  useEffect(() => {
    if (!listed) setRoomPopup(false)
  }, [listed])
  useEffect(() => () => setRoomPopup(false), [])
  const listFolded = stackOpen && (!docked || (wide && !roomy))
  const rightOpen = stackOpen || (roomOpen && docked)
  const panel = useResizableWidth(panelWidthKey(), 360, { min: 320, max: Math.max(320, Math.round(window.innerWidth * 0.35)), dir: -1 })
  const panelWidth = `max(320px, min(${panel.width}px, 35vw))`
  const rightColumn = stackOpen && wide ? 'clamp(420px, 42vw, 640px)' : panelWidth
  const { width, onResizeStart } = useResizableWidth('sidebar:conversations', 320, { min: 240, max: 520 })
  const columns = [listFolded ? null : `${width}px`, 'minmax(0, 1fr)', rightOpen ? rightColumn : null].filter(Boolean).join(' ')
  return (
    <div className="nx-chats" style={{ gridTemplateColumns: columns }}>
      <div style={{ display: listFolded ? 'none' : 'contents' }}><Sidebar onResizeStart={onResizeStart} /></div>
      <ChatColumn />
      {stackOpen
        ? <PanelStack onResizeStart={wide ? undefined : panel.onResizeStart} />
        : roomOpen && docked
          ? <RightPanel convoId={route.id!} onResizeStart={panel.onResizeStart} />
          : null}
      {roomOpen && !docked && <RoomPopup convoId={route.id!} left={width} width={panelWidth} onResizeStart={panel.onResizeStart} />}
    </div>
  )
}
