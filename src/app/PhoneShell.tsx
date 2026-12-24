import { lazy, Suspense, useRef } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useT, type MessageKey } from '@/lib/i18n'
import { PushStack } from '@/mobile/PushStack'
import { ViewBoundary } from '@/mobile/ViewBoundary'
import { goBack, href, SHIP_NEW, useRoute, type Route, type Section } from './router'
import { Spinner } from './ui/primitives'
import { TabBar } from './TabBar'
import { PanelSheet } from './panel/PanelSheet'
import { ChatEmpty, ChatView } from './chat/ChatView'
import { RecentRooms } from './chat/RecentRooms'
import { Sidebar } from './chat/Sidebar'
import { useSplitScreen } from './splitScreen'
import { BoardsSection } from './sections/boards'
import { CalendarSection } from './sections/calendar'
import { ConveneSection } from './sections/convene'
import { LibrarySection } from './sections/library'
import { MailSection } from './sections/mail'
import { MeSection } from './sections/me'
import { observabilityPushed } from './sections/observability/params'
import { WhispersSection } from './sections/whispers'

const ShippingSection = lazy(() => import('./sections/shipping').then((m) => ({ default: m.ShippingSection })))
const ObservabilitySection = lazy(() => import('./sections/observability').then((m) => ({ default: m.ObservabilitySection })))
const LAZY_FALLBACK = <div className="nx-center" aria-busy="true"><Spinner large /></div>

const FADE = { duration: 0.14, ease: [0.4, 0, 0.2, 1] } as const

const SCREEN_NAME: Partial<Record<Section, MessageKey>> = {
  chats: 'nav.chats',
  mail: 'nav.mail',
  whispers: 'nav.whispers',
  convene: 'nav.convene',
  calendar: 'nav.calendar',
  library: 'library.label',
  boards: 'nav.boards',
  shipping: 'nav.ship',
  observability: 'nav.observe',
  me: 'nav.me',
}

function tabBarShown(route: Route): boolean {
  switch (route.section) {
    case 'chats':
    case 'mail':
    case 'whispers':
      return route.id === null
    case 'shipping':
      return route.id === null && !route.search.has(SHIP_NEW)
    case 'observability':
      return !observabilityPushed(route.search)
    case 'calendar':
      return !route.search.has('event') && !route.search.has('job')
    case 'boards':
    case 'convene':
    case 'me':
      return false
    default:
      return true
  }
}

/** The chat list with the room pushed over it, or beside it on a split screen. */
function PhoneChats() {
  const route = useRoute()
  const split = useSplitScreen()
  const roomId = route.section === 'chats' ? route.id : null
  const list = <RecentRooms activeId={roomId}><Sidebar phone /></RecentRooms>
  // A room that was beside the list is simply there once the screen folds: it does not slide in.
  const wasSplit = useRef(false)
  if (split) {
    wasSplit.current = true
    return (
      <div className="nx-phone__split">
        {list}
        {roomId ? <ChatView convoId={roomId} phone /> : <ChatEmpty />}
      </div>
    )
  }
  return (
    <PushStack
      base={list}
      top={roomId && <ChatView convoId={roomId} phone />}
      onBack={() => goBack(href({ section: 'chats' }))}
      initial={!wasSplit.current}
    />
  )
}

function Screen({ section }: { section: Section }) {
  switch (section) {
    case 'chats': return <PhoneChats />
    case 'mail': return <MailSection stack />
    case 'calendar': return <CalendarSection stack />
    case 'library': return <LibrarySection />
    case 'boards': return <BoardsSection stack />
    case 'me': return <MeSection />
    case 'whispers': return <WhispersSection stack />
    case 'convene': return <ConveneSection stack />
    case 'shipping': return <Suspense fallback={LAZY_FALLBACK}><ShippingSection stack /></Suspense>
    case 'observability': return <Suspense fallback={LAZY_FALLBACK}><ObservabilitySection stack /></Suspense>
    default: return null
  }
}

export function PhoneShell() {
  const t = useT()
  const route = useRoute()
  const name = SCREEN_NAME[route.section]
  // A split screen keeps the chat list beside an open room, and the bar under
  // the list. The bar lies there on every screen, so it does not jump between sections.
  const split = useSplitScreen()
  const tabs = (split && route.section === 'chats') || tabBarShown(route)
  const overTabs = route.section === 'chats'
  return (
    <div className="nx-phone" data-split={split || undefined}>
      <main className="nx-phone__main" style={tabs && !overTabs ? { marginBottom: 'var(--nx-dock)' } : undefined}>
        <AnimatePresence>
          {name && (
            <motion.div
              key={route.section}
              className="nx-phone__screen"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={FADE}
            >
              <ViewBoundary name={t(name)}><Screen section={route.section} /></ViewBoundary>
            </motion.div>
          )}
        </AnimatePresence>
      </main>
      {tabs && <TabBar column={split} />}
      <PanelSheet />
    </div>
  )
}
