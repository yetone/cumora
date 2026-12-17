import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { MAX_ANSWER, parseAnswer } from '../asks.js'
import { pool } from '../db/pool.js'
import { HttpError } from '../messages.js'

after(async () => {
  await pool.end().catch(() => {})
  const { redis, sub } = await import('../redis.js')
  redis.disconnect()
  sub.disconnect()
})

const refused = (message: RegExp) => (e: unknown) => e instanceof HttpError && e.status === 400 && message.test(e.message)

test('an answer is an option by its index, or the person\'s own words, which win', () => {
  const options = ['Deploy', 'Wait']
  assert.deepEqual(parseAnswer({ option: 1 }, options), { body: 'Wait', pick: { option: 1, text: null } })
  assert.deepEqual(parseAnswer({ option: 0, text: '  after the notes\n' }, options),
    { body: 'after the notes', pick: { option: null, text: 'after the notes' } }, 'trimmed, and they beat the option')
  assert.deepEqual(parseAnswer({ text: ' wait ' }, options), { body: 'Wait', pick: { option: 1, text: null } }, 'words that spell an option are that option')
  assert.throws(() => parseAnswer({ text: ' \n ' }, options), refused(/text must be/), 'blank words answer nothing')
  assert.equal(parseAnswer({ text: 'x'.repeat(MAX_ANSWER) }, options).pick.text?.length, MAX_ANSWER)
  assert.throws(() => parseAnswer({ text: 'x'.repeat(MAX_ANSWER + 1) }, options), refused(/text must be/))
  for (const option of [2, -1, 0.5, '0', null]) assert.throws(() => parseAnswer({ option }, options), refused(/option must be/), `option ${String(option)}`)
  assert.throws(() => parseAnswer(undefined, options), refused(/option must be/))
})
