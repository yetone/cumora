/**
 * The event form's controls, one group per part of an event, each reading
 * and writing a Draft (draft.ts). The form for a new event (EventForm) shows
 * every group; an event's detail opens one group in place of the row it
 * edits (`EventRows` in panel/RoutineEvent.tsx). Dates, times and weekdays
 * show on the viewer's clock.
 */
import { useMemo, useState, type ReactNode } from 'react'
import { useLocale, useT, type Locale } from '@/lib/i18n'
import { useConversations } from '@/stores/conversations'
import { useParticipants } from '@/stores/participants'
import type { CalendarEvent, CalendarReminderChannel, RecurrenceRule } from '@/types'
import { dateFormatter } from '../../format'
import { describeRepeat, utcWeekdays, weekdayName } from '../../panel/routines'
import { Avatar } from '../../ui/Avatar'
import { Combobox } from '../../ui/Combobox'
import { DateField, TimeField } from '../../ui/DateTime'
import { ICheck, IX } from '../../ui/icons'
import { IconButton, Segmented, Switch } from '../../ui/primitives'
import { boundsOf, endsAfter, endsOn, MAX_REMINDER_MINUTES, nextRuns, ruleOf, type Draft, type RepeatEnd } from './draft'
import './eventForm.css'

/** The server's limits (server/src/api/router.ts). */
export const TITLE_MAX = 200
export const PROMPT_MAX = 8000
export const NOTES_MAX = 4000

const UNITS = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' } as const
const LEADS = [5, 10, 15, 30, 60, 120, 1440]
const WEEK = [0, 1, 2, 3, 4, 5, 6]
const RUN: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }
const DAY: Intl.DateTimeFormatOptions = { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' }

export interface GroupProps {
  d: Draft
  set: (patch: Partial<Draft>) => void
}

/** "days", "주", "个月": the unit as Intl names it after `n`, so the plural follows the language. */
function unitName(unit: (typeof UNITS)[RecurrenceRule['freq']], n: number, locale: Locale): string {
  return new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' })
    .formatToParts(n).filter((p) => p.type === 'unit').map((p) => p.value).join('')
}

/** A reminder lead time in its largest whole unit: "30m", "2h", "1d". */
function leadName(minutes: number, locale: Locale): string {
  const [n, unit] = minutes % 1440 === 0 ? [minutes / 1440, 'day'] : minutes % 60 === 0 ? [minutes / 60, 'hour'] : [minutes, 'minute']
  return new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'narrow' }).format(n)
}

export function Field({ label, aside, hint, children }: { label: string; aside?: ReactNode; hint?: string; children: ReactNode }) {
  return (
    <div className="nx-field">
      <span className="nx-field__label nx-evform__label">{label}{aside}</span>
      {children}
      {hint && <span className="nx-evform__hint">{hint}</span>}
    </div>
  )
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div className="nx-row">
      <span className="nx-row__text"><span>{label}</span>{hint && <span className="nx-row__hint">{hint}</span>}</span>
      <Switch label={label} checked={checked} onChange={onChange} />
    </div>
  )
}

function Chip({ on, onClick, children }: { on: boolean; onClick: () => void; children: ReactNode }) {
  return <button type="button" className="nx-evform__chip" aria-pressed={on} onClick={onClick}>{children}</button>
}

export function KindField({ d, set }: GroupProps) {
  const t = useT()
  return (
    <>
      <Segmented
        label={t('event.kindLabel')}
        value={d.kind}
        onChange={(kind) => set({ kind })}
        items={[{ key: 'agent_task', label: t('event.kindAgentTask') }, { key: 'personal', label: t('event.kindPersonal') }]}
      />
      <span className="nx-evform__hint">{t(d.kind === 'agent_task' ? 'event.subtitleAgentTask' : 'event.subtitlePersonal')}</span>
    </>
  )
}

export function WhenFields({ d, set }: GroupProps) {
  const t = useT()
  return (
    <>
      <Toggle label={t('event.allDay')} checked={d.allDay} onChange={(allDay) => set({ allDay })} />
      <Field label={t('event.startsLabel')}>
        <div className="nx-evform__line nx-evform__line--wrap">
          <DateField className="nx-evform__date" label={t('event.startsLabel')} value={d.startDate} onChange={(startDate) => set({ startDate })} />
          {!d.allDay && (
            <TimeField className="nx-evform__time" label={t('event.startsLabel')} value={d.startTime} onChange={(startTime) => set({ startTime })} />
          )}
        </div>
      </Field>
      <Field label={t('event.endsLabel')} aside={<span className="nx-evform__aside">{t('common.optional')}</span>}>
        <div className="nx-evform__line nx-evform__line--wrap">
          <DateField className="nx-evform__date" label={t('event.endsLabel')} value={d.endDate} onChange={(endDate) => set({ endDate, endTime: d.endTime || d.startTime })} />
          {(!d.allDay || d.endDate) && (
            <span className="nx-evform__line">
              {!d.allDay && (
                <TimeField className="nx-evform__time" label={t('event.endsLabel')} disabled={!d.endDate} value={d.endTime} onChange={(endTime) => set({ endTime })} />
              )}
              {d.endDate && <IconButton label={t('event.clearEnd')} onClick={() => set({ endDate: '', endTime: '' })}><IX /></IconButton>}
            </span>
          )}
        </div>
      </Field>
    </>
  )
}

