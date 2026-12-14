/**
 * Schedule: the workspace's agent jobs and the people's calendar, as two
 * tabs. Agents book a job several times a day as one event per time, so a
 * busy workspace can fire hundreds of runs a day; drawn as calendar blocks
 * they would bury the people's events. Agent work therefore lives in the
 * jobs tab, and the calendar holds personal events with one count of agent
 * runs per day. An event's detail is docked beside the tab on a desktop and
 * pushed over it on a phone; the editor is a dialog. The URL holds all of it:
 *   ?tab=jobs|people
 *   &view=day|week|month|agenda &date=YYYY-MM-DD   the calendar
 *   &date= &hour=H &job=<id>   the jobs tab's day, hour and open job (Jobs.tsx)
 *   &event=<id> [&edit=1]   detail, then its editor; over an open job, one of its times
 *   &new=1 [&from=&to=YYYY-MM-DDTHH:mm &allday=1]   editor for a new event
 * `calendar.changed` WebSocket events keep the store (stores/calendar.ts)
 * current, so every view updates in place.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion, useTransform } from 'framer-motion'
import { useLocale, useT } from '@/lib/i18n'
import { resolveIdPrefix } from '@/lib/useArtifactId'
import { useSwipeBackProps } from '@/mobile/useSwipeBack'
import { useCalendar } from '@/stores/calendar'
import type { CalendarEvent, CalendarEventKind } from '@/types'
import { claimHardwareBack } from '../../hardwareBack'
import { getRoute, goBack, navigate, useRoute, withRoute, type Route } from '../../router'
import { dialogOpen, IconButton, INERT, menuOpen, Segmented, SPRING_SHEET, Spinner, T_FAST, useCoarse } from '../../ui/primitives'
import { IChevronLeft, IChevronRight, IPlus } from '../../ui/icons'
import { Agenda } from './Agenda'
import { nextQuarter, type Prefill } from './draft'
import { EventDetail } from './EventDetail'
import { EventDialog } from './EventDialog'
import { JobDetail } from './JobDetail'
import { Jobs } from './Jobs'
import { MonthCompact, MonthGrid } from './MonthView'
import {
  expand, parseLocal, parseView, rangeLabel, rangeOf, runsByDay, shift, startOfDay, VIEWS, ymd,
  type Occ, type Range, type View,
} from './model'
import { CalLink, EDITOR_PARAMS } from './parts'
import { TimeGrid } from './TimeGrid'
import './calendar.css'

type Tab = 'jobs' | 'people'

const parseTab = (raw: string | null): Tab | null => (raw === 'jobs' || raw === 'people' ? raw : null)

/** Tabs, paging and views change what is on screen, not what is open, so
 *  they replace the entry: Back still leaves the section. */
const go = (params: Record<string, string | null>) => navigate(withRoute(getRoute(), { params }), { replace: true })

/** Closes what is on top: an event (one of a job's times opens over the
 *  job), else the job. */
function closeDetail(): void {
  const r = getRoute()
  if (r.search.has('event')) goBack(withRoute(r, { params: { ...EDITOR_PARAMS, event: null } }))
  else if (r.search.has('job')) goBack(withRoute(r, { params: { job: null } }))
}

function findEvent(events: CalendarEvent[], raw: string): CalendarEvent | undefined {
  const id = resolveIdPrefix(raw, events, (e) => e.id)
  return events.find((e) => e.id === id)
}

function Head({ tab, stack }: { tab: Tab | null; stack: boolean }) {
  const t = useT()
  const create = { ...EDITOR_PARAMS, new: '1' }
  const tabs = tab && (
    <Segmented
      label={t('calendar.title')}
      value={tab}
      onChange={(k) => go({ tab: k })}
      items={[{ key: 'jobs', label: t('calendar.tab.jobs') }, { key: 'people', label: t('calendar.tab.people') }]}
    />
  )
  return (
    <header className="nx-calendar__top" data-stack={stack || undefined}>
      <h1>{t('calendar.title')}</h1>
      {!stack && tabs}
      <span className="nx-calendar__grow" />
      {stack
        ? <CalLink className="nx-icon-btn nx-icon-btn--ring" params={create} aria-label={t('calendar.new')}><IPlus /></CalLink>
        : <CalLink className="nx-btn nx-btn--primary" params={create}><IPlus />{t('calendar.new')}</CalLink>}
      {stack && tabs && <div className="nx-calendar__tabs">{tabs}</div>}
    </header>
  )
}

