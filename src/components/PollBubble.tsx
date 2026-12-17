import { useMemo, useState } from 'react'
import type { Message, PollTally } from '@/types'
import { api } from '@/api/client'
import { useParticipants } from '@/stores/participants'
import { useMe } from '@/stores/auth'
import { useT } from '@/lib/i18n'
import { Avatar } from '@/next/ui/Avatar'
import { ICheck, IPoll } from '@/next/ui/icons'

type Translate = ReturnType<typeof useT>

/**
 * A kind='poll' message: the question, options with their share of the votes
 * and who voted, and a status line. A single-choice vote commits at once;
 * multi-choice picks wait for Submit, so three picks are one request.
 */

interface Props {
  msg: Message
}

/** How long until the poll closes: null without a deadline, '' once it passed. */
function timeLeft(iso: string | null, t: Translate): string | null {
  if (!iso) return null
  const ms = new Date(iso).getTime() - Date.now()
  if (ms <= 0) return ''
  const mins = Math.floor(ms / 60_000)
  if (mins < 1) return t('pollBubble.lessMinute')
  if (mins < 60) return t('pollBubble.minutes', { n: mins })
  const hours = Math.floor(mins / 60)
  if (hours < 24) return t('pollBubble.hours', { n: hours })
  return t('pollBubble.days', { n: Math.floor(hours / 24) })
}

