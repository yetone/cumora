/**
 * Question cards in the transcript (src/next/chat/cardAnswers.ts), read from
 * message rows: `ask` on the question, `answersAsk` on the reply. The
 * mistakes worth catching: a plain reply quoting a question taken for its
 * answer, the cards redrawn for a change that left the answers alone, a card
 * left open while its answer is loaded, a secret or agent card or its reply
 * drawn as a question's, a quote of the question or of its reply missing the
 * question, and the waiting pill showing for a secret request, for a
 * question someone dismissed, for a question a person already answered by
 * quoting it or its agent asked past, for one a person answered in their own
 * words that its agent went on from (work rows and system lines are nobody
 * talking), or for a question older than another agent's open one.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { Message, PublicAsk } from '../src/types.ts'
import {
  answerReplies, cardOf, isAnswer, NO_ANSWER_REPLIES, questionOf, roomTalk, unsentAnswer, waitingQuestion, type RoomTalk,
} from '../src/next/chat/cardAnswers.ts'
import { buildItems } from '../src/next/chat/model.ts'
import { MAX_ANSWER } from '../src/next/chat/limits.ts'

const minute = (n: number) => `2026-10-23T13:0${n}:00.000Z`
const msg = (id: string, authorId: string, n: number, over: Partial<Message> = {}) =>
  ({ id, conversationId: 'room', authorId, kind: 'text', body: '', at: '', createdAt: minute(n), ...over }) as Message
/** A question message; its minute is the id's last digit, so a higher digit is newer. */
const question = (id: string, over: Partial<PublicAsk> = {}): Message => {
  const ask: PublicAsk = {
    messageId: id, conversationId: 'room', agentId: 'bot', kind: 'choice', question: `${id}?`, options: ['A', 'B'],
    createdAt: minute(Number(id.slice(-1))), answer: null, dismissed: null, takenAt: null, rev: 0, ...over,
  }
  return msg(id, ask.agentId, Number(id.slice(-1)), { body: ask.question, ask })
}
const answerTo = (id: string, q: Message, body: string): Message => msg(id, 'u1', Number(id.slice(-1)), {
  body,
  quotedMessageId: q.id,
  quoted: { id: q.id, authorId: q.authorId, kind: 'text', body: q.body, sequence: 0, question: q.ask?.question ?? null },
  answersAsk: { questionId: q.id, kind: q.ask?.kind ?? 'choice' },
})
const answered = { by: 'u1', at: minute(9), option: 0, text: null, messageId: 'm-a9' }
/** What people said: the messages they quoted, and no agent spoke after them. */
const talk = (...quoted: string[]): RoomTalk => ({ quoted: new Set(quoted), heard: new Map() })

test('the reply that answered a card is known by its answersAsk, and the index stays while nothing changes', () => {
  const q1 = question('m-q1')
  const a3 = answerTo('m-a3', q1, 'A')
  const first = answerReplies([q1, a3])
  assert.equal(first.get('m-q1'), a3)
  assert.equal(isAnswer(a3), true)
  assert.equal(isAnswer(msg('m-x4', 'u1', 4, { quotedMessageId: 'm-q1' })), false, 'a plain reply quoting the question')
  assert.equal(answerReplies([q1, { ...a3, reactions: [{ emoji: '👍', count: 1 }] }], first), first, 'a change that keeps the replies keeps the index')
  const q2 = question('m-q2')
  assert.notEqual(answerReplies([q1, a3, q2, answerTo('m-a5', q2, 'B')], first), first, 'a new answer joins the index')
  assert.equal(answerReplies([q1], NO_ANSWER_REPLIES), NO_ANSWER_REPLIES)
})

