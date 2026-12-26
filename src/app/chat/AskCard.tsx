import { memo, useEffect, useRef, useState } from 'react'
import { api, ApiError, refusalOf, type AgentChangeRefusal } from '@/api/client'
import { useLocale, useT, type MessageKey } from '@/lib/i18n'
import { useMe } from '@/stores/auth'
import { useConversations } from '@/stores/conversations'
import { answerAsk, approveAsk, dismissAsk, newerAsk, rejectAsk, sendSecret } from '@/stores/messages'
import { useParticipants } from '@/stores/participants'
import type { AskPick, PublicAsk } from '@/types'
import { agentChangeState } from '../../../shared/agentChange'
import { MAX_SECRET_BYTES, secretState } from '../../../shared/askSecret'
import { clock, exactTime, fullDate } from '../format'
import { haptic } from '../haptics'
import { useAdmin, useCanManageAgents, useNow } from '../hooks'
import { Avatar } from '../ui/Avatar'
import { IconButton, Spinner, useCoarse } from '../ui/primitives'
import { IBan, ICheck, IChevronDown, IEye, IEyeOff, ILock, IX } from '../ui/icons'
import { refusalText, secretRefusal, unsentAnswer } from './cardAnswers'
import { sendsOnEnter } from './Composer'
import { MAX_ANSWER } from './limits'
import { nameOf } from './Sidebar'
import { AskNeeds } from './UnreadMark'

type Answer = NonNullable<PublicAsk['answer']>
type Dismissal = NonNullable<PublicAsk['dismissed']>

export const AskCard = memo(function AskCard({ card, showQuestion, rise }: { card: PublicAsk; showQuestion: boolean; rise: boolean }) {
  return (
    <div className="nx-ask" data-rise={rise || undefined}>
      {card.kind === 'agent' ? <AgentRequest card={card} />
        : card.kind === 'secret' ? <Secret card={card} />
        : <Choice card={card} showQuestion={showQuestion} />}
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
  const admin = useAdmin()
  // A coding approval takes an option only from an owner or admin, and none once its session was cancelled.
  const refused = card.coding === true && (!admin || card.dismissed !== null)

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
            disabled={busy !== null || refused}
            aria-busy={busy === i || undefined}
            onClick={() => void send({ option: i })}
          >
            <span>{option}</span>
            {busy === i && <Spinner />}
          </button>
        ))}
      </div>
      {refused && !card.dismissed && <p className="nx-ask__hint"><ILock />{t('agentChange.onlyAdmins')}</p>}
      {!card.coding && (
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
      )}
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
        <AskNeeds card={card} needs={t(card.coding ? 'agentChange.needsApproval' : 'ask.needsAnswer')} />
        {/* A coding approval closes only by its Approve or Reject option. */}
        {!card.coding && (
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
        )}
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

/**
 * A masked text field, not a password field: a browser offers to save what a
 * password field sends, and would keep the secret in its password manager. A
 * textarea, so a pasted key or certificate keeps its lines.
 */
