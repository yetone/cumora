import assert from 'node:assert/strict'
import { test } from 'node:test'
import { backoff, failureOf, withDeadline } from '../src/next/auth/session'

const answered = (status: number) => Object.assign(new Error(String(status)), { status })

test('only a server refusal ends the session check', () => {
  assert.equal(failureOf(answered(401), true), null)
  assert.equal(failureOf(answered(403), true), null)
  assert.equal(failureOf(answered(429), true), 'ratelimit')
  assert.equal(failureOf(answered(408), true), 'unreachable')
  assert.equal(failureOf(answered(502), true), 'unreachable')
  assert.equal(failureOf(new TypeError('Failed to fetch'), true), 'unreachable')
  assert.equal(failureOf(new TypeError('Failed to fetch'), false), 'offline')
  assert.equal(failureOf(new SyntaxError('Unexpected token <'), true), 'unreachable')
})

test('the pause between tries doubles up to 15 s', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 9].map(backoff), [1000, 2000, 4000, 8000, 15000, 15000, 15000])
})

test('a try that does not answer in time fails', async () => {
  const g = globalThis as { window?: unknown }
  g.window ??= globalThis
  await assert.rejects(withDeadline(new Promise(() => {}), 20), /deadline/)
  assert.equal(await withDeadline(Promise.resolve(7), 20), 7)
})
