import { lazy, Suspense, useEffect } from 'react'
import { useApp } from '@/stores/app'
import { useDevtools } from '@/stores/devtools'
import { useResizableWidth } from '@/lib/useResizableWidth'
import { WhispersView } from './WhispersView'
import { ConveneView } from './ConveneView'
import { ObservabilityView } from './ObservabilityView'
import { EmailComposer } from '@/components/EmailComposer'
import { Sidebar } from '@/next/chat/Sidebar'
import { ChatEmpty, ChatView } from '@/next/chat/ChatView'
import { panelWidthKey } from '@/next/panel/layout'
import { PanelStack } from '@/next/panel/PanelStack'
import { RightPanel, RoomPopup, useRoomPanelShown } from '@/next/panel/RightPanel'
import { AgentsSection } from '@/next/sections/agents'
import { BoardsSection } from '@/next/sections/boards'
import { CalendarSection } from '@/next/sections/calendar'
import { DocsSection } from '@/next/sections/docs'
import { SettingsDialog } from '@/next/sections/me'
import { useMedia } from '@/next/ui/primitives'
import { useRoute } from '@/next/router'
import { useConversations } from '@/stores/conversations'
import { useT } from '@/lib/i18n'

const ShippingView = lazy(() => import('./ShippingView').then((module) => ({ default: module.ShippingView })))

/** The open room, or the cloud while none is open. A room the list does not
 *  hold (yet, or any more after a workspace switch) shows the cloud too. */
function ChatColumn() {
  const id = useRoute().id
  const listed = useConversations((s) => id !== null && s.list.some((c) => c.id === id))
  return id && listed ? <ChatView convoId={id} /> : <ChatEmpty />
}

function ConversationsLayout() {
  const route = useRoute()
  // Not for a room the list does not hold, or a column would open beside the cloud.
  const listed = useConversations((s) => route.id !== null && s.list.some((c) => c.id === route.id))
  const roomOpen = useRoomPanelShown() && listed
  const top = route.stack[route.stack.length - 1]
  const stackOpen = route.section === 'chats' && listed && top !== undefined
  const wide = top?.kind === 'doc' || top?.kind === 'board'
  // The room panel takes a column from 1280px; below that it floats over the
  // chat. The panel stack always takes one and folds the chat list instead,
  // and a document or board, which opens wider, keeps the list from 1440px.
  const docked = useMedia('(min-width: 1280px)')
  const roomy = useMedia('(min-width: 1440px)')
  const listFolded = stackOpen && (!docked || (wide && !roomy))
  const rightOpen = stackOpen || (roomOpen && docked)
  const panel = useResizableWidth(panelWidthKey(), 360, { min: 320, max: Math.max(320, Math.round(window.innerWidth * 0.35)), dir: -1 })
  const panelWidth = `max(320px, min(${panel.width}px, 35vw))`
  const rightColumn = stackOpen && wide ? 'clamp(420px, 42vw, 640px)' : panelWidth
  const { width, onResizeStart } = useResizableWidth('sidebar:conversations', 320, { min: 240, max: 520 })
  const columns = [listFolded ? null : `${width}px`, 'minmax(0, 1fr)', rightOpen ? rightColumn : null].filter(Boolean).join(' ')
  return (
    <div className="relative grid h-full overflow-hidden" style={{ gridTemplateColumns: columns }}>
      {/* Folded, the list stays mounted, keeping its scroll and filter. */}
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

export function DesktopApp() {
  const t = useT()
  const view = useApp((s) => s.view)
  const setView = useApp((s) => s.setView)
  const devtoolsEnabled = useDevtools((s) => s.enabled)
  const devtoolsLoaded = useDevtools((s) => s.loaded)
  const loadDevtools = useDevtools((s) => s.load)

  useEffect(() => {
    void loadDevtools()
  }, [loadDevtools])

  useEffect(() => {
    if (view === 'observability' && devtoolsLoaded && !devtoolsEnabled) setView('conversations')
  }, [devtoolsEnabled, devtoolsLoaded, setView, view])

  return (
    <>
      <div className="grid h-full min-h-0 overflow-hidden bg-cloud">
        {view === 'conversations' && <ConversationsLayout />}
        {view === 'whispers' && <WhispersView />}
        {view === 'convene' && <ConveneView />}
        {view === 'agents' && <AgentsSection stack={false} />}
        {view === 'boards' && <BoardsSection stack={false} />}
        {view === 'calendar' && <CalendarSection stack={false} />}
        {view === 'documents' && <DocsSection />}
        {view === 'shipping' && <Suspense fallback={<div className="h-full grid place-items-center text-sm text-ink-400">{t('desktop.openingShip')}</div>}><ShippingView /></Suspense>}
        {view === 'observability' && devtoolsEnabled && <ObservabilityView />}
      </div>
      {/* Email composer drawer — globally rendered so opening it works
          from any view (sidebar Compose CTA, EmailCard reply button). */}
      <EmailComposer />
      <SettingsDialog />
    </>
  )
}
