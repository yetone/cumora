import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import type { Message, PublicAsk } from '../src/types.ts'
import {
  answerReplies, cardOf, isAnswer, NO_ANSWER_REPLIES, questionOf, roomPill, roomTalk, secretRefusal, unsentAnswer, waitingQuestion, type RoomTalk,
} from '../src/next/chat/cardAnswers.ts'
import { buildItems } from '../src/next/chat/model.ts'
import { MAX_ANSWER } from '../src/next/chat/limits.ts'

const minute = (n: number) => `2026-10-23T13:0${n}:00.000Z`
const msg = (id: string, authorId: string, n: number, over: Partial<Message> = {}) =>
  ({ id, conversationId: 'room', authorId, kind: 'text', body: '', at: '', createdAt: minute(n), ...over }) as Message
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
  quoted: { id: q.id, authorId: q.authorId, kind: 'text', body: q.body, sequence: 0, question: q.ask?.question ?? null, questionKind: q.ask?.kind ?? null },
  answersAsk: { questionId: q.id, kind: q.ask?.kind ?? 'choice' },
})
const answered = { by: 'u1', at: minute(9), option: 0, text: null, messageId: 'm-a9' }
const talk = (...quoted: string[]): RoomTalk => ({ quoted: new Set(quoted), heard: new Map() })
const here = () => true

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
  assert.equal(cardOf(q1, undefined), q1.ask, 'no answer loaded: the row\'s card as is')
  const picked = cardOf(q1, answerReplies([q1, answerTo('m-a3', q1, 'B')]).get(q1.id))
  assert.deepEqual(picked?.answer, { by: 'u1', at: minute(3), option: 1, text: null, messageId: 'm-a3' })
  const typed = cardOf(q1, answerReplies([q1, answerTo('m-a3', q1, 'b, but later')]).get(q1.id))
  assert.deepEqual(typed?.answer, { by: 'u1', at: minute(3), option: null, text: 'b, but later', messageId: 'm-a3' })
  const closed = question('m-q2', { answer: { ...answered, by: 'maya' }, rev: 1 })
  assert.equal(cardOf(closed, answerReplies([closed, answerTo('m-a3', closed, 'A')]).get(closed.id)), closed.ask, 'the row\'s answer wins')
  assert.equal(cardOf(msg('m-x4', 'u1', 4), undefined), undefined)
})

test('the transcript leaves out a secret\'s reply, and keeps a question\'s answer and an agent request\'s decision as answer lines', () => {
  const secret = question('m-s1', { kind: 'secret', options: [] })
  const request = question('m-r3', { kind: 'agent', options: [] })
  const choice = question('m-q5')
  const sent = answerTo('m-a2', secret, '🔑 Sent securely. @bot takes it with cumora secret take m-s1.')
  const room = [
    secret, sent,
    request, answerTo('m-a4', request, 'Approved: created @mira'),
    choice, answerTo('m-a6', choice, 'A'),
  ]
  const drawn = buildItems(room, 'u1', () => true, new Set(), isAnswer)
    .map((it) => `${it.type}:${it.type === 'msg' || it.type === 'answer' ? it.msg.id : ''}`)
  assert.deepEqual(drawn, ['msg:m-s1', 'msg:m-r3', 'answer:m-a4', 'msg:m-q5', 'answer:m-a6'])
  assert.equal(isAnswer(sent), true, 'so the thread and the reply count leave it out too')
  const replies = answerReplies(room)
  assert.equal(cardOf(request, replies.get(request.id))?.answer?.messageId, 'm-a4')
  assert.equal(cardOf(choice, replies.get(choice.id))?.answer?.messageId, 'm-a6')
})

test('a loaded secret reply closes its request as sent, with nothing of the reply\'s text on the card', () => {
  const secret = question('m-s1', { kind: 'secret', options: [] })
  assert.equal(cardOf(secret, undefined), secret.ask, 'nothing sent yet: the open card')
  const sent = answerTo('m-a3', secret, '🔑 Sent securely. @bot takes it with cumora secret take m-s1.')
  assert.deepEqual(cardOf(secret, answerReplies([secret, sent]).get(secret.id))?.answer, { by: 'u1', at: minute(3), option: null, text: null, messageId: 'm-a3' })
})

test('a secret\'s reply between two failures of one agent ends no failure line, as a hidden wake does not', () => {
  const failure = (id: string, n: number) => msg(id, 'bot', n, {
    kind: 'system',
    body: JSON.stringify({ kind: 'notice', noticeKind: 'byoa_engine_failed', text: 'Codex could not run on local codex: rate_limit\nCheck the login.' }),
  })
  const secret = question('m-s1', { kind: 'secret', options: [] })
  const around = buildItems([failure('m-f1', 1), answerTo('m-a2', secret, '🔑 Sent securely.'), failure('m-f3', 3)], 'u1', () => true, new Set(), isAnswer)
  assert.deepEqual(around.map((it) => [it.type, it.type === 'fail' ? it.msgs.length : 0]), [['fail', 2]])
})

