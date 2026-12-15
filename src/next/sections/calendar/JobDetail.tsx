/**
 * One job (`?job=<any member's id>`): who runs it and where, its switch, its
 * days and repeat presets, "Starts at", its times (each opens that event's
 * detail), its prompt, Run now, Delete job and the run history of the time
 * that runs next. "Starts at" moves every time by the same offset so the job
 * keeps its rhythm, with the load bar outlining where its runs would land;
 * Apply changes each member in place (routines.ts `shiftPlan`), so each keeps
 * its run history. An id that names no weekly job opens as its event.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocale, useT, type Locale } from '@/lib/i18n'
import { useCalendar } from '@/stores/calendar'
import { useConversations } from '@/stores/conversations'
import { useParticipants } from '@/stores/participants'
import { clock } from '../../format'
import { haptic } from '../../haptics'
import { caption, nextRun, Presets, RowEnd, TimeRow } from '../../panel/RoutinesTab'
import { errText, RunNow, Runs } from '../../panel/RoutineEvent'
import { answered, hhmm, scheduleOf, shiftPlan, type Schedule } from '../../panel/routines'
import { TimeField } from '../../ui/DateTime'
import { Spinner } from '../../ui/primitives'
import { DetailBar, EventDetail, TextBlock } from './EventDetail'
import { dayOf, LoadBar, removeAll, useMove } from './Jobs'
import { dayRuns, jobOf, liveRows, shiftedHours, type JobRow } from './jobRows'
import { KindMark } from './parts'
import { getRoute, navigate, useRoute, withRoute } from '../../router'

const mod1440 = (m: number): number => ((m % 1440) + 1440) % 1440

/** "1 hr, 50 min" with the units Intl names in the viewer's language. */
function duration(minutes: number, locale: Locale): string {
  const unit = (n: number, u: 'hour' | 'minute') => new Intl.NumberFormat(locale, { style: 'unit', unit: u, unitDisplay: 'short' }).format(n)
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return [h ? unit(h, 'hour') : '', m ? unit(m, 'minute') : ''].filter(Boolean).join(' ')
}

