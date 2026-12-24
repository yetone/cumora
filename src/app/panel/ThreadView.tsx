/**
 * One reply thread in the panel: the message it answers, its replies, and a
 * composer that answers the thread. Replies are fetched once, then merged
 * with the replies that arrive live through the room's store (any message
 * whose quotedMessageId is the root), and drawn the way the room draws its
 * rows. Every reply also shows in the room as a quoted reply.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, ws } from '@/api/client'
import { SystemRow } from '../rich/RichBody'
import { useT } from '@/lib/i18n'
import { useMe } from '@/stores/auth'
import { fromApi, newerAsk, useMessages } from '@/stores/messages'
import { useParticipants } from '@/stores/participants'
import type { Message, Participant } from '@/types'
import { answerReplies, isAnswer, type AnswerReplies } from '../chat/cardAnswers'
import { ChatScroller, type ChatScrollerHandle } from '../chat/ChatScroller'
import { Composer } from '../chat/Composer'
import { Bubble, FailureLine, Quote, WhisperLine, WorkRun } from '../chat/MessageList'
import { buildItems, createdAt, type Item } from '../chat/model'
import { Spinner, useCoarse } from '../ui/primitives'

const EMPTY: Message[] = []
/** The rows before the replies: the message the thread answers, then the
 *  replies' state (loading, failed, none, or how many). */
const LEAD_ROWS = 2

function Row({ it, byId, coarse, answers }: { it: Item; byId: Record<string, Participant>; coarse: boolean; answers: AnswerReplies }) {
  if (it.type === 'work') return <WorkRun item={it} author={byId[it.authorId]} />
  if (it.type === 'fail') return <FailureLine item={it} author={byId[it.authorId]} />
  if (it.type === 'line') {
    return it.msg.kind === 'whisper-link'
      ? <WhisperLine msg={it.msg} />
      : <div className="nx-line"><SystemRow msg={it.msg} /></div>
  }
  if (it.type === 'answer') return null
  return (
    <Bubble
      msg={it.msg}
      author={byId[it.msg.authorId]}
      mine={it.mine}
      pos={it.pos}
      stamp={it.stamp}
      fresh={false}
      at={it.at}
      coarse={coarse}
      inThread
      answer={answers.get(it.msg.id)}
    />
  )
}

export function ThreadView({ convoId, rootId, phone }: { convoId: string; rootId: string; phone: boolean }) {
  const t = useT()
  const me = useMe()
  const room = useMessages((s) => s.byConvo[convoId] ?? EMPTY)
  const byId = useParticipants((s) => s.byId)
  const coarse = useCoarse()
  const [fetched, setFetched] = useState<Message[] | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const list = useRef<ChatScrollerHandle>(null)

  useEffect(() => {
    let live = true
    setFetched(null)
    setFailed(false)
    api.getReplies(convoId, rootId)
      .then((rows) => { if (live) setFetched(rows.map(fromApi)) })
      .catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [convoId, rootId, attempt])

  useEffect(() => ws.on((e) => {
    if (e.type !== 'ask.updated' || e.conversationId !== convoId) return
    setFetched((rows) => {
      const at = rows?.findIndex((m) => m.id === e.messageId) ?? -1
      if (!rows || at < 0 || newerAsk(rows[at].ask, e.ask) === rows[at].ask) return rows
      const next = [...rows]
      next[at] = { ...rows[at], ask: e.ask }
      return next
    })
  }), [convoId])

  const root = room.find((m) => m.id === rootId)
  // Live rows win over fetched ones: they carry reactions and a send's pending
  // and failed states, matched by id or by the send's client id.
  const thread = useMemo(() => {
    const out = [...(fetched ?? [])]
    for (const m of room) {
      if (m.quotedMessageId !== rootId) continue
      const i = out.findIndex((x) => x.id === m.id || (!!x.clientId && x.clientId === m.clientId))
      if (i < 0) out.push(m)
      else {
        const ask = newerAsk(out[i].ask, m.ask)
        out[i] = ask === m.ask ? m : { ...m, ask }
      }
    }
    return out.sort((a, b) => createdAt(a).getTime() - createdAt(b).getTime())
  }, [fetched, room, rootId])
  const answers = useMemo(() => answerReplies([...room, ...thread]), [room, thread])
  const replies = useMemo(() => thread.filter((m) => !isAnswer(m)), [thread])
  // The thread says what each reply answers, so their quotes go.
  const items = useMemo(
    () => buildItems(replies.map((m) => ({ ...m, quoted: undefined, quotedMessageId: undefined })), me, (id) => !!byId[id]),
    [replies, me, byId],
  )
  const rootAuthor = root ? byId[root.authorId] : undefined
  const quoting = rootAuthor ? undefined : replies.find((m) => m.quoted)
  // Replies show once they have loaded, all at once.
  const shown = fetched === null || failed ? 0 : items.length
  const rowKey = useCallback((index: number) => (index === 0 ? 'root' : index === 1 ? 'state' : items[index - LEAD_ROWS].key), [items])

  const row = (index: number) => {
    if (index >= LEAD_ROWS) return <Row it={items[index - LEAD_ROWS]} byId={byId} coarse={coarse} answers={answers} />
    if (index === 0) {
      return root && rootAuthor ? (
        <div className="nx-thread__root">
          <Bubble
            msg={{ ...root, replyCount: 0 }}
            author={rootAuthor}
            mine={root.authorId === me}
            pos="single"
            stamp="turn"
            fresh={false}
            at={createdAt(root)}
            coarse={coarse}
            inThread
            answer={answers.get(root.id)}
          />
        </div>
      ) : (
        <div className="nx-thread__root nx-thread__lost">
          <p>{t('panel.rootNotLoaded')}</p>
          {quoting && <Quote msg={quoting} />}
        </div>
      )
    }
    if (fetched === null && !failed) return <div className="nx-center nx-thread__wait" aria-busy="true"><Spinner /></div>
    if (failed) {
      return (
        <div className="nx-empty" role="alert">
          <b>{t('panel.repliesFailed')}</b>
          <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={() => setAttempt((n) => n + 1)}>{t('chat.tryAgain')}</button>
        </div>
      )
    }
    if (items.length === 0) return <p className="nx-empty">{t('panel.noReplies')}</p>
    return <div className="nx-group-label">{t(replies.length === 1 ? 'msg.oneReply' : 'msg.replies', { n: replies.length })}</div>
  }

  return (
    <div className="nx-thread">
      <ChatScroller
        ref={list}
        className="nx-thread__list nx-scroll"
        count={LEAD_ROWS + shown}
        rowKey={rowKey}
        row={row}
        opensAt="start"
        // The message the thread answers keeps an answer typed into its card.
        keep={LEAD_ROWS}
        gap={4}
        inset={12}
      />
      <div className="nx-thread__composer">
        <Composer key={rootId} convoId={convoId} threadRootId={rootId} phone={phone} onSent={() => list.current?.toEnd()} />
      </div>
    </div>
  )
}
