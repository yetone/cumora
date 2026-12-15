/**
 * The form for a new calendar event: its title and kind, when it runs, how it
 * repeats, the reminder, and for an agent task who runs it, where it posts
 * and the prompt (the groups in fields.tsx). draft.ts converts the viewer's
 * clock to what the server keeps. An event's detail edits its fields in place
 * (panel/RoutineEvent.tsx).
 */
import { useState } from 'react'
import { useLocale, useT } from '@/lib/i18n'
import { useCalendar } from '@/stores/calendar'
import { zoneName } from '../../format'
import { haptic } from '../../haptics'
import { errText } from '../../panel/RoutineEvent'
import { Spinner, useCoarse } from '../../ui/primitives'
import { boundsOf, draftOf, inputOf, type Draft, type Prefill } from './draft'
import {
  Field, KindField, NOTES_MAX, PeopleField, PrivacyField, PROMPT_MAX, ReminderFields, RepeatFields, RoomField, TITLE_MAX, WhenFields,
} from './fields'

export function EventForm({ prefill, onDone }: { prefill?: Prefill; onDone: () => void }) {
  const t = useT()
  const locale = useLocale()
  const coarse = useCoarse()
  const [first] = useState(() => draftOf(null, prefill, new Date()))
  const [d, setDraft] = useState(first)
  const set = (patch: Partial<Draft>) => setDraft((x) => ({ ...x, ...patch }))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const { start } = boundsOf(d, null)
  const startValid = !Number.isNaN(start.getTime())

  const submit = async () => {
    const out = inputOf(d)
    if ('problem' in out) {
      haptic('error')
      setError(t(out.problem))
      return
    }
    setBusy(true)
    setError(null)
    try {
      await useCalendar.getState().create(out.input)
      haptic('success')
      onDone()
    } catch (e) {
      haptic('error')
      setError(errText(e))
      setBusy(false)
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
          <RepeatFields d={d} set={set} was={null} />
        </section>

        <section className="nx-evform__group" aria-label={t('event.reminderLabel')}>
          <ReminderFields d={d} set={set} zeroLead={first.remind && first.remindMinutes === '0'} />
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
        <div className="nx-evform__main">
          <button type="button" className="nx-btn nx-btn--outline" onClick={onDone}>{t('common.cancel')}</button>
          <button type="submit" className="nx-btn nx-btn--primary" disabled={busy} aria-busy={busy || undefined}>
            {busy && <Spinner />}
            {t('event.schedule')}
          </button>
        </div>
      </div>
    </form>
  )
}
