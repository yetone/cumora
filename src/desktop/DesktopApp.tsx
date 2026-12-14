import { lazy, Suspense, useEffect } from 'react'
import { useApp } from '@/stores/app'
import { useDevtools } from '@/stores/devtools'
import { useResizableWidth } from '@/lib/useResizableWidth'
import { InfoPane } from './InfoPane'
import { ThreadDrawer } from './ThreadDrawer'
import { DocumentPeekPane } from './DocumentPeekPane'
import { BoardPeekPane } from './BoardPeekPane'
import { CalendarPeekPane } from './CalendarPeekPane'
import { WhispersView } from './WhispersView'
import { ConveneView } from './ConveneView'
import { BoardsView } from './BoardsView'
import { DocumentsView } from './DocumentsView'
import { ObservabilityView } from './ObservabilityView'
import { EmailComposer } from '@/components/EmailComposer'
import { Sidebar } from '@/next/chat/Sidebar'
import { ChatEmpty, ChatView } from '@/next/chat/ChatView'
import { panelWidthKey } from '@/next/panel/layout'
import { RightPanel, RoomPopup, useRoomPanelShown } from '@/next/panel/RightPanel'
import { AgentsSection } from '@/next/sections/agents'
import { CalendarSection } from '@/next/sections/calendar'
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
  const infoOpen = useApp((s) => s.infoAgentId !== null)
  const threadOpen = useApp((s) => s.openThread !== null)
  const documentOpen = useApp((s) => s.openDocumentId !== null)
  const boardOpen = useApp((s) => s.openBoardId !== null)
  const calendarOpen = useApp((s) => s.openCalendarEventId !== null)
  const route = useRoute()
  // Not for a room the list does not hold, or the column would open beside the cloud.
  const panelShown = useRoomPanelShown()
  const roomOpen = useConversations((s) => panelShown && s.list.some((c) => c.id === route.id))
  // Thread + info + artifact peeks compete for the same right slot. Opening one closes the
  // other implicitly via the store action (see openThreadView /
  // openAgentInfo / artifact peek actions). Render thread if both somehow
  // ended up set, since the thread is the more action-oriented pane.
  const artifactOpen = documentOpen || boardOpen || calendarOpen
  // The room panel takes a column from 1280px; below that it floats over the chat.
  const docked = useMedia('(min-width: 1280px)')
  const rightOpen = threadOpen || infoOpen || artifactOpen || (roomOpen && docked)
  const panel = useResizableWidth(panelWidthKey(), 360, { min: 320, max: Math.max(320, Math.round(window.innerWidth * 0.35)), dir: -1 })
  const panelWidth = `max(320px, min(${panel.width}px, 35vw))`
  const rightColumn = roomOpen ? panelWidth : documentOpen || boardOpen ? 'clamp(420px, 42vw, 640px)' : '420px'
  const { width, onResizeStart } = useResizableWidth('sidebar:conversations', 320, { min: 240, max: 520 })
  return (
    <div
      className="relative grid h-full overflow-hidden"
      style={{ gridTemplateColumns: rightOpen ? `${width}px minmax(0, 1fr) ${rightColumn}` : `${width}px minmax(0, 1fr)` }}
    >
      <Sidebar onResizeStart={onResizeStart} />
      <ChatColumn />
      {threadOpen
        ? <ThreadDrawer />
        : documentOpen
          ? <DocumentPeekPane />
          : boardOpen
            ? <BoardPeekPane />
            : calendarOpen
              ? <CalendarPeekPane />
              : infoOpen
                ? <InfoPane />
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
        {view === 'boards' && <BoardsView />}
        {view === 'calendar' && <CalendarSection stack={false} />}
        {view === 'documents' && <DocumentsView />}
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