function Toolbar({ view, cursor, range, stack }: { view: View; cursor: Date; range: Range; stack: boolean }) {
  const t = useT()
  const locale = useLocale()
  const label = <h2 aria-live="polite">{rangeLabel(view, cursor, range, locale)}</h2>
  const prev = <IconButton label={t('calendar.prev')} onClick={() => go({ date: ymd(shift(view, cursor, -1)) })}><IChevronLeft /></IconButton>
  const next = <IconButton label={t('calendar.next')} onClick={() => go({ date: ymd(shift(view, cursor, 1)) })}><IChevronRight /></IconButton>
  const today = <button type="button" className="nx-btn nx-btn--sm nx-btn--outline" onClick={() => go({ date: null })}>{t('calendar.today')}</button>
  const views = (
    <Segmented
      label={t('calendar.views')}
      value={view}
      onChange={(v) => go({ view: v })}
      items={VIEWS.map((k) => ({ key: k, label: t(`calendar.view.${k}`) }))}
    />
  )
  return (
    <div className="nx-calendar__head" data-stack={stack || undefined}>
      <div className="nx-calendar__nav">{stack ? <>{prev}{label}{next}</> : <>{prev}{next}{label}</>}</div>
      {today}
      {views}
    </div>
  )
}

function ViewBody({ view, stack, cursor, range, occs, runs, loading }: {
  view: View; stack: boolean; cursor: Date; range: Range; occs: Occ[]; runs: number[]; loading: boolean
}) {
  if (view === 'agenda') return <Agenda range={range} occs={occs} loading={loading} />
  if (view === 'month') {
    return stack
      ? <MonthCompact cursor={cursor} range={range} occs={occs} runs={runs} loading={loading} />
      : <MonthGrid cursor={cursor} range={range} occs={occs} runs={runs} loading={loading} />
  }
  return <TimeGrid range={range} occs={occs} runs={runs} loading={loading} />
}

/** The people's calendar: personal events, and each day's count of agent runs. */
function People({ route, stack, loaded }: { route: Route; stack: boolean; loaded: boolean }) {
  const t = useT()
  const q = route.search
  const view = parseView(q.get('view')) ?? (stack ? 'agenda' : 'week')
  const dateParam = q.get('date')
  const cursor = useMemo(() => parseLocal(dateParam) ?? startOfDay(new Date()), [dateParam])
  const range = useMemo(() => rangeOf(view, cursor), [view, cursor])
  const events = useCalendar((s) => s.events)
  const personal = useMemo(() => events.filter((e) => e.kind === 'personal'), [events])
  const occs = useMemo(() => expand(personal, range.start, range.end), [personal, range])
  const runs = useMemo(() => (view === 'agenda' ? [] : runsByDay(events, range)), [events, range, view])
  return (
    <>
      <Toolbar view={view} cursor={cursor} range={range} stack={stack} />
      <div className="nx-calendar__view" key={view}>
        <ViewBody view={view} stack={stack} cursor={cursor} range={range} occs={occs} runs={runs} loading={!loaded} />
        {/* Grids draw their frame at once; the agenda has its own skeleton. */}
        {!loaded && view !== 'agenda' && <div className="nx-calendar__busy"><Spinner large label={t('calendar.loading')} /></div>}
      </div>
    </>
  )
}

/** The event form for `?new=1` or `?edit=1`. A new event on the people's
 *  calendar is a personal one; anywhere else it starts as an agent task. */
function EditorDialog({ route, kind }: { route: Route; kind: CalendarEventKind | undefined }) {
  const q = route.search
  const creating = q.get('new') === '1'
  const editRaw = !creating && q.get('edit') === '1' ? q.get('event') : null
  const event = useCalendar((s) => (editRaw ? findEvent(s.events, editRaw) : undefined))
  const from = q.get('from')
  const to = q.get('to')
  const allDay = q.get('allday') === '1'
  const prefill = useMemo((): Prefill | undefined => {
    const start = parseLocal(from)
    if (start) return { startAt: start, endAt: parseLocal(to), allDay, kind }
    return kind ? { startAt: nextQuarter(new Date()), kind } : undefined
  }, [from, to, allDay, kind])

  // Escape and a save can both ask to close; only the first may step back,
  // or the second would also close the detail underneath.
  const closing = useRef(false)
  const close = useCallback(() => {
    const r = getRoute()
    if (closing.current || (r.search.get('new') !== '1' && r.search.get('edit') !== '1')) return
    closing.current = true
    const id = r.search.get('event')
    // Deleted from inside the editor: the detail it opened from is gone
    // too, so leave both in place rather than stepping back onto it.
    if (r.search.get('edit') === '1' && id && !findEvent(useCalendar.getState().events, id)) {
      navigate(withRoute(r, { params: { ...EDITOR_PARAMS, event: null } }), { replace: true })
    } else {
      goBack(withRoute(r, { params: EDITOR_PARAMS }))
    }
  }, [])
  const open = creating || event !== undefined
  useEffect(() => { if (open) closing.current = false }, [open])
  return <EventDialog open={open} event={creating ? null : event ?? null} prefill={creating ? prefill : undefined} onClose={close} />
}

/** Escape (unless a menu or dialog is on top) and Android's Back close the
 *  detail. Back would otherwise leave the section for Chats. */
function useDetailCloses(open: boolean): void {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !dialogOpen() && !menuOpen()) closeDetail()
    }
    window.addEventListener('keydown', onKey)
    const release = claimHardwareBack(() => { closeDetail(); return true })
    return () => {
      window.removeEventListener('keydown', onKey)
      release()
    }
  }, [open])
}