test('every refusal of a sent secret has its own line, and an unknown or missing code the generic one', () => {
  const codes = ['wrong_kind', 'empty', 'too_long', 'not_found', 'agent_left', 'secrets_disabled'] as const
  const keys = codes.map(secretRefusal)
  assert.equal(new Set(keys).size, codes.length)
  assert.ok(!keys.includes('ask.failed'))
  assert.equal(secretRefusal('agent_left'), 'secret.left')
  for (const code of [undefined, null, 'brand_new', 'toString', 'decided', 42]) assert.equal(secretRefusal(code), 'ask.failed', String(code))
})

test('a loaded decision closes an agent request whose own copy is still open', () => {
  const request = question('m-r1', { kind: 'agent', options: [] })
  const decision = (body: string) => cardOf(request, answerTo('m-a3', request, body))?.answer
  assert.deepEqual(decision('Approved: name, style changed for @iris'), { by: 'u1', at: minute(3), option: 0, text: 'Approved: name, style changed for @iris', messageId: 'm-a3' })
  assert.deepEqual(decision('Rejected.'), { by: 'u1', at: minute(3), option: 1, text: null, messageId: 'm-a3' })
  assert.deepEqual(decision('Rejected. Not now,\nmaybe next week'), { by: 'u1', at: minute(3), option: 1, text: 'Not now,\nmaybe next week', messageId: 'm-a3' })
})

test('a request rejected while an approval applied keeps the reply that closed it', () => {
  const request = question('m-r1', { kind: 'agent', options: [] })
  const rejected = answerTo('m-a3', request, 'Rejected.')
  const applied = { ...answerTo('m-a5', request, 'Approved: created @herald'), authorId: 'maya' }
  assert.equal(answerReplies([request, rejected, applied]).get(request.id), rejected)
  assert.equal(cardOf(request, answerReplies([request, rejected, applied]).get(request.id))?.answer?.option, 1)
})

test('a quote of the question or of its reply finds the question, never a secret or agent card', () => {
  const q1 = question('m-q1')
  const a3 = answerTo('m-a3', q1, 'A')
  const secret = question('m-s2', { kind: 'secret', options: [] })
  const a4 = answerTo('m-a4', secret, '🔑 Sent securely.')
  const request = question('m-r6', { kind: 'agent', options: [] })
  const a7 = answerTo('m-a7', request, 'Rejected.')
  const room = [q1, secret, a3, a4, request, a7]
  const quote = (m: Message, question: string | null, questionKind: PublicAsk['kind'] | null = question ? 'choice' : null) =>
    ({ id: m.id, authorId: m.authorId, kind: m.kind, body: m.body, sequence: 0, question, questionKind })
  assert.deepEqual(questionOf(room, quote(q1, 'm-q1?')), { messageId: 'm-q1', question: 'm-q1?' })
  assert.deepEqual(questionOf(room, quote(a3, 'm-q1?')), { messageId: 'm-q1', question: 'm-q1?' }, 'the reply names its question')
  assert.deepEqual(questionOf([a3], quote(a3, 'm-q1?')), { messageId: 'm-q1', question: 'm-q1?' }, 'the question is not loaded: the quote says it')
  assert.equal(questionOf(room, quote(secret, 'm-s2?', 'secret')), undefined)
  assert.equal(questionOf(room, quote(a4, 'm-s2?', 'secret')), undefined)
  assert.equal(questionOf(room, quote(request, 'm-r6?', 'agent')), undefined)
  assert.equal(questionOf(room, quote(a7, 'm-r6?', 'agent')), undefined)
  assert.equal(questionOf(room, quote(msg('m-p5', 'bot', 5, { body: 'plain' }), null)), undefined)
  assert.equal(questionOf(room, undefined), undefined)
  const unloaded = msg('m-old', 'bot', 0, { body: 'Ship it?' })
  assert.deepEqual(questionOf(room, quote(unloaded, 'Ship it?')), { messageId: 'm-old', question: 'Ship it?' })
  assert.equal(questionOf(room, quote(unloaded, null)), undefined)
  assert.equal(questionOf(room, quote(unloaded, 'Create the agent Herald?', 'agent')), undefined, 'an unloaded agent request')
  assert.equal(questionOf(room, quote(unloaded, 'Your API key?', 'secret')), undefined, 'an unloaded secret request')
})

test('the room waits on its newest open question, not on a secret or a question answered by a quoting reply', () => {
  const older = question('m-q1')
  const newer = question('m-q2')
  assert.equal(waitingQuestion([older, newer, question('m-s3', { kind: 'secret', options: [] })], talk(), here), newer.ask)
  const theirs = question('m-q5', { agentId: 'other' })
  assert.equal(waitingQuestion([newer, theirs], talk(), here), theirs.ask, 'of two agents waiting, the newer question holds the pill')
  assert.equal(waitingQuestion([theirs, newer], talk(), here), theirs.ask, 'by time, not by place in the list')
  assert.equal(waitingQuestion([newer], talk('m-q2'), here), undefined, 'a person quoted it')
  assert.equal(waitingQuestion([older, question('m-q2', { answer: answered })], talk('m-q1'), here), undefined)
  const room = [newer, answerTo('m-a3', newer, 'A')]
  assert.equal(waitingQuestion(room, roomTalk(room, (id) => id === 'u1'), here), undefined, 'its answer is loaded while its own copy is open')
})

