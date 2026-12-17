import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { dueAgents, questionsWake, type Waiting } from '../askAgain.js'
import { pool } from '../db/pool.js'

after(async () => {
  await pool.end().catch(() => {})
  const { redis, sub } = await import('../redis.js')
  redis.disconnect()
  sub.disconnect()
})

const asked = (messageId: string, agentId: string, createdAt: string): Waiting => ({
  companyId: 'co',
  agentId,
  question: { messageId, conversationId: 'g-1', createdAt: new Date(createdAt), question: 'Q?', options: ['a', 'b'] },
})

test('the agent whose question has waited longest unseen comes first, with all its questions', () => {
  const waiting = [
    asked('m-1', 'old', '2026-12-01T00:00:00.000Z'),
    asked('m-2', 'new', '2026-12-02T00:00:00.000Z'),
    asked('m-3', 'old', '2026-12-03T00:00:00.000Z'),
  ]
  const due = dueAgents(waiting, new Set(['m-1']))
  assert.deepEqual(due.map((a) => a.agentId), ['new', 'old'])
  assert.deepEqual(due[1].questions.map((q) => q.messageId), ['m-1', 'm-3'])
})

test('an agent whose questions all came up recently is not due', () => {
  const waiting = [asked('m-1', 'quiet', '2026-12-01T00:00:00.000Z'), asked('m-2', 'quiet', '2026-12-02T00:00:00.000Z')]
  assert.deepEqual(dueAgents(waiting, new Set(['m-1', 'm-2'])), [])
})

test('the wake fits the 600-character line the daemon shows', () => {
  const wake = questionsWake('agent', 'direct-1', 999, new Date())
  assert.ok(`[calendar:due] ${wake.title} — ${wake.agentPrompt}`.length <= 600)
})
