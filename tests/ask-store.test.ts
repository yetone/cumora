import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { compileFunction } from 'node:vm'
import ts from 'typescript'
import { create } from 'zustand'
import type { ApiMessage, AskOutcome, WsEvent } from '../src/api/client'
import { applyReplyCountDelta } from '../src/lib/replyCount'
import { attachmentsFromMessage, apiAttachmentsFromMessage } from '../src/lib/messageAttachments'
import type { AskPick, PublicAsk } from '../src/types'
import { answerReplies, cardOf, roomTalk, waitingQuestion } from '../src/next/chat/cardAnswers'

const source = readFileSync(new URL('../src/stores/messages.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
})
const loadStore = compileFunction(outputText, ['require', 'exports', 'console'])

const card = (over: Partial<PublicAsk> = {}): PublicAsk => ({
  messageId: 'm-2', conversationId: 'chat', agentId: 'bot', kind: 'choice', question: 'Ship it?',
  options: ['Yes', 'No'], createdAt: '2026-12-18T10:02:00.000Z', answer: null, dismissed: null, takenAt: null, rev: 0, ...over,
})
const answered = card({ rev: 1, answer: { by: 'maya', at: '2026-12-18T10:05:00.000Z', option: 0, text: null, messageId: 'm-9' } })

function row(sequence: number, over: Partial<ApiMessage> = {}): ApiMessage {
  return {
    id: `m-${sequence}`, conversationId: 'chat', authorId: 'user', kind: 'text', body: String(sequence),
    at: '12:00', createdAt: new Date(Date.UTC(2026, 11, 18, 10) + sequence * 60_000).toISOString(), sequence, ...over,
  }
}
const question = (ask: PublicAsk = card()) => row(2, { authorId: 'bot', body: 'Ship it?', ask })
const reply = row(9, {
  authorId: 'maya', body: 'Yes', quotedMessageId: 'm-2',
  quoted: { id: 'm-2', authorId: 'bot', kind: 'text', body: 'Ship it?', sequence: 2, question: 'Ship it?' },
  answersAsk: { questionId: 'm-2', kind: 'choice' },
})
const updated = (ask: PublicAsk): WsEvent => ({
  type: 'ask.updated', conversationId: ask.conversationId, messageId: ask.messageId, ask, open: { members: 0, deciders: 0 },
})
const arrived = (message: ApiMessage): WsEvent => ({ type: 'message.new', conversationId: 'chat', message })

function setup(server: ApiMessage[] = [], outcomes: { answer?: AskOutcome; dismiss?: AskOutcome; approve?: AskOutcome; reject?: AskOutcome; secret?: AskOutcome } = {}) {
  const calls: Array<[string, string, (AskPick | string)?]> = []
  const api = {
    async getMessages(_id: string, options: { before?: number; limit?: number }) {
      return server.filter((m) => options.before === undefined || m.sequence < options.before).slice(-(options.limit ?? 80))
    },
    async answerAsk(id: string, pick: AskPick) { calls.push(['answer', id, pick]); return outcomes.answer },
    async dismissAsk(id: string) { calls.push(['dismiss', id]); return outcomes.dismiss },
    async approveAsk(id: string) { calls.push(['approve', id]); return outcomes.approve },
    async rejectAsk(id: string, reason: string) { calls.push(['reject', id, reason]); return outcomes.reject },
    async sendSecret(id: string, value: string) { calls.push(['secret', id, value]); return outcomes.secret },
  }
  const dependencies: Record<string, unknown> = {
    zustand: { create },
    '@/api/client': { api },
    '@/lib/replyCount': { applyReplyCountDelta },
    '@/lib/messageAttachments': { attachmentsFromMessage, apiAttachmentsFromMessage },
    '@/stores/auth': { getMeId: () => 'user' },
    '@/next/router': { selectedRoom: () => 'chat', dropRoom: () => {} },
  }
  const exports = {} as typeof import('../src/stores/messages')
  loadStore((name: string) => {
    assert.ok(name in dependencies, `Unexpected store dependency: ${name}`)
    return dependencies[name]
  }, exports, { ...console, warn() {} })
  const store = exports.useMessages
  const hold = (...rows: ApiMessage[]) => store.setState({ byConvo: { chat: rows.map(exports.fromApi) } })
  const askOf = (id: string) => store.getState().byConvo.chat?.find((m) => m.id === id)?.ask
  return { store, exports, calls, hold, askOf }
}