/** `was` is the stored event, so a start left as it was keeps its seconds (draft.ts `boundsOf`). */
export function RepeatFields({ d, set, was }: GroupProps & { was: CalendarEvent | null }) {
  const t = useT()
  const locale = useLocale()
  const { start } = boundsOf(d, was)
  const startValid = !Number.isNaN(start.getTime())
  const rule = startValid ? ruleOf(d, start) : null
  const runs = rule ? nextRuns(start, rule, new Date(), 3) : []
  const shownDays = d.days.length || !startValid ? d.days : [start.getDay()]
  return (
    <>
      <Toggle label={t('event.repeatLabel')} hint={t('event.repeatHint')} checked={d.repeat} onChange={(repeat) => set({ repeat })} />
      {d.repeat && (
        <div className="nx-evform__more">
          <Field label={t('event.everyLabel')}>
            <div className="nx-evform__line">
              <input
                type="number"
                inputMode="numeric"
                min={1}
                className="nx-input nx-evform__num nx-mono"
                aria-label={t('event.everyLabel')}
                value={d.interval}
                onChange={(e) => set({ interval: e.target.value })}
                onBlur={() => set({ interval: String(rule?.interval ?? 1) })}
              />
              <Segmented
                label={t('event.everyLabel')}
                value={d.freq}
                onChange={(freq) => set({ freq })}
                items={(Object.keys(UNITS) as RecurrenceRule['freq'][]).map((f) => ({ key: f, label: unitName(UNITS[f], rule?.interval ?? 1, locale) }))}
              />
            </div>
          </Field>
          {d.freq === 'weekly' && (
            <Field label={t('routines.days')}>
              <div className="nx-evform__chips nx-evform__days">
                {WEEK.map((day) => (
                  <Chip
                    key={day}
                    on={shownDays.includes(day)}
                    onClick={() => set({ days: shownDays.includes(day) ? shownDays.filter((x) => x !== day) : [...shownDays, day].sort((a, b) => a - b) })}
                  >{weekdayName(day, locale)}</Chip>
                ))}
              </div>
            </Field>
          )}
          <Field label={t('event.repeatEndsLabel')}>
            <div className="nx-evform__line nx-evform__line--wrap">
              <Segmented<RepeatEnd>
                label={t('event.repeatEndsLabel')}
                value={d.ends}
                onChange={(ends) => set({ ends })}
                items={[{ key: 'never', label: t('event.endNever') }, { key: 'until', label: t('event.endOn') }, { key: 'count', label: t('event.endAfter') }]}
              />
              {endsOn(d) && (
                <DateField className="nx-evform__until" label={t('event.endOn')} value={d.until} onChange={(until) => set({ until })} />
              )}
              {endsAfter(d) && (
                <span className="nx-evform__line">
                  <input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    className="nx-input nx-evform__num nx-mono"
                    aria-label={t('event.endAfter')}
                    value={d.count}
                    onChange={(e) => set({ count: e.target.value })}
                    onBlur={() => set({ count: String(rule?.count ?? 1) })}
                  />
                  <span className="nx-evform__unit">{t('event.timesLabel')}</span>
                </span>
              )}
            </div>
          </Field>
          {rule && (
            <div className="nx-evform__preview">
              <span>{describeRepeat({ ...rule, byweekday: d.freq === 'weekly' ? utcWeekdays(shownDays, start) : undefined }, start, t, locale)}</span>
              <span className="nx-field__label">{t('event.nextRuns')}</span>
              {runs.length > 0 ? (
                <ol className="nx-evform__runs">
                  {runs.map((r) => (
                    <li key={r.getTime()} className="nx-mono">{dateFormatter(locale, d.allDay ? DAY : RUN).format(r)}</li>
                  ))}
                </ol>
              ) : <span className="nx-evform__hint">{t('event.noRuns')}</span>}
            </div>
          )}
        </div>
      )}
    </>
  )
}

