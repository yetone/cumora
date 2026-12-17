import { memo, useRef, useState } from 'react'
import { useLocale, useT } from '@/lib/i18n'
import { useMe } from '@/stores/auth'
import { answerAsk, dismissAsk, newerAsk } from '@/stores/messages'
import { useParticipants } from '@/stores/participants'
import type { AskPick, PublicAsk } from '@/types'
import { clock, exactTime, fullDate } from '../format'
import { haptic } from '../haptics'
import { Avatar } from '../ui/Avatar'
import { IconButton, Spinner } from '../ui/primitives'
import { IBan, ICheck, IChevronDown, IX } from '../ui/icons'
import { unsentAnswer } from './cardAnswers'
import { sendsOnEnter } from './Composer'
import { MAX_ANSWER } from './limits'
import { nameOf } from './Sidebar'

type Answer = NonNullable<PublicAsk['answer']>
type Dismissal = NonNullable<PublicAsk['dismissed']>

export const AskCard = memo(function AskCard({ card, showQuestion, rise }: { card: PublicAsk; showQuestion: boolean; rise: boolean }) {
  return (
    <div className="nx-ask" data-rise={rise || undefined}>
      <Choice card={card} showQuestion={showQuestion} />
    </div>
  )
})

function useName(id: string) {
  const t = useT()
  const who = useParticipants((s) => s.byId[id])
  return { who, name: who ? nameOf(t, who) : t('mclist.fallbackSomeone') }
}

function Choice({ card: row, showQuestion }: { card: PublicAsk; showQuestion: boolean }) {
  const t = useT()
  const me = useMe()
  const [returned, setReturned] = useState<PublicAsk>()
  const card = newerAsk(row, returned) ?? row
  const [busy, setBusy] = useState<number | 'text' | 'dismiss' | null>(null)
  const [failed, setFailed] = useState<'answer' | 'dismiss' | null>(null)
  const [draft, setDraft] = useState('')
  const [lost, setLost] = useState<string | null>(null)
  const [unfolded, setUnfolded] = useState(false)
  const wasOpen = useRef(card.answer === null)
  const wasAsking = useRef(card.dismissed === null)

  const send = async (pick: AskPick) => {
    setLost(null)
    setBusy('option' in pick ? pick.option : 'text')
    setFailed(null)
    try {
      const outcome = await answerAsk(card.messageId, pick)
      setReturned(outcome.ask)
      if (outcome.lost && outcome.ask.answer?.by !== me) setLost('text' in pick ? pick.text : card.options[pick.option] ?? '')
      else {
        setDraft('')
        haptic('success')
      }
    } catch {
      setFailed('answer')
      haptic('error')
    } finally {
      setBusy(null)
    }
  }
  const sendDraft = () => {
    const text = draft.trim()
    if (text && busy === null) void send({ text })
  }
  const dismiss = async () => {
    setBusy('dismiss')
    setFailed(null)
    try {
      const outcome = await dismissAsk(card.messageId)
      setReturned(outcome.ask)
      if (!outcome.lost) haptic('success')
    } catch {
      setFailed('dismiss')
      haptic('error')
    } finally {
      setBusy(null)
    }
  }

  if (card.answer) {
    const unsent = unsentAnswer(card.answer.by, me, lost, draft)
    return <Summary card={card} answer={card.answer} showQuestion={showQuestion} rise={wasOpen.current} unsent={unsent} />
  }
  const body = (
    <>
      {showQuestion && <div className="nx-ask__q">{card.question}</div>}
      <div className="nx-ask__options">
        {card.options.map((option, i) => (
          <button
            key={option}
            type="button"
            className="nx-ask__option"
            disabled={busy !== null}
            aria-busy={busy === i || undefined}
            onClick={() => void send({ option: i })}
          >
            <span>{option}</span>
            {busy === i && <Spinner />}
          </button>
        ))}
      </div>
      <div className="nx-ask__own">
        <textarea
          className="nx-input"
          rows={1}
          maxLength={MAX_ANSWER}
          enterKeyHint="send"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => { if (sendsOnEnter(e)) sendDraft() }}
          placeholder={t('ask.ownPlaceholder')}
          aria-label={t('ask.ownLabel')}
          disabled={busy !== null}
        />
        <button
          type="button"
          className="nx-btn nx-btn--outline"
          disabled={busy !== null || !draft.trim()}
          aria-busy={busy === 'text' || undefined}
          onClick={sendDraft}
        >
          {busy === 'text' ? <Spinner /> : t('ask.send')}
        </button>
      </div>
      {failed && <div className="nx-ask__error" role="alert">{t(failed === 'dismiss' ? 'ask.dismissFailed' : 'ask.failed')}</div>}
    </>
  )
  if (card.dismissed) {
    return (
      <>
        <Dismissed dismissed={card.dismissed} open={unfolded} rise={wasAsking.current} onToggle={() => setUnfolded(!unfolded)} />
        {unfolded && <div className="nx-ask__unfolded">{body}</div>}
      </>
    )
  }
  return (
    <>
      <div className="nx-ask__status">
        <span className="nx-ask__dot" aria-hidden />{t('ask.needsAnswer')}
        <IconButton
          small
          className="nx-ask__dismiss"
          label={t('ask.dismiss')}
          disabled={busy !== null}
          aria-busy={busy === 'dismiss' || undefined}
          onClick={() => void dismiss()}
        >
          {busy === 'dismiss' ? <Spinner /> : <IX />}
        </IconButton>
      </div>
      {body}
    </>
  )
}