describe('a question card on its row', () => {
  it('stays answered when a page read before the answer committed lands after its event', async () => {
    const { store, hold, askOf } = setup([row(1), question(), row(3)])
    hold(row(1), question())
    store.getState().applyEvent(updated(answered))
    await store.getState().reloadConversation('chat')
    assert.deepEqual(askOf('m-2'), answered)
  })

  it('takes the newer card from a page', async () => {
    const { store, hold, askOf } = setup([row(1), question(answered)])
    hold(row(1), question())
    await store.getState().reloadConversation('chat')
    assert.deepEqual(askOf('m-2'), answered)
  })

  it('keeps the newer card when a late message.new repeats the question', () => {
    const { store, hold, askOf } = setup()
    hold(row(1), question(answered))
    store.getState().applyEvent(arrived(question()))
    assert.deepEqual(askOf('m-2'), answered)
  })

  it('drops an ask.updated for a row that is not loaded', () => {
    const { store, hold } = setup()
    hold(row(1))
    const before = store.getState().byConvo
    store.getState().applyEvent(updated(answered))
    store.getState().applyEvent(updated(card({ conversationId: 'elsewhere' })))
    assert.equal(store.getState().byConvo, before)
  })

  it('ignores a copy with a lower or equal rev, and keeps the row as it was', () => {
    const { store, hold } = setup()
    const dismissed = card({ rev: 2, dismissed: { by: 'maya', at: '2026-12-18T10:06:00.000Z', reason: null } })
    hold(question(dismissed))
    const before = store.getState().byConvo
    store.getState().applyEvent(updated(answered))
    store.getState().applyEvent(updated({ ...dismissed }))
    assert.equal(store.getState().byConvo, before)
  })

  it('ends the same whichever of an answer\'s two events comes first', () => {
    const first = setup()
    first.hold(row(1), question())
    first.store.getState().applyEvent(updated(answered))
    first.store.getState().applyEvent(arrived(reply))
    const second = setup()
    second.hold(row(1), question())
    second.store.getState().applyEvent(arrived(reply))
    second.store.getState().applyEvent(updated(answered))
    const room = first.store.getState().byConvo.chat
    assert.deepEqual(room, second.store.getState().byConvo.chat)
    assert.deepEqual(room.map((m) => m.id), ['m-1', 'm-2', 'm-9'])
    assert.deepEqual(room[1].ask, answered)
    assert.equal(room[1].replyCount, 1)
    assert.deepEqual(room[2].answersAsk, { questionId: 'm-2', kind: 'choice' })
    assert.equal(room[2].quoted?.question, 'Ship it?')
  })

  it('puts the card from a 200 answer on its row', async () => {
    const { exports, calls, hold, askOf } = setup([], { answer: { ask: answered, lost: false } })
    hold(question())
    assert.deepEqual(await exports.answerAsk('m-2', { option: 0 }), { ask: answered, lost: false })
    assert.deepEqual(calls, [['answer', 'm-2', { option: 0 }]])
    assert.deepEqual(askOf('m-2'), answered)
  })

  it('puts the card from a 409 on its row, and says the race was lost', async () => {
    const theirs = card({ rev: 1, dismissed: { by: 'maya', at: '2026-12-18T10:06:00.000Z', reason: null } })
    const { exports, hold, askOf } = setup([], { dismiss: { ask: theirs, lost: true } })
    hold(question())
    assert.equal((await exports.dismissAsk('m-2')).lost, true)
    assert.deepEqual(askOf('m-2'), theirs)
  })

  it('keeps a newer card that came through the socket before the response', async () => {
    const later = card({ ...answered, rev: 2, dismissed: { by: 'maya', at: '2026-12-18T10:06:00.000Z', reason: null } })
    const { store, exports, hold, askOf } = setup([], { answer: { ask: answered, lost: true } })
    hold(question())
    store.getState().applyEvent(updated(later))
    await exports.answerAsk('m-2', { text: 'yes' })
    assert.deepEqual(askOf('m-2'), later)
  })

  it('puts an agent request\'s decision on its row, from a 200 and from a 409 that lost', async () => {
    const request = card({ kind: 'agent', question: 'Create the agent Herald?', options: [] })
    const approved = { ...request, rev: 2, answer: { by: 'user', at: '2026-12-18T10:05:00.000Z', option: 0, text: 'Approved: created @herald', messageId: 'm-9' } }
    const rejected = { ...request, rev: 2, answer: { by: 'maya', at: '2026-12-18T10:04:00.000Z', option: 1, text: null, messageId: 'm-8' } }
    const mine = setup([], { approve: { ask: approved, lost: false } })
    mine.hold(question(request))
    await mine.exports.approveAsk('m-2')
    assert.deepEqual(mine.askOf('m-2'), approved)
    const theirs = setup([], { reject: { ask: rejected, lost: true, refusal: { code: 'decided', fields: [] } } })
    theirs.hold(question(request))
    assert.equal((await theirs.exports.rejectAsk('m-2', 'Not now')).refusal?.code, 'decided')
    assert.deepEqual(theirs.calls, [['reject', 'm-2', 'Not now']])
    assert.deepEqual(theirs.askOf('m-2'), rejected)
  })

  it('puts the open card from a refused approval on its row', async () => {
    const request = card({ kind: 'agent', question: 'Rename Iris?', options: [] })
    const current = { ...request, rev: 3 }
    const { exports, hold, askOf } = setup([], { approve: { ask: current, lost: false, refusal: { code: 'changed', fields: ['name'] } } })
    hold(question(request))
    const outcome = await exports.approveAsk('m-2')
    assert.deepEqual([outcome.lost, outcome.refusal], [false, { code: 'changed', fields: ['name'] }])
    assert.deepEqual(askOf('m-2'), current)
  })

  it('puts a sent secret card on its row from a 200 and from a 409 that lost, and keeps no trace of the value', async () => {
    const request = card({ kind: 'secret', question: 'Your Stripe test key?', options: [] })
    const sent = (by: string) => ({ ...request, rev: 1, answer: { by, at: '2026-12-18T10:05:00.000Z', option: null, text: null, messageId: 'm-9' } })
    const mine = setup([], { secret: { ask: sent('user'), lost: false } })
    mine.hold(question(request))
    assert.deepEqual(await mine.exports.sendSecret('m-2', 'sk_test_canary_1'), { ask: sent('user'), lost: false })
    assert.deepEqual(mine.calls, [['secret', 'm-2', 'sk_test_canary_1']])
    assert.deepEqual(mine.askOf('m-2'), sent('user'))
    assert.ok(!JSON.stringify(mine.store.getState(), (_k, v) => (v instanceof Set ? [...v] : v)).includes('canary'))
    const theirs = setup([], { secret: { ask: sent('maya'), lost: true, refusal: { code: 'decided', fields: [] } } })
    theirs.hold(question(request))
    assert.equal((await theirs.exports.sendSecret('m-2', 'sk_test_canary_2')).lost, true)
    assert.deepEqual(theirs.askOf('m-2'), sent('maya'))
    assert.ok(!JSON.stringify(theirs.store.getState(), (_k, v) => (v instanceof Set ? [...v] : v)).includes('canary'))
  })

  it('closes a card on a page the reconnect did not refetch once its answer is loaded', async () => {
    const answer = row(90, { ...reply, id: 'm-90', sequence: 90 })
    const server = Array.from({ length: 100 }, (_, i) => i + 1)
      .map((n) => n === 2 ? question(answered) : n === 90 ? answer : row(n))
    const { store, hold, askOf } = setup(server)
    hold(...server.slice(0, 80).map((m) => m.id === 'm-2' ? question() : m))
    await store.getState().reloadConversation('chat')
    const room = store.getState().byConvo.chat
    assert.equal(room.length, 100)
    assert.deepEqual(askOf('m-2'), card(), 'the gap fill brought the answer, not the question\'s page')
    const shown = cardOf(room[1], answerReplies(room).get(room[1].id))
    assert.deepEqual(shown?.answer, { by: 'maya', at: answer.createdAt, option: 0, text: null, messageId: 'm-90' })
    assert.equal(waitingQuestion(room, roomTalk(room, (id) => id !== 'bot'), () => true), undefined)
  })
})