test('a dismissed question gets no pill, and its agent\'s older open question does not get it back', () => {
  const dismissed = question('m-q2', { dismissed: { by: 'u1', at: minute(9), reason: null } })
  assert.equal(waitingQuestion([question('m-q1'), dismissed], talk(), here), undefined)
  const theirs = question('m-q1', { agentId: 'other' })
  assert.equal(waitingQuestion([theirs, dismissed], talk(), here), theirs.ask, 'another agent\'s open question keeps its pill')
})

test('an agent that left the room or departed holds no pill, and its questions do not hide another agent\'s', () => {
  const gone = question('m-q3', { agentId: 'gone' })
  const stays = question('m-q1')
  const present = (agentId: string) => agentId !== 'gone'
  assert.equal(waitingQuestion([gone], talk(), present), undefined)
  assert.equal(waitingQuestion([stays, gone], talk(), present), stays.ask, 'the newer question is the gone agent\'s')
})

test('an agent that asked again is past its older open question, which another agent asking does not change', () => {
  const skipped = question('m-q1')
  assert.equal(waitingQuestion([skipped, question('m-q2', { answer: answered })], talk(), here), undefined, 'the room talked past m-q1')
  assert.equal(waitingQuestion([skipped, question('m-q2')], talk('m-q2'), here), undefined, 'a person quoted the newer one')
  assert.equal(waitingQuestion([skipped, question('m-q2', { answer: answered, agentId: 'other' })], talk(), here), skipped.ask, 'another agent asked m-q2')
})

test('an agent that spoke after a person wrote past its question no longer waits on it', () => {
  const asked = question('m-q2')
  const said = (authorId: string, n: number, over: Partial<Message> = {}) => msg(`m-${authorId}-${n}`, authorId, n, over)
  const waits = (...room: Message[]) => waitingQuestion(room, roomTalk(room, (id) => id === 'u1'), here)
  assert.equal(waits(said('u1', 1), asked, said('u1', 3), said('bot', 4)), undefined, 'answered in their own words, and the bot went on')
  assert.equal(waits(asked, said('u1', 3, { quotedMessageId: 'm-q2' })), undefined, 'a person quoted it')
  assert.equal(waits(said('u1', 1), asked, said('u1', 3)), asked.ask, 'the bot has not spoken since')
  assert.equal(waits(said('u1', 1), asked, said('bot', 3)), asked.ask, 'the bot spoke again with no one writing')
  assert.equal(waits(asked, said('u1', 3), said('other', 4)), asked.ask, 'another agent answered the person')
  assert.equal(waits(asked, said('u1', 3), said('bot', 4, { kind: 'tool' })), asked.ask, 'a work row of the turn that asked')
  assert.equal(waits(asked, said('u1', 3), said('bot', 4, { kind: 'system' })), asked.ask, 'a runtime notice under the bot')
  assert.equal(waits(asked, said('u1', 3, { kind: 'system' }), said('bot', 4)), asked.ask, 'a membership line under the person')
})

test('with no waiting question to show, the pill points at the oldest open card the red count holds', () => {
  const said = (authorId: string, n: number, over: Partial<Message> = {}) => msg(`m-${authorId}-${n}`, authorId, n, over)
  const pill = (room: Message[], open: number, first?: string) =>
    roomPill(waitingQuestion(room, roomTalk(room, (id) => id === 'u1'), here)?.messageId ?? null, open, first)
  const asked = question('m-q1')
  const quoting = said('u1', 3, { quotedMessageId: 'm-q1' })
  assert.deepEqual(pill([said('u1', 5), said('bot', 6)], 1, 'm-q1'), { messageId: 'm-q1', open: 1 }, 'the only open card is not loaded')
  assert.deepEqual(pill([asked, quoting], 1, 'm-q1'), { messageId: 'm-q1', open: 1 }, 'a person quoted it')
  assert.deepEqual(pill([asked, said('u1', 3), said('bot', 4)], 1, 'm-q1'), { messageId: 'm-q1', open: 1 }, 'the agent spoke past it')
  assert.deepEqual(pill([question('m-r2', { kind: 'agent', options: [] })], 1, 'm-r2'), { messageId: 'm-r2', open: 1 }, 'an agent request never waits')
  assert.deepEqual(pill([asked, quoting, question('m-q4')], 2, 'm-q1'), { messageId: 'm-q4', open: null }, 'a waiting question wins')
  assert.equal(pill([asked, quoting], 0, undefined), null, 'nothing open')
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
