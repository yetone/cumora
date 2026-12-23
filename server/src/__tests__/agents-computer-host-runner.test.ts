/**
 * An agent whose first start fails (a full disk, a home that cannot be written)
 * must be tried again. Left among the hosted agents, it matched its config on
 * every later sync and stayed silent until somebody restarted the daemon.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { hostRunner } from '../agents/computer/daemon.js'

test('an agent that failed to start is not taken for a hosted one', async (t) => {
  const error = t.mock.method(console, 'error', () => {})
  const runners = new Map<string, { start(): Promise<void>; stop(): Promise<void> }>()
  let stops = 0
  const runner = (start: () => Promise<void>) => ({ start, stop: async () => { stops++ } })

  await hostRunner(runners, 'atlas', runner(async () => { throw new Error('ENOSPC: no space left on device') }))
  assert.equal(runners.has('atlas'), false)
  assert.equal(stops, 1, 'what had started of it is stopped')
  assert.match(String(error.mock.calls[0].arguments[1]), /ENOSPC/)

  await hostRunner(runners, 'atlas', runner(async () => {}))
  assert.equal(runners.has('atlas'), true)
  assert.equal(stops, 1)
})

test('an agent that is still starting is there for a shutdown to stop', async () => {
  const runners = new Map<string, { start(): Promise<void>; stop(): Promise<void> }>()
  let started = () => {}
  const hosting = hostRunner(runners, 'atlas', { start: () => new Promise((resolve) => { started = resolve }), stop: async () => {} })
  assert.equal(runners.has('atlas'), true)
  started()
  await hosting
})
