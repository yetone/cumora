import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { after, test } from 'node:test'
import IORedis from 'ioredis'
import { env } from '../env.js'
import { SUBSCRIBER_OPTIONS } from '../redis.js'
import { teardownAll } from './_helpers.js'

after(async () => { await teardownAll() })

test('[integration] a SUBSCRIBE sent while the subscriber connects stays subscribed', async () => {
  const channel = `cumora:test-subscribe-${randomUUID()}`
  const subscriber = new IORedis(env.REDIS_URL, SUBSCRIBER_OPTIONS)
  const probe = new IORedis(env.REDIS_URL)
  try {
    const received = new Promise<string>((resolve) => subscriber.on('message', (_channel, message) => resolve(message)))
    await new Promise<void>((resolve, reject) => {
      subscriber.once('connect', () => { subscriber.subscribe(channel).then(() => resolve(), reject) })
    })
    await new Promise((resolve) => setTimeout(resolve, 500))
    const [, subscribers] = await probe.pubsub('NUMSUB', channel) as [string, number]
    assert.equal(Number(subscribers), 1, 'the subscription was lost while the connection got ready')
    await probe.publish(channel, 'hello')
    assert.equal(await received, 'hello')
  } finally {
    subscriber.disconnect()
    probe.disconnect()
  }
})
