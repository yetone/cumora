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
import { after, test } from 'node:test'

const root = mkdtempSync(join(tmpdir(), 'cumora-run-token-'))
process.env.HOME = root
const { AgentRunner } = await import('../agents/computer/daemon.js')
after(() => rmSync(root, { recursive: true, force: true }))

const HOUR = 60 * 60_000

test('the calls that end a long turn carry a token that is still valid', async (t) => {
  let now = Date.parse('2026-12-01T09:00:00Z')
  const expiry = new Map<string, number>()
  const refused: string[] = []
  const accepted: string[] = []
  t.mock.method(Date, 'now', () => now)
  t.mock.method(console, 'log', () => {})
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname
    if (path.endsWith('/runtime-token')) {
      const token = `run-${expiry.size + 1}`
      expiry.set(token, now + HOUR)
      return Response.json({ token, expiresInSeconds: HOUR / 1000 })
    }
    const token = String(new Headers(init.headers).get('authorization')).replace('Bearer ', '')
    if (now >= (expiry.get(token) ?? 0)) { refused.push(path); return new Response('', { status: 401 }) }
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
  t.mock.method(runner, 'runEngineAttempt', async () => {
    now += 2 * HOUR
    accepted.length = 0
    return { exitCode: 0 }
  })

  await runner.runTurn('sse-wake')
  assert.deepEqual(refused, [])
  for (const path of ['/runtime/runs/run-row/finish', '/runtime/conversation/mark-read', '/runtime/status']) {
    assert.ok(accepted.includes(path), `${path} reached the server`)
  }
})