function Dismissed({ dismissed, open, rise, onToggle }: { dismissed: Dismissal; open: boolean; rise: boolean; onToggle: () => void }) {
  const t = useT()
  const locale = useLocale()
  const { who, name } = useName(dismissed.by)
  const when = new Date(dismissed.at)
  return (
    <button
      type="button"
      className="nx-ask__fold"
      aria-expanded={open}
      data-rise={rise || undefined}
      title={t('ask.dismissedBy', { name, time: `${fullDate(when, locale)} ${exactTime(when, locale)}` })}
      onClick={onToggle}
    >
      <IBan />
      <span>{t('ask.dismissed')}</span>
      <span aria-hidden>·</span>
      {who && <Avatar p={who} size={16} />}
      <span className="nx-ask__fold-name">{name}</span>
      <span aria-hidden>·</span>
      <time className="nx-mono" dateTime={dismissed.at}>{clock(when, locale)}</time>
      {dismissed.reason && <span className="nx-ask__fold-reason">{dismissed.reason}</span>}
      <IChevronDown />
    </button>
  )
}

function Summary({ card, answer, showQuestion, rise, unsent }: { card: PublicAsk; answer: Answer; showQuestion: boolean; rise: boolean; unsent: string | null }) {
  const t = useT()
  const locale = useLocale()
  const { who, name } = useName(answer.by)
  const [open, setOpen] = useState(false)
  const when = new Date(answer.at)
  const text = answer.option === null ? answer.text ?? '' : card.options[answer.option] ?? ''
  const rest = card.options.filter((_, i) => i !== answer.option)
  return (
    <div className="nx-ask__sum" data-rise={rise || undefined}>
      {showQuestion && <div className="nx-ask__q">{card.question}</div>}
      <div className="nx-ask__result">
        <div className="nx-ask__picked"><ICheck aria-hidden /><span>{text}</span></div>
        <div className="nx-ask__by" title={t('ask.answeredBy', { name, time: `${fullDate(when, locale)} ${exactTime(when, locale)}` })}>
          {who && <Avatar p={who} size={16} />}
          <span>{name}</span>
          <span aria-hidden>·</span>
          <time className="nx-mono" dateTime={answer.at}>{clock(when, locale)}</time>
        </div>
      </div>
      {rest.length > 0 && (
        <button type="button" className="nx-ask__more" aria-expanded={open} onClick={() => setOpen(!open)}>
          {t('ask.others', { n: rest.length })}
          <IChevronDown aria-hidden />
        </button>
      )}
      {open && <ul className="nx-ask__others">{rest.map((o) => <li key={o}>{o}</li>)}</ul>}
      {unsent && (
        <div className="nx-ask__unsent">
          <span>{t('ask.unsent', { name })}</span>
          <p>{unsent}</p>
        </div>
      )}
    </div>
  )
}