function Secret({ card: row }: { card: PublicAsk }) {
  const t = useT()
  const me = useMe()
  const coarse = useCoarse()
  const [returned, setReturned] = useState<PublicAsk>()
  const card = newerAsk(row, returned) ?? row
  const { name: agent } = useName(card.agentId)
  const { name: sender } = useName(card.answer?.by ?? '')
  const [value, setValue] = useState('')
  const [shown, setShown] = useState(false)
  const [busy, setBusy] = useState<'send' | 'dismiss' | null>(null)
  const [failed, setFailed] = useState<MessageKey | null>(null)
  const [beaten, setBeaten] = useState(false)
  const [unfolded, setUnfolded] = useState(false)
  const wasOpen = useRef(card.answer === null)
  const wasAsking = useRef(card.dismissed === null)
  const state = secretState(card, useNow(card.answer !== null && card.takenAt === null))

  const send = async () => {
    if (!value.trim() || busy !== null) return
    setBusy('send')
    setFailed(null)
    try {
      const outcome = await sendSecret(card.messageId, value)
      setReturned(outcome.ask)
      setValue('')
      if (!outcome.lost) haptic('success')
      else if (outcome.ask.answer?.by !== me) setBeaten(true)
    } catch (e) {
      setFailed(secretRefusal(e instanceof ApiError ? (e.body as { code?: unknown } | undefined)?.code : undefined))
      haptic('error')
    } finally {
      setBusy(null)
    }
  }
  const dismiss = async () => {
    setBusy('dismiss')
    setFailed(null)
    try {
      const outcome = await dismissAsk(card.messageId)
      setReturned(outcome.ask)
      if (!outcome.lost) haptic('success')
    } catch {
      setFailed('ask.dismissFailed')
      haptic('error')
    } finally {
      setBusy(null)
    }
  }

  if (card.answer) {
    const text = state === 'taken' ? t('secret.saved', { agent })
      : state === 'expired' ? t('secret.expired', { agent }) : t('secret.sent', { name: sender, agent })
    return (
      <>
        <div className="nx-ask__answer" data-rise={wasOpen.current || undefined} data-muted={state === 'expired' || undefined}>
          {state === 'taken' ? <ICheck /> : <ILock />}
          <span>{text}</span>
        </div>
        {beaten && <div className="nx-ask__unsent"><span>{t('secret.firstBy', { name: sender })}</span></div>}
      </>
    )
  }
  const body = (
    <div className="nx-ask__secret">
      <div className="nx-ask__field">
        <textarea
          className="nx-input ph-no-capture"
          rows={1}
          enterKeyHint={coarse ? 'enter' : 'send'}
          data-masked={!shown || undefined}
          value={value}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => { if (!coarse && sendsOnEnter(e)) void send() }}
          placeholder={t('secret.placeholder')}
          aria-label={t('secret.label')}
          autoComplete="off"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          data-1p-ignore
          data-lpignore="true"
          disabled={busy !== null}
        />
        <button
          type="button"
          className="nx-ask__peek"
          onClick={() => setShown(!shown)}
          aria-label={shown ? t('secret.hide') : t('secret.show')}
          aria-pressed={shown}
        >
          {shown ? <IEyeOff /> : <IEye />}
        </button>
      </div>
      <button
        type="button"
        className="nx-btn nx-btn--primary"
        disabled={busy !== null || !value.trim()}
        aria-busy={busy === 'send' || undefined}
        onClick={() => void send()}
      >
        {busy === 'send' ? <Spinner /> : t('secret.send')}
      </button>
      <p className="nx-ask__hint"><ILock />{t('secret.hint', { agent })}</p>
      {failed && <div className="nx-ask__error" role="alert">{t(failed, { agent, kb: MAX_SECRET_BYTES / 1024 })}</div>}
    </div>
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
        <AskNeeds card={card} needs={t('secret.needed')} />
        <IconButton
          small
          className="nx-ask__dismiss"
          label={t('secret.dismiss')}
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

type StyleLines = string[] | null | { refusal: AgentChangeRefusal | null }

/** The style lines an open agent request changes (`load`), which only an
 *  owner or admin may read: undefined until they arrive, null when the
 *  request leaves the style, or why they did not load; and a function that
 *  loads them again. */
function useRequestStyle(messageId: string, load: boolean): [StyleLines | undefined, () => void] {
  const [style, setStyle] = useState<StyleLines | undefined>(undefined)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!load) return
    let live = true
    setStyle(undefined)
    api.requestStyle(messageId).then(
      (res) => { if (live) setStyle(res.style) },
      (e: unknown) => { if (live) setStyle({ refusal: refusalOf(e) }) },
    )
    return () => { live = false }
  }, [messageId, load, attempt])
  return [load ? style : undefined, () => setAttempt((n) => n + 1)]
}

