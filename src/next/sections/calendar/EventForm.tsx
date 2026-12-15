/**
 * Create or edit a calendar event in one form: its title and kind, when it
 * runs, how it repeats, the reminder, and for an agent task who runs it,
 * where it posts and the prompt (the groups in fields.tsx). draft.ts
 * converts the viewer's clock to what the server keeps.
 */
import { useState } from 'react'
import { useLocale, useT } from '@/lib/i18n'
import { useCalendar } from '@/stores/calendar'
import type { CalendarEvent } from '@/types'
import { zoneName } from '../../format'
import { haptic } from '../../haptics'
import { errText, RunNow } from '../../panel/RoutineEvent'
import { Spinner, useCoarse } from '../../ui/primitives'
import { boundsOf, draftOf, inputOf, patchOf, type Draft, type Prefill } from './draft'
import {
  Field, KindField, NOTES_MAX, PeopleField, PrivacyField, PROMPT_MAX, ReminderFields, RepeatFields, RoomField, TITLE_MAX, WhenFields,
} from './fields'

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

  const { start } = boundsOf(d, opened.event)
  const startValid = !Number.isNaN(start.getTime())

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
            maxLength={TITLE_MAX}
            placeholder={t('event.titlePh')}
            // A phone keyboard would cover half the sheet before the person reads it.
            autoFocus={!coarse}
            onChange={(e) => set({ title: e.target.value })}
          />
        </Field>
        <Field label={t('event.kindLabel')}>
          <KindField d={d} set={set} />
        </Field>

        <section className="nx-evform__group" aria-label={t('event.whenLabel')}>
          <h3 className="nx-evform__head">
            {t('event.whenLabel')}
            <span className="nx-evform__zone nx-mono">{zoneName(startValid ? start : new Date(), locale)}</span>
          </h3>
          <WhenFields d={d} set={set} />
        </section>

        <section className="nx-evform__group" aria-label={t('event.repeatLabel')}>
          <RepeatFields d={d} set={set} was={opened.event} />
        </section>

        <section className="nx-evform__group" aria-label={t('event.reminderLabel')}>
          <ReminderFields d={d} set={set} zeroLead={opened.draft.remind && opened.draft.remindMinutes === '0'} />
        </section>

        {d.kind === 'agent_task' && (
          <>
            <Field label={t('event.assignToLabel')}>
              <PeopleField d={d} set={set} />
            </Field>
            <Field label={t('event.postInLabel')}>
              <RoomField d={d} set={set} />
            </Field>
            <Field label={t('event.promptLabel')} hint={t('event.promptHint')}>
              <textarea
                className="nx-input"
                aria-label={t('event.promptLabel')}
                rows={4}
                maxLength={PROMPT_MAX}
                value={d.agentPrompt}
                placeholder={t('event.promptPh')}
                onChange={(e) => set({ agentPrompt: e.target.value })}
              />
            </Field>
          </>
        )}

        <PrivacyField d={d} set={set} />
        <Field label={t('event.notesLabel')} hint={t('event.notesHint')}>
          <textarea
            className="nx-input"
            aria-label={t('event.notesLabel')}
            rows={2}
            maxLength={NOTES_MAX}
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