/** A new time for the job's first run; every other time moves by as much. */
function StartsAt({ r, week, stack }: { r: JobRow; week: Schedule; stack: boolean }) {
  const t = useT()
  const locale = useLocale()
  const route = useRoute()
  const first = week.times[0]
  const [value, setValue] = useState(hhmm(first))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // The field follows the job's first time once a move has landed. While members change one by one it
  // waits, and a move that failed keeps the time picked, so Apply can be tried again.
  const [shown, setShown] = useState(first)
  if (!busy && shown !== first) {
    setShown(first)
    setValue(hhmm(first))
  }
  const m = value.match(/^(\d{2}):(\d{2})$/)
  const offset = m && !busy ? Number(m[1]) * 60 + Number(m[2]) - first : 0
  useEffect(() => {
    useMove.setState({ move: offset ? { id: r.key, offset } : null })
  }, [r.key, offset])
  useEffect(() => () => useMove.setState({ move: null }), [])
  const events = useCalendar((s) => s.events)
  const day = dayOf(route, Date.now())
  const runs = stack && offset ? dayRuns(liveRows(events), day) : null

  const apply = async () => {
    const plan = shiftPlan(r.f, offset, new Date())
    setBusy(true)
    setError(null)
    try {
      await answered(plan.map((s) => useCalendar.getState().update(s.e.id, s.patch)))
      haptic('success')
    } catch (e) {
      haptic('error')
      setError(errText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="nx-rows">
      <label className="nx-row nx-job__pick">
        <span className="nx-row__text">{t('calendar.job.startsAt')}</span>
        <TimeField
          className="nx-job__select"
          label={t('calendar.job.startsAt')}
          value={value}
          disabled={busy}
          onChange={(next) => { setValue(next); setError(null) }}
        />
      </label>
      {(offset !== 0 || busy || error) && (
        <div className="nx-job__plan">
          {offset !== 0 && (
            <>
              <p>{t(offset > 0 ? 'calendar.job.later' : 'calendar.job.earlier', { dur: duration(Math.abs(offset), locale) })}</p>
              <p className="nx-mono nx-job__times">{week.times.map((x) => mod1440(x + offset)).sort((a, b) => a - b).map((x) => <span key={x}>{clock(new Date(2000, 0, 1, 0, x), locale)}</span>)}</p>
              <p className="nx-row__hint">{t('calendar.job.startsAtHint')}</p>
            </>
          )}
          {runs && <LoadBar hours={runs.hours} after={shiftedHours(runs, r.f, day, offset)} hour={null} nowHour={null} />}
          {error && <p className="nx-field__error" role="alert">{error}</p>}
          <div className="nx-job__actions">
            <button type="button" className="nx-btn nx-btn--sm" disabled={busy} onClick={() => { setValue(hhmm(first)); setError(null) }}>{t('common.cancel')}</button>
            <button type="button" className="nx-btn nx-btn--sm nx-btn--primary" disabled={busy || offset === 0} aria-busy={busy || undefined} onClick={() => void apply()}>
              {busy && <Spinner />}{t('routines.apply')}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}

function DeleteJob({ r, onDeleted }: { r: JobRow; onDeleted: () => void }) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const title = r.f.title || t('routines.untitled')
  const n = r.f.events.length
  return (
    <>
      <button
        type="button"
        className="nx-btn nx-btn--danger"
        disabled={busy}
        onClick={async () => {
          if (!window.confirm(n === 1 ? t('routines.deleteConfirm', { title }) : t('calendar.job.deleteOther', { title, n }))) return
          setBusy(true)
          setError(null)
          const failure = await removeAll(r.f.events.map((e) => e.id), t)
          haptic(failure ? 'error' : 'success')
          setBusy(false)
          if (failure) setError(failure)
          else onDeleted()
        }}
      >
        {busy && <Spinner />}
        {t('calendar.job.delete')}
      </button>
      {error && <p className="nx-field__error" role="alert">{error}</p>}
    </>
  )
}

function JobBody({ r, stack, onClose }: { r: JobRow; stack: boolean; onClose: () => void }) {
  const t = useT()
  const locale = useLocale()
  const f = r.f
  const first = f.events[0]
  const week = scheduleOf(f)
  const assignee = useParticipants((s) => (first.assigneeId ? s.byId[first.assigneeId] : undefined))
  const room = useConversations((s) => (first.targetConversationId ? s.list.find((c) => c.id === first.targetConversationId)?.title : undefined))
  const next = useMemo(() => nextRun(f.events), [f.events])
  // Run now and the history follow the time that runs next, or the first when all are paused.
  const runner = f.events.find((e) => e.id === next?.id) ?? first
  const [nonce, setNonce] = useState(0)
  const title = f.title || t('routines.untitled')
  if (!week) return null
  return (
    <aside className="nx-calendar-detail" aria-label={t('calendar.job.detail')}>
      <DetailBar stack={stack} onClose={onClose} />
      <div className="nx-calendar-detail__body nx-scroll">
        <div className="nx-calendar-detail__title">
          <KindMark ev={first} size={36} />
          <div>
            <h2>{title}</h2>
            <p>{[assignee?.name ?? first.assigneeId, room ?? t(first.targetConversationId ? 'routines.postsInHidden' : 'calendar.jobs.direct')].filter(Boolean).join(' · ')}</p>
          </div>
        </div>
        <div className="nx-rows">
          <div className="nx-row nx-routine nx-routine-status">
            <span className="nx-row__text">
              <span>{t('routines.enabled')}</span>
              <span className="nx-row__hint">{caption(f, next?.at ?? null, t, locale)}</span>
            </span>
            <RowEnd events={f.events} label={t('routines.active', { title })} chevron={false} />
          </div>
        </div>
        <Presets f={f} week={week} param="job" />
        <StartsAt r={r} week={week} stack={stack} />
        <section>
          <h3 className="nx-group-label nx-calendar-detail__label">{t('routines.times')}</h3>
          <div className="nx-rows nx-routine-list">
            {f.events.map((e) => <TimeRow key={e.id} e={e} next={e.id === next?.id} phone={false} />)}
          </div>
        </section>
        {first.agentPrompt && <TextBlock label={t('routines.prompt')} text={first.agentPrompt} />}
        <div className="nx-routine-event__actions">
          <RunNow ev={runner} onRan={() => setNonce((n) => n + 1)} />
          <DeleteJob r={r} onDeleted={onClose} />
        </div>
        <Runs ev={runner} nonce={nonce} />
      </div>
    </aside>
  )
}

export function JobDetail({ rawId, stack, onClose }: { rawId: string; stack: boolean; onClose: () => void }) {
  const events = useCalendar((s) => s.events)
  const r = useMemo(() => jobOf(liveRows(events), rawId), [events, rawId])
  // One opening lasts while the URL names members of the same job: a preset that drops the member
  // the URL names points it at one that stays (Presets), and the view must not start over mid-apply.
  const opened = useRef<{ id: string; members: string[]; wasJob: boolean } | null>(null)
  if (!opened.current?.members.includes(rawId)) opened.current = { id: rawId, members: [rawId], wasJob: false }
  if (r?.kind === 'job') opened.current = { ...opened.current, members: r.f.events.map((e) => e.id), wasJob: true }
  // A job deleted while open (here, in bulk, or by someone else) closes, rather than opening as an event that is gone.
  const gone = opened.current.wasJob && r?.kind !== 'job'
  useEffect(() => {
    const route = getRoute()
    if (gone && route.search.get('job') === rawId) navigate(withRoute(route, { params: { job: null } }), { replace: true })
  }, [gone, rawId])
  if (r?.kind === 'job') return <JobBody key={opened.current.id} r={r} stack={stack} onClose={onClose} />
  if (gone) return null
  return <EventDetail rawId={rawId} stack={stack} onClose={onClose} />
}
