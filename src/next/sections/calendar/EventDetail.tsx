/**
 * One event: what it is, when it fires (in the viewer's timezone), who it
 * wakes and where, and its controls: pause/resume, run now, edit, delete,
 * and the dispatch history. The id comes from `?event=`; a short id (the
 * `ce-d53fa1f5` form agents paste) resolves like a git short SHA, and an
 * event the list does not hold yet is fetched on its own. The controls are
 * the ones a room's Routines tab shows for an event (panel/RoutineEvent.tsx).
 */
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ApiError } from '@/api/client'
import { useAuth } from '@/stores/auth'
import { useCalendar } from '@/stores/calendar'
import { useConversations } from '@/stores/conversations'
import { useParticipants } from '@/stores/participants'
import { useLocale, useT } from '@/lib/i18n'
import { nextOccurrenceOnOrAfter } from '@/lib/recurrence'
import { useResolvedCalendarId } from '@/lib/useArtifactId'
import type { CalendarEvent } from '@/types'
import {
  DeleteButton, describeReminder, errText, Kv, RunNow, Runs, StatusRow, whenLabel,
} from '../../panel/RoutineEvent'
import { zoneName } from '../../format'
import { describeRepeat } from '../../panel/routines'
import { getRoute, href, linkClick, navigate, useRoute, withRoute } from '../../router'
import { Avatar } from '../../ui/Avatar'
import { IconButton, Spinner } from '../../ui/primitives'
import { IChat, IChevronLeft, IHash, IMail, IPencil, IX } from '../../ui/icons'
import { dateLabel, stampLabel } from './model'
import { EDITOR_PARAMS, KindMark } from './parts'

/** The server's answer for an event the viewer may no longer open. */
const gone = (e: unknown): boolean => e instanceof ApiError && (e.status === 401 || e.status === 403 || e.status === 404)

export function DetailBar({ stack, onClose, children }: { stack: boolean; onClose: () => void; children?: ReactNode }) {
  const t = useT()
  return (
    <header className="nx-calendar-detail__bar">
      <IconButton label={stack ? t('calendar.back') : t('common.close')} onClick={onClose}>
        {stack ? <IChevronLeft /> : <IX />}
      </IconButton>
      <span className="nx-calendar-detail__grow" />
      {children}
    </header>
  )
}

export function TextBlock({ label, text }: { label: string; text: string }) {
  return (
    <section className="nx-calendar-detail__text">
      <h3 className="nx-group-label">{label}</h3>
      <p>{text}</p>
    </section>
  )
}

function EventBody({ ev, stack, onClose }: { ev: CalendarEvent; stack: boolean; onClose: () => void }) {
  const t = useT()
  const route = useRoute()
  const locale = useLocale()
  const assignee = useParticipants((s) => (ev.assigneeId ? s.byId[ev.assigneeId] : undefined))
  const room = useConversations((s) => (ev.targetConversationId ? s.list.find((c) => c.id === ev.targetConversationId) : undefined))
  const [nonce, setNonce] = useState(0)
  const start = new Date(ev.startAt)
  const agent = ev.kind === 'agent_task'
  // A one-shot's next time is its own start, already under "When".
  const next = ev.recurrence && ev.status === 'active' ? nextOccurrenceOnOrAfter(start, ev.recurrence, new Date()) : null
  return (
    <aside className="nx-calendar-detail" aria-label={t('calendar.detail')}>
      <DetailBar stack={stack} onClose={onClose}>
        <a className="nx-btn nx-btn--sm nx-btn--outline" href={withRoute(route, { params: { ...EDITOR_PARAMS, edit: '1' } })} onClick={linkClick}>
          <IPencil />{t('routines.edit')}
        </a>
      </DetailBar>
      <div className="nx-calendar-detail__body nx-scroll">
        <div className="nx-calendar-detail__title">
          <KindMark ev={ev} size={36} />
          <div>
            <h2>{ev.title || t('calendar.untitled')}</h2>
            <p>
              {[
                t(agent ? 'calendar.agentTask' : 'calendar.personal'),
                t(`routines.state.${ev.status}`),
                ev.isPrivate ? t('routines.private') : null,
              ].filter(Boolean).join(' · ')}
            </p>
          </div>
        </div>
        {(ev.status === 'active' || ev.status === 'paused') && <StatusRow ev={ev} />}
        <div className="nx-rows">
          <Kv label={t('routines.when')}>
            {whenLabel(ev, locale)} <span className="nx-routine-kv__zone nx-mono">{zoneName(start, locale)}</span>
          </Kv>
          <Kv label={t('routines.repeats')}>{describeRepeat(ev.recurrence, start, t, locale)}</Kv>
          {next && <Kv label={t('routines.nextUp')}>{stampLabel(next, locale)}</Kv>}
          <Kv label={t('routines.reminder')}>{describeReminder(ev, t, locale)}</Kv>
          <Kv label={t('routines.visibility')}>{t(ev.isPrivate ? 'routines.visPrivate' : 'routines.visShared')}</Kv>
        </div>
        {agent && (
          <div className="nx-rows">
            <Kv label={t('calendar.assignee')}>
              {!assignee ? t('calendar.nobody') : assignee.kind === 'agent' ? (
                <a className="nx-routine-kv__link" href={href({ section: 'agents', id: assignee.id })} onClick={linkClick}>
                  <Avatar p={assignee} size={20} presence />{assignee.name}
                </a>
              ) : (
                <span className="nx-routine-kv__link"><Avatar p={assignee} size={20} />{assignee.name}</span>
              )}
            </Kv>
            <Kv label={t('routines.postsIn')}>
              {room ? (
                <a className="nx-routine-kv__link" href={href({ section: 'chats', id: room.id })} onClick={linkClick}>
                  {room.kind === 'direct' ? <IChat /> : room.kind === 'email' ? <IMail /> : <IHash />}{room.title}
                </a>
              ) : t(ev.targetConversationId ? 'routines.postsInHidden' : 'routines.postsInDirect')}
            </Kv>
          </div>
        )}
        {ev.agentPrompt && <TextBlock label={t('routines.prompt')} text={ev.agentPrompt} />}
        {ev.description && <TextBlock label={t('routines.notes')} text={ev.description} />}
        <div className="nx-routine-event__actions">
          {agent && <RunNow ev={ev} onRan={() => setNonce((n) => n + 1)} />}
          <DeleteButton ev={ev} onDeleted={onClose} />
        </div>
        {agent && <Runs ev={ev} nonce={nonce} />}
        <p className="nx-calendar-detail__meta">
          {t('routines.stamps', { created: dateLabel(new Date(ev.createdAt), locale), updated: dateLabel(new Date(ev.updatedAt), locale) })}
        </p>
      </div>
    </aside>
  )
}

