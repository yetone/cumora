/**
 * Create or edit a calendar event: its title and kind, when it runs, how it
 * repeats, the reminder, and for an agent task who runs it, where it posts
 * and the prompt. Dates, times and weekdays show on the viewer's clock;
 * draft.ts converts them to what the server keeps.
 */
import { useMemo, useState, type ReactNode } from 'react'
import { useLocale, useT, type Locale } from '@/lib/i18n'
import { useCalendar } from '@/stores/calendar'
import { useConversations } from '@/stores/conversations'
import { useParticipants } from '@/stores/participants'
import type { CalendarEvent, CalendarReminderChannel, RecurrenceRule } from '@/types'
import { dateFormatter } from '../../format'
import { haptic } from '../../haptics'
import { errText, RunNow, zoneName } from '../../panel/RoutineEvent'
import { describeRepeat, utcWeekdays, weekdayName } from '../../panel/routines'
import { Avatar } from '../../ui/Avatar'
import { Combobox } from '../../ui/Combobox'
import { ICheck, IX } from '../../ui/icons'
import { IconButton, Segmented, Spinner, Switch, useCoarse } from '../../ui/primitives'
import { boundsOf, draftOf, endsAfter, endsOn, inputOf, MAX_REMINDER_MINUTES, nextRuns, patchOf, ruleOf, type Draft, type Prefill, type RepeatEnd } from './draft'
import './eventForm.css'