export function PollBubble({ msg }: Props) {
  const t = useT()
  const meId = useMe()
  const byId = useParticipants((s) => s.byId)
  const poll = msg.poll
  const tallies = useMemo(() => msg.pollTallies ?? [], [msg.pollTallies])
  const tallyByOption = useMemo(() => {
    const map = new Map<string, PollTally>()
    for (const t of tallies) map.set(t.optionId, t)
    return map
  }, [tallies])

  const myCurrentVotes = useMemo(() => {
    const out = new Set<string>()
    if (!meId) return out
    for (const t of tallies) {
      if (t.voterIds.includes(meId)) out.add(t.optionId)
    }
    return out
  }, [tallies, meId])

  // For multi mode we buffer picks until the user hits "Submit".
  // For single mode pendingPicks is just a 1-element overlay during the
  // optimistic flash before the WS echo lands.
  const [pendingPicks, setPendingPicks] = useState<Set<string> | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [errorMsg, setErrorMsg] = useState<string | null>(null)

  // ALL hooks have to live above the conditional return below, otherwise
  // React sees a different hook count between renders (a poll arriving via
  // WS as bare metadata first, then patched with the full payload, would
  // crash the conversation). Keep this useMemo here, not under the early
  // exit.
  const hasUnsavedDelta = useMemo(() => {
    if (!pendingPicks) return false
    if (pendingPicks.size !== myCurrentVotes.size) return true
    for (const id of pendingPicks) if (!myCurrentVotes.has(id)) return true
    return false
  }, [pendingPicks, myCurrentVotes])

  if (!poll) return null

  const isClosed = !!poll.closedAt
  const totalVotes = tallies.reduce((s, t) => s + t.count, 0)
  const author = byId[msg.authorId]

  const displayedPicks = pendingPicks ?? myCurrentVotes

  const commit = async (optionIds: string[]) => {
    setSubmitting(true)
    setErrorMsg(null)
    try {
      await api.castPollVote(msg.id, optionIds)
      // The WS echo will repaint via the messages store; clear the local
      // overlay so we render from the canonical tallies.
      setPendingPicks(null)
    } catch (e) {
      setErrorMsg(e instanceof Error ? e.message : t('pollBubble.voteFailed'))
    } finally {
      setSubmitting(false)
    }
  }

  const onOptionClick = (optionId: string) => {
    if (isClosed || submitting) return
    if (poll.mode === 'single') {
      // Click again on your existing pick = retract. Otherwise = switch.
      const willRetract = myCurrentVotes.has(optionId) && myCurrentVotes.size === 1
      setPendingPicks(new Set(willRetract ? [] : [optionId]))
      void commit(willRetract ? [] : [optionId])
    } else {
      // Toggle inside the buffered selection.
      const base = pendingPicks ?? new Set(myCurrentVotes)
      const next = new Set(base)
      if (next.has(optionId)) next.delete(optionId)
      else next.add(optionId)
      setPendingPicks(next)
    }
  }

  const onSubmitMulti = () => {
    if (!pendingPicks) return
    void commit(Array.from(pendingPicks))
  }
  const onResetMulti = () => setPendingPicks(null)

  const winner = isClosed && tallies.length > 0
    ? tallies.reduce((best, t) => (t.count > best.count ? t : best), tallies[0])
    : null

  const left = !isClosed ? timeLeft(poll.expiresAt, t) : null

  return (
    <div className="nx-poll" data-closed={isClosed || undefined}>
      <div className="nx-poll__head">
        <IPoll aria-hidden />
        <b>{t('pollBubble.pollLabel')}</b>
        <span>{author?.name ?? msg.authorId}</span>
        {poll.mode === 'multi' && <span className="nx-badge nx-badge--muted">{t('pollBubble.multi')}</span>}
        <span className="nx-poll__state">
          {isClosed
            ? (poll.closedReason === 'expired' ? t('pollBubble.expired') : t('pollBubble.closed'))
            : left === '' ? t('pollBubble.expired') : left ? t('pollBubble.leftSfx', { n: left }) : t('pollBubble.open')}
        </span>
      </div>

      <div className="nx-poll__question">{poll.question}</div>

      <div className="nx-poll__options">
        {poll.options.map((opt) => {
          const tally = tallyByOption.get(opt.id)
          const count = tally?.count ?? 0
          const pct = totalVotes > 0 ? Math.round((count / totalVotes) * 100) : 0
          const checked = displayedPicks.has(opt.id)
          const isWinner = winner && winner.optionId === opt.id && count > 0
          const voters = tally?.voterIds ?? []
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => onOptionClick(opt.id)}
              disabled={isClosed}
              className="nx-poll__opt"
              aria-pressed={checked}
              data-winner={isWinner || undefined}
            >
              <span aria-hidden className="nx-poll__bar"><span style={{ transform: `scaleX(${pct / 100})` }} /></span>
              <span aria-hidden className="nx-poll__mark" data-mode={poll.mode}>
                {checked && poll.mode === 'multi' && <ICheck />}
              </span>
              <span className="nx-poll__text">
                {opt.text}
                {isWinner && <span className="nx-poll__star" title={t('pollBubble.winningTitle')}>★</span>}
              </span>
              <span className="nx-poll__count">
                {voters.length > 0 && <VoterStack voterIds={voters} />}
                <b>{count}</b>
                {totalVotes > 0 && <span>· {pct}%</span>}
              </span>
            </button>
          )
        })}
      </div>

      <div className="nx-poll__foot">
        <span>
          {totalVotes === 0 ? t('pollBubble.noVotes') : (totalVotes === 1 ? t('pollBubble.nVotesOne', { n: totalVotes }) : t('pollBubble.nVotesOther', { n: totalVotes }))}
        </span>
        {!isClosed && myCurrentVotes.size > 0 && <span>· {t('pollBubble.youVoted')}</span>}
        {errorMsg && <span className="nx-poll__error" role="alert">· {errorMsg}</span>}
        {!isClosed && poll.mode === 'multi' && hasUnsavedDelta && (
          <span className="nx-poll__actions">
            <button type="button" className="nx-btn nx-btn--sm" onClick={onResetMulti} disabled={submitting}>{t('pollBubble.reset')}</button>
            <button type="button" className="nx-btn nx-btn--sm nx-btn--primary" onClick={onSubmitMulti} disabled={submitting}>
              {submitting ? t('pollBubble.saving') : t('pollBubble.submit')}
            </button>
          </span>
        )}
      </div>
    </div>
  )
}

function VoterStack({ voterIds }: { voterIds: string[] }) {
  const byId = useParticipants((s) => s.byId)
  const MAX = 3
  const shown = voterIds.slice(0, MAX)
  const extra = voterIds.length - shown.length
  return (
    <span className="nx-avatar-stack nx-poll__voters">
      {shown.map((id) => {
        const p = byId[id]
        if (!p) return <span key={id} className="nx-poll__voter" title={id} />
        return <span key={id} title={p.name}><Avatar p={p} size={16} /></span>
      })}
      {extra > 0 && <span className="nx-poll__voter nx-mono" title={`+${extra}`}>+{extra}</span>}
    </span>
  )
}