test('a loaded answer closes its card while the row\'s own copy is still open', () => {
  const q1 = question('m-q1')
  assert.equal(cardOf(q1, NO_ANSWER_REPLIES), q1.ask, 'no answer loaded: the row\'s card as is')
  const picked = cardOf(q1, answerReplies([q1, answerTo('m-a3', q1, 'B')]))
  assert.deepEqual(picked?.answer, { by: 'u1', at: minute(3), option: 1, text: null, messageId: 'm-a3' })
  const typed = cardOf(q1, answerReplies([q1, answerTo('m-a3', q1, 'b, but later')]))
  assert.deepEqual(typed?.answer, { by: 'u1', at: minute(3), option: null, text: 'b, but later', messageId: 'm-a3' })
  const closed = question('m-q2', { answer: { ...answered, by: 'maya' }, rev: 1 })
  assert.equal(cardOf(closed, answerReplies([closed, answerTo('m-a3', closed, 'A')])), closed.ask, 'the row\'s answer wins')
  assert.equal(cardOf(msg('m-x4', 'u1', 4), NO_ANSWER_REPLIES), undefined)
})

test('a secret or agent card and its reply are plain messages; a question\'s reply is an answer line', () => {
  const secret = question('m-s1', { kind: 'secret', options: [] })
  const request = question('m-r3', { kind: 'agent', options: [] })
  const choice = question('m-q5')
  const room = [
    secret, answerTo('m-a2', secret, '🔑 Sent securely.'),
    request, answerTo('m-a4', request, 'Approved: created @mira'),
    choice, answerTo('m-a6', choice, 'A'),
  ]
  const drawn = buildItems(room, 'u1', () => true, new Set(), isAnswer)
    .map((it) => `${it.type}:${it.type === 'msg' || it.type === 'answer' ? it.msg.id : ''}`)
  assert.deepEqual(drawn, ['msg:m-s1', 'msg:m-a2', 'msg:m-r3', 'msg:m-a4', 'msg:m-q5', 'answer:m-a6'])
  const replies = answerReplies(room)
  assert.equal(cardOf(secret, replies), undefined)
  assert.equal(cardOf(request, replies), undefined)
  assert.equal(cardOf(choice, replies)?.answer?.messageId, 'm-a6')
})

test('a quote of the question or of its reply finds the question, never a secret or agent card', () => {
  const q1 = question('m-q1')
  const a3 = answerTo('m-a3', q1, 'A')
  const secret = question('m-s2', { kind: 'secret', options: [] })
  const a4 = answerTo('m-a4', secret, '🔑 Sent securely.')
  const room = [q1, secret, a3, a4]
  /** A quote as the server builds it: `question` is what the quoted message asks or answers. */
  const quote = (m: Message, question: string | null) =>
    ({ id: m.id, authorId: m.authorId, kind: m.kind, body: m.body, sequence: 0, question })
  assert.deepEqual(questionOf(room, quote(q1, 'm-q1?')), { messageId: 'm-q1', question: 'm-q1?' })
  assert.deepEqual(questionOf(room, quote(a3, 'm-q1?')), { messageId: 'm-q1', question: 'm-q1?' }, 'the reply names its question')
  assert.deepEqual(questionOf([a3], quote(a3, 'm-q1?')), { messageId: 'm-q1', question: 'm-q1?' }, 'the question is not loaded: the quote says it')
  assert.equal(questionOf(room, quote(secret, 'm-s2?')), undefined)
  assert.equal(questionOf(room, quote(a4, 'm-s2?')), undefined)
  assert.equal(questionOf(room, quote(msg('m-p5', 'bot', 5, { body: 'plain' }), null)), undefined)
  assert.equal(questionOf(room, undefined), undefined)
  const unloaded = msg('m-old', 'bot', 0, { body: 'Ship it?' })
  assert.deepEqual(questionOf(room, quote(unloaded, 'Ship it?')), { messageId: 'm-old', question: 'Ship it?' })
  assert.equal(questionOf(room, quote(unloaded, null)), undefined)
})