const UNITS = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' } as const
const LEADS = [5, 10, 15, 30, 60, 120, 1440]
const WEEK = [0, 1, 2, 3, 4, 5, 6]
const RUN: Intl.DateTimeFormatOptions = { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }
const DAY: Intl.DateTimeFormatOptions = { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' }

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

function Field({ label, aside, hint, children }: { label: string; aside?: ReactNode; hint?: string; children: ReactNode }) {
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

/** `onDone` closes the form; `onDeleted` also runs after a delete, for a
 *  caller that showed the event and has nothing left to show. */
export function EventForm({ event, prefill, onDone, onDeleted }: {
  event: CalendarEvent | null
  prefill?: Prefill
  onDone: () => void
  onDeleted?: () => void
}) {
  const t = useT()
  const locale = useLocale()
  const coarse = useCoarse()
  // The event and its draft as the form opened, so an edit saves only what the
  // viewer changed, even when the event changes in the store meanwhile.
  const [opened] = useState(() => ({ event, draft: draftOf(event, prefill, new Date()) }))
  const [d, setDraft] = useState(opened.draft)
  const set = (patch: Partial<Draft>) => setDraft((x) => ({ ...x, ...patch }))
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const byId = useParticipants((s) => s.byId)
  const rooms = useConversations((s) => s.list)

  const task = d.kind === 'agent_task'
  const { start } = boundsOf(d, opened.event)
  const startValid = !Number.isNaN(start.getTime())
  const rule = startValid ? ruleOf(d, start) : null
  const runs = rule ? nextRuns(start, rule, new Date(), 3) : []
  const shownDays = d.days.length || !startValid ? d.days : [start.getDay()]

  const people = useMemo(() => Object.values(byId)
    .filter((p) => !p.departedAt || p.id === d.assigneeId)
    .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'agent' ? -1 : 1)), [byId, d.assigneeId])
  const needle = query.trim().toLowerCase()
  const found = needle ? people.filter((p) => p.name.toLowerCase().includes(needle) || p.role?.toLowerCase().includes(needle)) : people
  const assigneeRooms = d.assigneeId ? rooms.filter((c) => d.assigneeId && c.members.includes(d.assigneeId)) : rooms
  const roomOptions = [{ value: '', label: t('routines.postsInDirect') }, ...assigneeRooms.map((c) => ({ value: c.id, label: c.title }))]
  if (d.targetConversationId && !assigneeRooms.some((c) => c.id === d.targetConversationId)) {
    roomOptions.push({ value: d.targetConversationId, label: rooms.find((c) => c.id === d.targetConversationId)?.title ?? t('routines.postsInHidden') })
  }

  /** A room the new assignee is not in would post where they cannot read it. */
  const assign = (id: string) => {
    const room = rooms.find((c) => c.id === d.targetConversationId)
    set({ assigneeId: id, targetConversationId: room?.members.includes(id) ? room.id : null })
  }

  const submit = async () => {
    const was = opened.event
    const out = was ? patchOf(d, opened.draft, was) : inputOf(d)
    if ('problem' in out) {
      haptic('error')
      setError(t(out.problem))
      return
    }
    // The server refuses a patch with nothing in it.
    if ('patch' in out && Object.keys(out.patch).length === 0) {
      onDone()
      return
    }
    setBusy('save')
    setError(null)
    try {
      if (was && 'patch' in out) await useCalendar.getState().update(was.id, out.patch)
      else if ('input' in out) await useCalendar.getState().create(out.input)
      haptic('success')
      onDone()
    } catch (e) {
      haptic('error')
      setError(errText(e))
      setBusy(null)
    }
  }

  const remove = async () => {
    if (!event || !window.confirm(t('event.deleteConfirm', { title: event.title }))) return
    setBusy('delete')
    setError(null)
    try {
      await useCalendar.getState().remove(event.id)
      haptic('success')
      // The caller may have unmounted this form when the event left the
      // store, so both run here rather than from its state.
      onDone()
      onDeleted?.()
    } catch (e) {
      haptic('error')
      setError(errText(e))
      setBusy(null)
    }
  }

  return (
    <form className="nx-evform" noValidate onSubmit={(e) => { e.preventDefault(); void submit() }}>
      <div className="nx-evform__body nx-scroll">
        <Field label={t('event.titleLabel')}>
          <input
            className="nx-input"
            aria-label={t('event.titleLabel')}
            value={d.title}
            maxLength={200}
            placeholder={t('event.titlePh')}
            // A phone keyboard would cover half the sheet before the person reads it.
            autoFocus={!coarse}
            onChange={(e) => set({ title: e.target.value })}
          />
        </Field>
        <Field label={t('event.kindLabel')} hint={t(task ? 'event.subtitleAgentTask' : 'event.subtitlePersonal')}>
          <Segmented
            label={t('event.kindLabel')}
            value={d.kind}
            onChange={(kind) => set({ kind })}
            items={[{ key: 'agent_task', label: t('event.kindAgentTask') }, { key: 'personal', label: t('event.kindPersonal') }]}
          />
        </Field>

        <section className="nx-evform__group" aria-label={t('event.whenLabel')}>
          <h3 className="nx-evform__head">
            {t('event.whenLabel')}
            <span className="nx-evform__zone nx-mono">{zoneName(startValid ? start : new Date(), locale)}</span>
          </h3>
          <Toggle label={t('event.allDay')} checked={d.allDay} onChange={(allDay) => set({ allDay })} />
          <Field label={t('event.startsLabel')}>
            <div className="nx-evform__line">
              <input type="date" className="nx-input" aria-label={t('event.startsLabel')} value={d.startDate} onChange={(e) => set({ startDate: e.target.value })} />
              {!d.allDay && (
                <input type="time" className="nx-input nx-evform__time" aria-label={t('event.startsLabel')} value={d.startTime} onChange={(e) => set({ startTime: e.target.value })} />
              )}
            </div>
          </Field>
          <Field label={t('event.endsLabel')} aside={<span className="nx-evform__aside">{t('common.optional')}</span>}>
            <div className="nx-evform__line">
              <input type="date" className="nx-input" aria-label={t('event.endsLabel')} value={d.endDate} onChange={(e) => set({ endDate: e.target.value, endTime: d.endTime || d.startTime })} />
              {!d.allDay && (
                <input type="time" className="nx-input nx-evform__time" aria-label={t('event.endsLabel')} disabled={!d.endDate} value={d.endTime} onChange={(e) => set({ endTime: e.target.value })} />
              )}
              {d.endDate && <IconButton label={t('event.clearEnd')} onClick={() => set({ endDate: '', endTime: '' })}><IX /></IconButton>}
            </div>
          </Field>
        </section>

        <section className="nx-evform__group" aria-label={t('event.repeatLabel')}>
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
                    <input type="date" className="nx-input nx-evform__until" aria-label={t('event.endOn')} value={d.until} onChange={(e) => set({ until: e.target.value })} />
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
        </section>

        <section className="nx-evform__group" aria-label={t('event.reminderLabel')}>
          <Toggle label={t('event.reminderLabel')} hint={t('event.reminderHint')} checked={d.remind} onChange={(remind) => set({ remind })} />
          {d.remind && (
            <div className="nx-evform__more">
              <div className="nx-evform__chips">
                {(opened.draft.remind && opened.draft.remindMinutes === '0' ? [0, ...LEADS] : LEADS).map((m) => (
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
        </section>

        {task && (
          <>
            <Field label={t('event.assignToLabel')} hint={t('event.assignToHint')}>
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
            </Field>
            <Field label={t('event.postInLabel')}>
              <Combobox
                label={t('event.postInLabel')}
                value={d.targetConversationId ?? ''}
                options={roomOptions}
                onChange={(id) => set({ targetConversationId: id || null })}
                searchPlaceholder={t('event.searchRooms')}
              />
            </Field>
            <Field label={t('event.promptLabel')} hint={t('event.promptHint')}>
              <textarea
                className="nx-input"
                aria-label={t('event.promptLabel')}
                rows={4}
                maxLength={8000}
                value={d.agentPrompt}
                placeholder={t('event.promptPh')}
                onChange={(e) => set({ agentPrompt: e.target.value })}
              />
            </Field>
          </>
        )}

        <Toggle label={t('routines.private')} hint={t('event.privacyHint')} checked={d.isPrivate} onChange={(isPrivate) => set({ isPrivate })} />
        <Field label={t('event.notesLabel')} hint={t('event.notesHint')}>
          <textarea
            className="nx-input"
            aria-label={t('event.notesLabel')}
            rows={2}
            maxLength={4000}
            value={d.description}
            placeholder={t('event.notesPh')}
            onChange={(e) => set({ description: e.target.value })}
          />
        </Field>
      </div>

      <div className="nx-evform__foot">
        {error && <p className="nx-field__error nx-evform__error" role="alert">{error}</p>}
        {event && (
          <div className="nx-evform__side">
            <button type="button" className="nx-btn nx-btn--danger" disabled={busy !== null} aria-busy={busy === 'delete' || undefined} onClick={() => void remove()}>
              {busy === 'delete' && <Spinner />}
              {t('common.delete')}
            </button>
            {event.kind === 'agent_task' && event.status === 'active' && <RunNow ev={event} />}
          </div>
        )}
        <div className="nx-evform__main">
          <button type="button" className="nx-btn nx-btn--outline" onClick={onDone}>{t('common.cancel')}</button>
          <button type="submit" className="nx-btn nx-btn--primary" disabled={busy !== null} aria-busy={busy === 'save' || undefined}>
            {busy === 'save' && <Spinner />}
            {t(event ? 'common.save' : 'event.schedule')}
          </button>
        </div>
      </div>
    </form>
  )
}
