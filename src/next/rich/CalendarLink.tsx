import { useT } from '@/lib/i18n'
import { useEffect, useRef } from 'react'
import { useApp } from '@/stores/app'
import { useCalendar } from '@/stores/calendar'
import { useResolvedCalendarId } from '@/lib/useArtifactId'
import { href, navigate } from '../router'
import { ICalendar } from '../ui/icons'

export function CalendarLink({ id: rawId }: { id: string }) {
  const t = useT()
  // Resolve a git-style short id (e.g. `ce-d53fa1f5`) to the full event id.
  const id = useResolvedCalendarId(rawId)
  const view = useApp((s) => s.view)
  const openCalendarEventPeek = useApp((s) => s.openCalendarEventPeek)
  const loadingEventId = useCalendar((s) => s.loadingEventId)
  const loadEvent = useCalendar((s) => s.loadEvent)
  const event = useCalendar((s) => s.events.find((e) => e.id === id) ?? null)
  const label = event?.title?.trim() || id
  const didRequestCalendar = useRef(false)

  useEffect(() => {
    if (!event && loadingEventId !== id && !didRequestCalendar.current) {
      didRequestCalendar.current = true
      void loadEvent(id).catch(() => { /* stale or missing event reference */ })
    }
  }, [event, id, loadEvent, loadingEventId])

  return (
    <a
      href={`#calendar/${id}`}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        if (view === 'conversations') openCalendarEventPeek(id)
        else navigate(href({ section: 'calendar', params: { event: id } }))
      }}
      className="nx-artlink"
      title={t('msgview.openEvent', { title: id })}
      aria-label={t('msgview.openEvent', { title: label })}
    >
      <ICalendar aria-hidden />
      <span>{label}</span>
    </a>
  )
}