test('the room waits on its newest open question, not on a secret or a question answered by a quoting reply', () => {
  const older = question('m-q1')
  const newer = question('m-q2')
  assert.equal(waitingQuestion([older, newer, question('m-s3', { kind: 'secret', options: [] })], talk()), newer.ask)
  const theirs = question('m-q5', { agentId: 'other' })
  assert.equal(waitingQuestion([newer, theirs], talk()), theirs.ask, 'of two agents waiting, the newer question holds the pill')
  assert.equal(waitingQuestion([theirs, newer], talk()), theirs.ask, 'by time, not by place in the list')
  assert.equal(waitingQuestion([newer], talk('m-q2')), undefined, 'a person quoted it')
  assert.equal(waitingQuestion([older, question('m-q2', { answer: answered })], talk('m-q1')), undefined)
  const room = [newer, answerTo('m-a3', newer, 'A')]
  assert.equal(waitingQuestion(room, roomTalk(room, (id) => id === 'u1')), undefined, 'its answer is loaded while its own copy is open')
})

test('a dismissed question gets no pill, and its agent\'s older open question does not get it back', () => {
  const dismissed = question('m-q2', { dismissed: { by: 'u1', at: minute(9), reason: null } })
  assert.equal(waitingQuestion([question('m-q1'), dismissed], talk()), undefined)
  const theirs = question('m-q1', { agentId: 'other' })
  assert.equal(waitingQuestion([theirs, dismissed], talk()), theirs.ask, 'another agent\'s open question keeps its pill')
})

test('an agent that asked again is past its older open question, which another agent asking does not change', () => {
  const skipped = question('m-q1')
  assert.equal(waitingQuestion([skipped, question('m-q2', { answer: answered })], talk()), undefined, 'the room talked past m-q1')
  assert.equal(waitingQuestion([skipped, question('m-q2')], talk('m-q2')), undefined, 'a person quoted the newer one')
  assert.equal(waitingQuestion([skipped, question('m-q2', { answer: answered, agentId: 'other' })], talk()), skipped.ask, 'another agent asked m-q2')
})

test('an agent that spoke after a person wrote past its question no longer waits on it', () => {
  // u1 is the person; the bot asks m-q2 at minute 2.
  const asked = question('m-q2')
  const said = (authorId: string, n: number, over: Partial<Message> = {}) => msg(`m-${authorId}-${n}`, authorId, n, over)
  const waits = (...room: Message[]) => waitingQuestion(room, roomTalk(room, (id) => id === 'u1'))
  assert.equal(waits(said('u1', 1), asked, said('u1', 3), said('bot', 4)), undefined, 'answered in their own words, and the bot went on')
  assert.equal(waits(asked, said('u1', 3, { quotedMessageId: 'm-q2' })), undefined, 'a person quoted it')
  assert.equal(waits(said('u1', 1), asked, said('u1', 3)), asked.ask, 'the bot has not spoken since')
  assert.equal(waits(said('u1', 1), asked, said('bot', 3)), asked.ask, 'the bot spoke again with no one writing')
  assert.equal(waits(asked, said('u1', 3), said('other', 4)), asked.ask, 'another agent answered the person')
  assert.equal(waits(asked, said('u1', 3), said('bot', 4, { kind: 'tool' })), asked.ask, 'a work row of the turn that asked')
  assert.equal(waits(asked, said('u1', 3), said('bot', 4, { kind: 'system' })), asked.ask, 'a runtime notice under the bot')
  assert.equal(waits(asked, said('u1', 3, { kind: 'system' }), said('bot', 4)), asked.ask, 'a membership line under the person')
})

test('someone else answering first keeps what I tried or typed, and my own answer never counts as unsent', () => {
  assert.equal(unsentAnswer('me', 'me', 'A', 'still typing'), null, 'a retry after a lost response finds my own answer')
  assert.equal(unsentAnswer('maya', 'me', 'A', 'still typing'), 'A', 'the try that lost the race')
  assert.equal(unsentAnswer('maya', 'me', null, '  half a thought \n'), 'half a thought')
  assert.equal(unsentAnswer('maya', 'me', null, ' '), null)
})

test('the card\'s answer limit is the server\'s', () => {
  const server = readFileSync(new URL('../server/src/asks.ts', import.meta.url), 'utf8')
  assert.match(server, new RegExp(`export const MAX_ANSWER = ${MAX_ANSWER}\\n`))
})