/** `onMissing` runs when the event cannot be loaded and shows as not available. */
export function EventDetail({ rawId, stack, onClose, onMissing }: { rawId: string; stack: boolean; onClose: () => void; onMissing?: () => void }) {
  const t = useT()
  const resolvedId = useResolvedCalendarId(rawId)
  const epoch = useAuth((s) => s.contextEpoch)
  // A short link loses its prefix match while its event is being rechecked.
  // Keep the opened identity for this route and session, never its title.
  const opened = useRef<{ rawId: string; epoch: number; id: string } | null>(null)
  if (opened.current?.rawId !== rawId || opened.current.epoch !== epoch) opened.current = null
  const id = opened.current?.id ?? resolvedId
  const event = useCalendar((s) => s.events.find((e) => e.id === id))
  const loaded = useCalendar((s) => s.loaded)
  const listError = useCalendar((s) => (!s.loaded && !s.loading ? s.error : null))
  const [missing, setMissing] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  if (event && !opened.current) opened.current = { rawId, epoch, id: event.id }
  const wasOpen = opened.current !== null

  useEffect(() => {
    if (event || !loaded) return
    let live = true
    setMissing(null)
    useCalendar.getState().loadEvent(id).catch((e) => {
      if (!live) return
      // An open task can disappear from the capped list while still visible
      // by id. Close only after the server confirms it is gone or forbidden.
      if (wasOpen && gone(e)) {
        const r = getRoute()
        if (r.search.get('event') === rawId) {
          navigate(withRoute(r, { params: { ...EDITOR_PARAMS, event: null } }), { replace: true })
          return
        }
      }
      setMissing(errText(e))
      onMissing?.()
    })
    return () => { live = false }
  }, [event, loaded, wasOpen, id, rawId, attempt])

  if (event) return <EventBody ev={event} stack={stack} onClose={onClose} />
  return (
    <aside className="nx-calendar-detail" aria-label={t('calendar.detail')}>
      <DetailBar stack={stack} onClose={onClose} />
      {listError || missing ? (
        <div className="nx-empty nx-calendar-detail__gone" role="alert">
          <b>{t('calendar.unavailable')}</b>
          <span>{t('calendar.unavailableBody')}</span>
          <span className="nx-mono">{listError ?? missing}</span>
          <button type="button" className="nx-btn nx-btn--outline" onClick={() => { if (listError) void useCalendar.getState().reload(); else setAttempt((n) => n + 1) }}>{t('routines.retry')}</button>
        </div>
      ) : (
        <div className="nx-center" aria-busy="true"><Spinner large label={t('calendar.opening')} /></div>
      )}
    </aside>
  )
}
