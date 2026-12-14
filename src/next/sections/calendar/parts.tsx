/**
 * Pieces every Schedule view shares: links into the URL state, the mark that
 * tells agent tasks from personal events (the assignee's face vs. a calendar
 * glyph, never a colored edge), and the link from a day to its agent runs.
 */
import { memo, type AnchorHTMLAttributes, type CSSProperties } from 'react'
import { useLocale, useT } from '@/lib/i18n'
import { useParticipants } from '@/stores/participants'
import type { CalendarEvent } from '@/types'
import { getRoute, linkClick, useRoute, withRoute } from '../../router'
import { Avatar } from '../../ui/Avatar'
import { IAgents, ICalendar } from '../../ui/icons'
import { wallTime, ymd } from './model'

type Params = Record<string, string | null>

/** The editor's query params, cleared together when it closes. */
export const EDITOR_PARAMS = { new: null, edit: null, from: null, to: null, allday: null } satisfies Params

/** Editor for a new event; `from`/`to` prefill it in local wall time. */
export function newEventHref(from?: Date, to?: Date, allDay = false): string {
  return withRoute(getRoute(), {
    params: { ...EDITOR_PARAMS, new: '1', from: from ? wallTime(from) : null, to: to ? wallTime(to) : null, allday: allDay ? '1' : null },
  })
}

interface LinkProps extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> {
  params: Params
  replace?: boolean
}

/** `<a>` to the current route with some params changed. It reads the route
 *  itself so a link inside a memoized grid never carries stale params. */
export function CalLink({ params, replace, onClick, ...rest }: LinkProps) {
  const route = useRoute()
  return <a {...rest} href={withRoute(route, { params })} onClick={(e) => { onClick?.(e); linkClick(e, { replace }) }} />
}

/** Opens an event's detail. Switching from one open event to another
 *  replaces the entry, so Back closes the detail instead of stepping
 *  through every event looked at. */
export function EventLink({ id, ...rest }: Omit<LinkProps, 'params' | 'replace'> & { id: string }) {
  const open = useRoute().search.get('event')
  return (
    <CalLink
      {...rest}
      params={{ ...EDITOR_PARAMS, event: id }}
      replace={open !== null}
      aria-current={open === id || undefined}
    />
  )
}

export const KindMark = memo(function KindMark({ ev, size }: { ev: CalendarEvent; size: number }) {
  const p = useParticipants((s) => (ev.kind === 'agent_task' && ev.assigneeId ? s.byId[ev.assigneeId] : undefined))
  if (p) return <Avatar p={p} size={size} />
  return (
    <span className="nx-calendar-mark" data-kind={ev.kind} style={{ width: size, height: size }} aria-hidden>
      {ev.kind === 'agent_task' ? <IAgents /> : <ICalendar />}
    </span>
  )
})

/** "Agents · 773 runs" with the number set in mono: the catalogue's text is
 *  split where the number goes, so every language keeps its own order. A
 *  narrow week column shows the number alone (calendar.css). */
function RunsLabel({ n }: { n: number }) {
  const t = useT()
  const locale = useLocale()
  const [before, after = ''] = t(n === 1 ? 'calendar.agentRunsOne' : 'calendar.agentRunsOther', { n: '{n}' }).split('{n}')
  return (
    <span className="nx-calendar-runs__label">
      <span className="nx-calendar-runs__word">{before}</span>
      <span className="nx-mono">{n.toLocaleString(locale)}</span>
      <span className="nx-calendar-runs__word">{after}</span>
    </span>
  )
}

/** A day's agent runs, opening that day on the Agent jobs tab. Paging the
 *  calendar replaces history; switching to the jobs does too. */
export function RunsLink({ day, n, className, style, compact = false }: {
  day: Date
  n: number
  className: string
  style?: CSSProperties
  /** Only the number, for a month cell. */
  compact?: boolean
}) {
  const t = useT()
  const locale = useLocale()
  return (
    <CalLink
      className={className}
      style={style}
      params={{ ...EDITOR_PARAMS, tab: 'jobs', date: ymd(day), event: null, job: null, hour: null }}
      replace
      aria-label={t(n === 1 ? 'calendar.agentRunsOne' : 'calendar.agentRunsOther', { n: n.toLocaleString(locale) })}
    >
      {compact ? <span className="nx-mono">{n.toLocaleString(locale)}</span> : <RunsLabel n={n} />}
    </CalLink>
  )
}