/** Phone: the detail slides over the tab and follows a swipe back, like an
 *  agent's profile over the roster. */
function Stack({ open, base, detail }: { open: boolean; base: ReactNode; detail: ReactNode }) {
  const w = window.innerWidth
  const swipe = useSwipeBackProps(closeDetail)
  const baseX = useTransform(swipe.x, (v) => -w * 0.3 + (Math.min(v, w) / w) * w * 0.3)
  return (
    <div className="nx-calendar-stack">
      <motion.div className="nx-calendar-stack__base" style={{ x: open ? baseX : 0 }} {...(open ? INERT : {})}>{base}</motion.div>
      <AnimatePresence initial={false}>
        {open && (
          <motion.div
            key="event"
            className="nx-calendar-stack__pushed"
            initial={{ x: w }}
            animate={{ x: 0 }}
            exit={{ x: w }}
            transition={SPRING_SHEET}
            {...swipe.props}
            style={{ ...swipe.props.style, zIndex: 1 }}
          >{detail}</motion.div>
        )}
      </AnimatePresence>
    </div>
  )
}

/** The section stays on screen while it fades out after a navigation away;
 *  meanwhile it keeps reading its own last route (`?event=` also names a
 *  room's routine on /c/…). */
function useLastCalendarRoute(): Route {
  const live = useRoute()
  const last = useRef(live)
  if (live.section === 'calendar') last.current = live
  return last.current
}

export function CalendarSection({ stack }: { stack: boolean }) {
  const t = useT()
  const route = useLastCalendarRoute()
  const q = route.search
  const loaded = useCalendar((s) => s.loaded)
  const failed = useCalendar((s) => (!s.loaded && !s.loading ? s.error : null))
  const hasJobs = useCalendar((s) => s.events.some((e) => e.kind === 'agent_task' && (e.status === 'active' || e.status === 'paused')))
  const eventId = q.get('event')
  const jobId = q.get('job')
  // The `?event=` the detail could not load, which opens on the default tab.
  const [missing, setMissing] = useState<string | null>(null)
  // The tab that holds `?event=`: undefined without one, null while the list
  // lacks it and the detail loads it on its own.
  const eventTab = useCalendar((s): Tab | null | undefined => {
    if (!eventId || !s.loaded) return undefined
    const e = findEvent(s.events, eventId)
    return e ? (e.kind === 'personal' ? 'people' : 'jobs') : null
  })
  const waiting = eventTab === null && missing !== eventId
  // Without `?tab=`, an event opens on the tab of its kind (reminder toasts and
  // links land here) and a workspace with agent work opens on its jobs. Both
  // need the list, so the tab waits for it instead of showing one and switching.
  const tab = parseTab(q.get('tab')) ?? (!loaded || waiting ? null : eventTab ?? (hasJobs ? 'jobs' : 'people'))
  // Closing the event must not switch tabs under the viewer.
  useEffect(() => {
    const r = getRoute()
    if (eventTab && r.section === 'calendar' && !r.search.has('tab') && r.search.get('event') === eventId) {
      navigate(withRoute(r, { params: { tab: eventTab } }), { replace: true })
    }
  }, [eventTab, eventId])
  const open = eventId !== null || jobId !== null
  const coarse = useCoarse()

  useEffect(() => { void useCalendar.getState().load() }, [])
  useDetailCloses(open)

  const main = (
    <section className="nx-calendar__main" aria-label={t('calendar.title')}>
      <Head tab={tab} stack={stack} />
      {failed ? (
        <div className="nx-calendar__view">
          <div className="nx-empty" role="alert">
            <b>{t('calendar.loadFailed')}</b>
            <span className="nx-mono">{failed}</span>
            <button type="button" className="nx-btn nx-btn--outline" onClick={() => void useCalendar.getState().reload()}>{t('routines.retry')}</button>
          </div>
        </div>
      ) : tab === 'people' ? (
        <People route={route} stack={stack} loaded={loaded} />
      ) : (
        <div className="nx-calendar__view" key="jobs">
          {tab ? <Jobs route={route} stack={stack} loaded={loaded} coarse={coarse} /> : <div className="nx-center"><Spinner large label={t('calendar.loading')} /></div>}
        </div>
      )}
    </section>
  )
  const detail = eventId
    ? <EventDetail key={eventId} rawId={eventId} stack={stack} onClose={closeDetail} onMissing={() => setMissing(eventId)} />
    : jobId && <JobDetail rawId={jobId} stack={stack} onClose={closeDetail} />

  return (
    <>
      {stack ? <Stack open={open} base={main} detail={detail} /> : (
        <div className="nx-calendar" data-dock={open ? '' : undefined}>
          {main}
          {open && (
            <motion.div className="nx-calendar__dock" initial={{ opacity: 0, x: 12 }} animate={{ opacity: 1, x: 0 }} transition={T_FAST}>
              {detail}
            </motion.div>
          )}
        </div>
      )}
      <EditorDialog route={route} kind={tab === 'people' ? 'personal' : undefined} />
    </>
  )
}
