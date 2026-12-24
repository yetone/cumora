/**
 * A run token expires and a turn can last longer than what is left of it. The
 * calls that close a turn (the run's end, the read cursors, the status) used
 * the token the turn began with, the server refused them, and every refusal
 * was swallowed: the run stayed open and the same messages woke the agent
 * again.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test, type TestContext } from 'node:test'

const root = mkdtempSync(join(tmpdir(), 'cumora-run-token-'))
process.env.HOME = root
const { AgentRunner } = await import('../agents/computer/daemon.js')
after(() => rmSync(root, { recursive: true, force: true }))

const HOUR = 60 * 60_000
// The daemon's spawn pacer outlives a test, so the clock never goes back.
const clock = { now: Date.parse('2026-12-01T09:00:00Z') }

/** A runner and a server that has one message for it. `expiry` is when the server
 *  stops accepting each token it gave out, and it gives none while `mint` is off. */
function rig(t: TestContext) {
  clock.now += 24 * HOUR
  const mint = { on: true }
  const expiry = new Map<string, number>()
  const refused: string[] = []
  const accepted: string[] = []
  t.mock.method(Date, 'now', () => clock.now)
  t.mock.method(console, 'log', () => {})
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname
    if (path.endsWith('/runtime-token')) {
      if (!mint.on) return new Response('', { status: 502 })
      const token = `run-${expiry.size + 1}`
      expiry.set(token, clock.now + HOUR)
      return Response.json({ token, expiresInSeconds: HOUR / 1000 })
    }
    const token = String(new Headers(init.headers).get('authorization')).replace('Bearer ', '')
    if (clock.now >= (expiry.get(token) ?? 0)) { refused.push(path); return new Response('', { status: 401 }) }
    accepted.push(path)
    if (path === '/runtime/inbox') return Response.json({ rows: [{ id: 'm-1', conversation_id: 'dm-1', conversation_kind: 'direct', author_kind: 'human', kind: 'text', body: 'Export the year' }] })
    if (path === '/runtime/inbox-triage/payload') return Response.json({ verdict: { actionable: true, source: 'human-dm' } })
    if (path === '/runtime/runs') return Response.json({ runId: 'run-row' })
    return Response.json({})
  })
  const runner = new AgentRunner(
    { serverUrl: 'https://server.example.test', computerId: 'fixture', deviceToken: 'fixture' },
    { id: 'atlas', name: 'Atlas', role: null, systemPrompt: null, engine: 'claude', model: null, fastModel: null },
    'claude',
  ) as unknown as { runTurn(reason: string): Promise<void>; runEngineAttempt(): Promise<{ exitCode: number }> }
  return { runner, mint, expiry, refused, accepted }
}

test('the calls that end a long turn carry a token that is still valid', async (t) => {
  const { runner, refused, accepted } = rig(t)
  t.mock.method(runner, 'runEngineAttempt', async () => {
    clock.now += 2 * HOUR
    accepted.length = 0
    return { exitCode: 0 }
  })

  await runner.runTurn('sse-wake')
  assert.deepEqual(refused, [])
  for (const path of ['/runtime/runs/run-row/finish', '/runtime/conversation/mark-read', '/runtime/status']) {
    assert.ok(accepted.includes(path), `${path} reached the server`)
  }
})

test('a token that cannot be renewed serves until it runs out', async (t) => {
  const { runner, mint, refused, accepted } = rig(t)
  t.mock.method(runner, 'runEngineAttempt', async () => ({ exitCode: 0 }))
  await runner.runTurn('sse-wake')
  mint.on = false
  // The daemon asks for a new token five minutes before the old one ends.
  clock.now += HOUR - 2 * 60_000
  accepted.length = 0
  await runner.runTurn('sse-wake')
  assert.ok(accepted.includes('/runtime/runs/run-row/finish'), 'the agent still answers')

  clock.now += 2 * 60_000
  accepted.length = 0
  await runner.runTurn('sse-wake')
  assert.deepEqual([accepted, refused], [[], []])
})

test('a token that the server refuses before its time is replaced, not sent again', async (t) => {
  const { runner, expiry, refused, accepted } = rig(t)
  t.mock.method(runner, 'runEngineAttempt', async () => ({ exitCode: 0 }))
  await runner.runTurn('sse-wake')
  expiry.set('run-1', 0)
  await runner.runTurn('sse-wake')
  assert.notDeepEqual(refused, [])

  refused.length = accepted.length = 0
  await runner.runTurn('sse-wake')
  assert.deepEqual(refused, [])
  assert.ok(accepted.includes('/runtime/runs/run-row/finish'), 'the agent answers again')
})
