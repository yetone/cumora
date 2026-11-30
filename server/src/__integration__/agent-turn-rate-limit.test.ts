import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { after, before, test } from 'node:test'
import { consumeAgentTurnToken } from '../agents/scheduler.js'
import { redis, sub } from '../redis.js'

before(async () => {
  if (redis.status !== 'ready') await once(redis, 'ready')
}, { timeout: 5_000 })

after(() => {
  redis.disconnect()
  sub.disconnect()
})

test('a turn counter without an expiry starts a new window', async (t) => {
  const agentId = randomUUID()
  const key = `cumora:turn-rate:${agentId}`
  t.after(async () => { await redis.del(key) })
  await redis.set(key, 492)

  assert.equal(await consumeAgentTurnToken(agentId), true)
  assert.equal(await redis.get(key), '1')
  const ttl = await redis.ttl(key)
  assert.ok(ttl > 0 && ttl <= 60)
})

test('concurrent turns share the current limit and preserve its expiry', async (t) => {
  const agentId = randomUUID()
  const key = `cumora:turn-rate:${agentId}`
  t.after(async () => { await redis.del(key) })
  await redis.set(key, 1, 'EX', 20)

  const results = await Promise.all(Array.from({ length: 30 }, () => consumeAgentTurnToken(agentId)))
  assert.equal(results.filter(Boolean).length, 29)
  assert.equal(await redis.get(key), '31')
  const ttl = await redis.ttl(key)
  assert.ok(ttl > 0 && ttl <= 20)
})