/** `zeroLead` offers "At start" too, for an event stored with a 0-minute reminder. */
export function ReminderFields({ d, set, zeroLead }: GroupProps & { zeroLead: boolean }) {
  const t = useT()
  const locale = useLocale()
  return (
    <>
      <Toggle label={t('event.reminderLabel')} hint={t('event.reminderHint')} checked={d.remind} onChange={(remind) => set({ remind })} />
      {d.remind && (
        <div className="nx-evform__more">
          <div className="nx-evform__chips">
            {(zeroLead ? [0, ...LEADS] : LEADS).map((m) => (
              <Chip key={m} on={d.remindMinutes === String(m)} onClick={() => set({ remindMinutes: String(m) })}>
                {m === 0 ? t('routines.reminder.atStart') : leadName(m, locale)}
              </Chip>
            ))}
          </div>
          <div className="nx-evform__line">
            <input
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX_REMINDER_MINUTES}
              className="nx-input nx-evform__num nx-mono"
              aria-label={t('event.minutesBefore')}
              value={d.remindMinutes}
              onChange={(e) => set({ remindMinutes: e.target.value })}
            />
            <span className="nx-evform__unit">{t('event.minutesBefore')}</span>
          </div>
          <Segmented<CalendarReminderChannel>
            label={t('event.remChannelLabel')}
            value={d.channel}
            onChange={(channel) => set({ channel })}
            items={[{ key: 'toast', label: t('event.remChannelApp') }, { key: 'email', label: t('event.remChannelEmail') }, { key: 'both', label: t('event.remChannelBoth') }]}
          />
        </div>
      )}
    </>
  )
}

/** Who runs an agent task. A room the new assignee is not in would post
 *  where they cannot read it, so picking someone else clears it. */
export function PeopleField({ d, set }: GroupProps) {
  const t = useT()
  const [query, setQuery] = useState('')
  const byId = useParticipants((s) => s.byId)
  const rooms = useConversations((s) => s.list)
  const people = useMemo(() => Object.values(byId)
    .filter((p) => !p.departedAt || p.id === d.assigneeId)
    .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'agent' ? -1 : 1)), [byId, d.assigneeId])
  const needle = query.trim().toLowerCase()
  const found = needle ? people.filter((p) => p.name.toLowerCase().includes(needle) || p.role?.toLowerCase().includes(needle)) : people
  const assign = (id: string) => {
    const room = rooms.find((c) => c.id === d.targetConversationId)
    set({ assigneeId: id, targetConversationId: room?.members.includes(id) ? room.id : null })
  }
  return (
    <>
      {people.length > 0 && (
        <input
          type="search"
          className="nx-input"
          aria-label={t('event.searchPeople')}
          placeholder={t('event.searchPeople')}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && query) { e.preventDefault(); e.stopPropagation(); setQuery('') }
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.preventDefault()
          }}
        />
      )}
      <div className="nx-evform__people nx-scroll">
        {found.map((p) => {
          const on = p.id === d.assigneeId
          return (
            <button key={p.id} type="button" className="nx-evform__person" aria-pressed={on} onClick={() => assign(p.id)}>
              <Avatar p={p} size={24} />
              <span className="nx-evform__who">
                <span className="nx-evform__name">{p.name}</span>
                <span className="nx-evform__role">{p.role || t(p.kind === 'human' ? 'common.human' : 'common.agent')}</span>
              </span>
              {on && <ICheck className="nx-evform__check" />}
            </button>
          )
        })}
        {found.length === 0 && <p className="nx-evform__none">{t(people.length ? 'combobox.noMatches' : 'event.noTeammates')}</p>}
      </div>
      <span className="nx-evform__hint">{t('event.assignToHint')}</span>
    </>
  )
}

/** Where an agent task posts: the assignee's direct chat, or a room they are in. */
export function RoomField({ d, set }: GroupProps) {
  const t = useT()
  const rooms = useConversations((s) => s.list)
  const assigneeRooms = d.assigneeId ? rooms.filter((c) => d.assigneeId && c.members.includes(d.assigneeId)) : rooms
  const options = [{ value: '', label: t('routines.postsInDirect') }, ...assigneeRooms.map((c) => ({ value: c.id, label: c.title }))]
  if (d.targetConversationId && !assigneeRooms.some((c) => c.id === d.targetConversationId)) {
    options.push({ value: d.targetConversationId, label: rooms.find((c) => c.id === d.targetConversationId)?.title ?? t('routines.postsInHidden') })
  }
  return (
    <Combobox
      label={t('event.postInLabel')}
      value={d.targetConversationId ?? ''}
      options={options}
      onChange={(id) => set({ targetConversationId: id || null })}
      searchPlaceholder={t('event.searchRooms')}
    />
  )
}

export function PrivacyField({ d, set }: GroupProps) {
  const t = useT()
  return <Toggle label={t('routines.private')} hint={t('event.privacyHint')} checked={d.isPrivate} onChange={(isPrivate) => set({ isPrivate })} />
}
