import { create } from 'zustand'
import { api, ws, type CalendarEventInput } from '@/api/client'
import type { CalendarEvent, CalendarEventStatus } from '@/types'
import { pendingCreateRequestId } from '@/lib/create-idempotency'
import { commitIfContextCurrent, useAuth } from '@/stores/auth'

interface CalendarState {
  events: CalendarEvent[]
  loaded: boolean
  loading: boolean
  loadingEventId: string | null
  error: string | null
  load: () => Promise<void>
  loadEvent: (id: string) => Promise<CalendarEvent>
  reload: () => Promise<void>
  /** Wipe everything — used when switching company/workspace so the
   *  next view doesn't briefly render the previous tenant's events. */
  reset: () => void
  create: (input: CalendarEventInput) => Promise<CalendarEvent>
  update: (id: string, patch: Partial<CalendarEventInput> & { status?: CalendarEventStatus }) => Promise<CalendarEvent>
  remove: (id: string) => Promise<void>
  runNow: (id: string) => Promise<{ status: string; messageId?: string; conversationId?: string; error?: string }>
}

function replaceOrInsert(list: CalendarEvent[], next: CalendarEvent): CalendarEvent[] {
  const idx = list.findIndex((e) => e.id === next.id)
  if (idx < 0) return [...list, next].sort(byStart)
  const out = list.slice()
  out[idx] = next
  return out.sort(byStart)
}

function byStart(a: CalendarEvent, b: CalendarEvent): number {
  return a.startAt < b.startAt ? -1 : a.startAt > b.startAt ? 1 : 0
}

/** Puts the event a request answers with into the list, unless the viewer has
 *  switched workspace since: the list is the other workspace's by then. */
async function commitEvent(request: Promise<{ event: CalendarEvent }>): Promise<CalendarEvent> {
  await commitIfContextCurrent(
    () => request,
    ({ event }) => useCalendar.setState((s) => ({ events: replaceOrInsert(s.events, event) })),
  )
  return (await request).event
}

export const useCalendar = create<CalendarState>((set, get) => ({
  events: [],
  loaded: false,
  loading: false,
  loadingEventId: null,
  error: null,

  async load() {
    if (get().loaded || get().loading) return
    await get().reload()
  },

  async loadEvent(id) {
    const existing = get().events.find((e) => e.id === id)
    if (existing) return existing
    set({ loadingEventId: id, error: null })
    try {
      try {
        return await commitEvent(api.getCalendarEvent(id))
      } catch (directErr) {
        let event: CalendarEvent | undefined
        await commitIfContextCurrent(() => api.listCalendarEvents(), ({ events }) => {
          event = events.find((e) => e.id === id)
          set({ events: events.sort(byStart), loaded: true })
        })
        if (event) return event
        throw directErr
      }
    } catch (err) {
      set({ error: err instanceof Error ? err.message : String(err) })
      throw err
    } finally {
      set((s) => ({ loadingEventId: s.loadingEventId === id ? null : s.loadingEventId }))
    }
  },

  async reload() {
    const epoch = useAuth.getState().contextEpoch
    set({ loading: true, error: null })
    try {
      await commitIfContextCurrent(
        () => api.listCalendarEvents(),
        ({ events }) => set({ events: events.sort(byStart), loaded: true, loading: false }),
      )
    } catch (err) {
      if (useAuth.getState().contextEpoch === epoch) {
        set({ loading: false, error: err instanceof Error ? err.message : String(err) })
      }
    }
  },

  reset() {
    set({ events: [], loaded: false, loading: false, loadingEventId: null, error: null })
  },

  async create(input) {
    const retry = pendingCreateRequestId('calendar-event', input)
    try {
      const event = await commitEvent(api.createCalendarEvent({ ...input, requestId: retry.requestId }))
      retry.complete()
      return event
    } catch (err) {
      retry.fail(err)
      throw err
    }
  },

  async update(id, patch) {
    return commitEvent(api.updateCalendarEvent(id, patch))
  },

  async remove(id) {
    await api.deleteCalendarEvent(id)
    set((s) => ({ events: s.events.filter((e) => e.id !== id) }))
  },

  async runNow(id) {
    const r = await api.runCalendarEventNow(id)
    // The dispatch updates last_fired_at server-side; refresh that one row.
    try {
      await commitIfContextCurrent(() => api.listCalendarEvents(), ({ events }) => set({ events: events.sort(byStart) }))
    } catch { /* keep current list */ }
    return r
  },
}))

/** WS → store wiring. Mirrors how `documents.ts` reacts to `doc.changed`:
 *  a thin event arrives from the server, the store refetches the row (or
 *  drops it from local state on delete) so the Calendar view updates
 *  without a full page reload. Only refetches when the store has already
 *  been hydrated — agents creating events while the user has never opened
 *  the calendar will be picked up by the normal load() on first view. */
ws.on((ev) => {
  if (ev.type !== 'calendar.changed' && ev.type !== 'hello') return
  const state = useCalendar.getState()
  if (!state.loaded) return
  if (ev.type === 'hello') {
    // Reconnect: Redis pubsub does not replay the changes missed meanwhile.
    void state.reload()
    return
  }
  if (ev.kind === 'event.deleted') {
    useCalendar.setState((s) => ({ events: s.events.filter((e) => e.id !== ev.eventId) }))
    return
  }
  // created / updated / dispatched → fetch the single row and merge.
  // We swallow any error: a 404 (e.g. raced against an immediate delete)
  // just means we drop the local copy on the next list reload.
  void commitEvent(api.getCalendarEvent(ev.eventId)).catch(() => { /* swallow — next load() reconciles */ })
})
