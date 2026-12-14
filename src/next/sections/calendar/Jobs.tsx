/**
 * Agent jobs: every agent task in the workspace as one list. A repeating job
 * is one row, however many events its agent booked for it
 * (panel/routines.ts); one-time tasks still to run follow, then the ones
 * that finished lately. A row opens its first event's detail, and its
 * switch pauses or resumes all of the job.
 */
import { memo, useMemo } from 'react'
import { GroupedVirtuoso } from 'react-virtuoso'
import { useLocale, useT, type MessageKey } from '@/lib/i18n'
import { useCalendar } from '@/stores/calendar'
import { useParticipants } from '@/stores/participants'
import { dateTime } from '../../format'
import { caption, nextRun, RowEnd } from '../../panel/RoutinesTab'
import { familiesOf, RECENT_MS, recentOf, type Family, type Ran } from '../../panel/routines'
import { IChevronRight } from '../../ui/icons'
import { EventLink, KindMark } from './parts'

interface Row { f: Family; done?: Ran }

const JobRow = memo(function JobRow({ f, done }: Row) {
  const t = useT()
  const locale = useLocale()
  const first = f.events[0]
  const who = useParticipants((s) => (first.assigneeId ? s.byId[first.assigneeId]?.name : undefined))
  const next = useMemo(() => (done ? null : nextRun(f.events)), [done, f.events])
  const when = done ? dateTime(done.lastFiredAt, locale) : caption(f, next?.at ?? null, t, locale)
  const title = f.title || t('routines.untitled')
  return (
    <div className="nx-row nx-routine nx-calendar-job" data-paused={(done || !next) || undefined}>
      <EventLink id={first.id} className="nx-routine__open">
        <KindMark ev={first} size={28} />
        <span className="nx-row__text">
          <span className="nx-routine__title">{title}</span>
          <span className="nx-row__hint">{[who, when].filter(Boolean).join(' · ')}</span>
        </span>
      </EventLink>
      {done ? <IChevronRight aria-hidden /> : <RowEnd events={f.events} label={t('routines.active', { title })} />}
    </div>
  )
})

export function Jobs() {
  const t = useT()
  const events = useCalendar((s) => s.events)
  const groups = useMemo(() => {
    const tasks = events.filter((e) => e.kind === 'agent_task')
    const live = tasks.filter((e) => e.status === 'active' || e.status === 'paused')
    // The store keeps events by start time, so one-time tasks come soonest first.
    const once = live.filter((e) => !e.recurrence).map((e): Row => ({ f: { id: e.id, title: e.title, events: [e] } }))
    const done = recentOf(tasks, Date.now()).map((e): Row => ({ f: { id: e.id, title: e.title, events: [e] }, done: e }))
    const all: Array<{ label: MessageKey; rows: Row[] }> = [
      { label: 'routines.repeating', rows: familiesOf(live.filter((e) => e.recurrence)).map((f) => ({ f })) },
      { label: 'routines.oneTime', rows: once },
      { label: 'routines.finished', rows: done },
    ]
    return all.filter((g) => g.rows.length > 0)
  }, [events])
  const rows = useMemo(() => groups.flatMap((g) => g.rows), [groups])

  if (rows.length === 0) return <div className="nx-empty">{t('calendar.jobsNone')}</div>
  return (
    <GroupedVirtuoso
      className="nx-calendar-jobs nx-scroll"
      style={{ height: '100%' }}
      groupCounts={groups.map((g) => g.rows.length)}
      groupContent={(i) => <h2 className="nx-group-label nx-calendar-jobs__group">{t(groups[i].label, { n: RECENT_MS / 3_600_000 })}</h2>}
      itemContent={(i) => <JobRow {...rows[i]} />}
    />
  )
}