function AgentRequest({ card: row }: { card: PublicAsk }) {
  const t = useT()
  const locale = useLocale()
  const me = useMe()
  const admin = useCanManageAgents()
  const [returned, setReturned] = useState<PublicAsk>()
  const card = newerAsk(row, returned) ?? row
  const [busy, setBusy] = useState<'approve' | 'reject' | null>(null)
  const [failed, setFailed] = useState<{ refusal: AgentChangeRefusal | null } | null>(null)
  const [lost, setLost] = useState<{ refusal: AgentChangeRefusal | null; reason: string | null } | null>(null)
  const [rejecting, setRejecting] = useState(false)
  const [reason, setReason] = useState('')
  const [styleOpen, setStyleOpen] = useState(false)
  const wasOpen = useRef(card.answer === null)
  const state = agentChangeState(card)
  const [style, loadStyle] = useRequestStyle(card.messageId, admin && state === 'open')
  const styleFailed = style !== undefined && style !== null && !Array.isArray(style)
  const answer = card.answer
  const { who, name } = useName(answer?.by ?? '')

  const decide = async (approve: boolean) => {
    const why = reason.trim()
    setBusy(approve ? 'approve' : 'reject')
    setFailed(null)
    try {
      const outcome = approve ? await approveAsk(card.messageId) : await rejectAsk(card.messageId, why)
      setReturned(outcome.ask)
      const applied = approve && (outcome.lost ? outcome.refusal?.code === 'rejected_while_applying' : !outcome.refusal)
      if (applied) void Promise.all([useParticipants.getState().refresh(), useConversations.getState().reload()])
      if (outcome.lost) {
        if (outcome.ask.answer?.by !== me || outcome.refusal?.code === 'rejected_while_applying') {
          setLost({ refusal: outcome.refusal ?? null, reason: approve ? null : why || null })
        }
      } else if (outcome.refusal) {
        setFailed({ refusal: outcome.refusal })
        haptic('error')
      } else haptic('success')
    } catch (e) {
      setFailed({ refusal: refusalOf(e) })
      haptic('error')
    } finally {
      setBusy(null)
    }
  }

  const when = answer ? new Date(answer.at) : null
  const verdict = state === 'approved' ? t('agentChange.approvedBy', { name }) : t('agentChange.rejectedBy', { name })
  return (
    <div className="nx-ask__agent">
      {state === 'open' ? (
        <div className="nx-ask__status"><AskNeeds card={card} needs={t('agentChange.needsApproval')} /></div>
      ) : answer && when && (
        <div
          className="nx-ask__by"
          data-rise={wasOpen.current || undefined}
          title={`${verdict} · ${fullDate(when, locale)} ${exactTime(when, locale)}`}
        >
          {state === 'approved' ? <ICheck aria-hidden /> : <IBan aria-hidden />}
          {who && <Avatar p={who} size={16} />}
          <span>{verdict}</span>
          <span aria-hidden>·</span>
          <time className="nx-mono" dateTime={answer.at}>{clock(when, locale)}</time>
        </div>
      )}
      {state === 'approved' && answer?.text && (
        <div className="nx-ask__picked" data-rise={wasOpen.current || undefined}><ICheck aria-hidden /><span>{answer.text}</span></div>
      )}
      {state === 'rejected' && answer?.text && <p className="nx-ask__reason">{answer.text}</p>}
      {state !== 'open' && lost && (
        <div className="nx-ask__unsent">
          <span>{refusalText(t, locale, lost.refusal)}</span>
          {lost.reason && <p>{lost.reason}</p>}
        </div>
      )}
      {state === 'open' && (admin ? (
        <>
          {Array.isArray(style) && style.length > 0 && (
            <>
              <button type="button" className="nx-ask__more" aria-expanded={styleOpen} onClick={() => setStyleOpen(!styleOpen)}>
                {t('agentChange.style')}
                <IChevronDown aria-hidden />
              </button>
              {styleOpen && (
                <div className="nx-ask__style nx-mono">
                  {style.map((line, i) => (line.startsWith('-') ? <del key={i}>{line.slice(2)}</del> : <ins key={i}>{line.slice(2)}</ins>))}
                </div>
              )}
            </>
          )}
          {styleFailed && (
            <div className="nx-ask__error" role="alert">
              {t('agentChange.styleFailed')}{style.refusal && ` ${refusalText(t, locale, style.refusal)}`}
            </div>
          )}
          {rejecting && (
            <textarea
              className="nx-input nx-ask__reason-field"
              rows={1}
              maxLength={MAX_ANSWER}
              enterKeyHint="send"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              onKeyDown={(e) => { if (sendsOnEnter(e) && busy === null) void decide(false) }}
              placeholder={t('agentChange.reasonPlaceholder')}
              aria-label={t('agentChange.reasonLabel')}
              disabled={busy !== null}
            />
          )}
          <div className="nx-ask__actions">
            {rejecting ? (
              <>
                <button type="button" className="nx-btn nx-btn--outline" disabled={busy !== null} onClick={() => setRejecting(false)}>
                  {t('common.cancel')}
                </button>
                <button type="button" className="nx-btn nx-btn--outline nx-btn--danger" disabled={busy !== null} aria-busy={busy === 'reject' || undefined} onClick={() => void decide(false)}>
                  {busy === 'reject' ? <Spinner /> : t('agentChange.reject')}
                </button>
              </>
            ) : (
              <>
                <button type="button" className="nx-btn nx-btn--outline" disabled={busy !== null} onClick={() => setRejecting(true)}>
                  {t('agentChange.reject')}
                </button>
                {styleFailed ? (
                  <button type="button" className="nx-btn nx-btn--outline" disabled={busy !== null} onClick={loadStyle}>
                    {t('chat.tryAgain')}
                  </button>
                ) : (
                  <button
                    type="button"
                    className="nx-btn nx-btn--primary"
                    disabled={busy !== null || style === undefined}
                    aria-busy={busy === 'approve' || style === undefined || undefined}
                    onClick={() => void decide(true)}
                  >
                    {busy === 'approve' || style === undefined ? <Spinner /> : t('agentChange.approve')}
                  </button>
                )}
              </>
            )}
          </div>
        </>
      ) : (
        <p className="nx-ask__hint"><ILock />{t('agentChange.onlyAdmins')}</p>
      ))}
      {failed && state === 'open' && <div className="nx-ask__error" role="alert">{refusalText(t, locale, failed.refusal)}</div>}
    </div>
  )
}
