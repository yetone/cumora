import { useApp } from '@/stores/app'
import { CalendarEventPeekContent } from '@/components/ArtifactPeekContent'
import { href, navigate } from '@/next/router'

export function CalendarPeekPane() {
  const eventId = useApp((s) => s.openCalendarEventId)
  const closeCalendarEventPeek = useApp((s) => s.closeCalendarEventPeek)

  if (!eventId) return null

  const openFullWorkspace = () => navigate(href({ section: 'calendar', params: { event: eventId } }))

  return (
    <aside className="min-w-0 h-full border-l border-ink-100 bg-cloud overflow-hidden">
      <CalendarEventPeekContent
        eventId={eventId}
        onClose={closeCalendarEventPeek}
        onOpenFull={openFullWorkspace}
      />
    </aside>
  )
}
