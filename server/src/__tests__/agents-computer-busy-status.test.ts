/**
 * The server and the apps read `thinking` as idle once nobody has renewed it
 * for 90 seconds. A BYOA turn posted it once and often runs for minutes, so
 * an agent in the middle of its work looked free.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

const root = mkdtempSync(join(tmpdir(), 'cumora-busy-status-'))
process.env.HOME = root
const { AgentRunner } = await import('../agents/computer/daemon.js')
after(() => rmSync(root, { recursive: true, force: true }))

const LEASE_MS = 90_000

for (const [name, inbox, agenda] of [
  ['chat', [{ id: 'm-1', conversation_id: 'dm-1', conversation_kind: 'direct', author_kind: 'human', kind: 'text', body: 'Export the year' }], {}],
  ['agenda', [], { actionable: true, brief: 'A card is due' }],
] as const) {
  test(`a long ${name} turn keeps its busy status alive, and stops renewing it at the end`, async (t) => {
    t.mock.timers.enable({ apis: ['setInterval', 'Date'], now: Date.parse('2026-12-01T09:00:00Z') })
    t.mock.method(console, 'log', () => {})
    let renewals = 0
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname.replace('/runtime', '')
      if (path.endsWith('/runtime-token') || path.endsWith('-token')) return Response.json({ token: 'run', expiresInSeconds: 7200 })
      if (path === '/status/heartbeat') { assert.deepEqual(JSON.parse(String(init.body)), { status: 'thinking' }); renewals++ }
      if (path === '/inbox') return Response.json({ rows: inbox })
      if (path === '/inbox-triage/payload') return Response.json({ verdict: { actionable: true, source: 'human-dm' } })
      if (path === '/agenda') return Response.json(agenda)
      return Response.json({})
    })
    const runner = new AgentRunner(
      { serverUrl: 'https://server.example.test', computerId: 'fixture', deviceToken: 'fixture' },
      { id: 'atlas', name: 'Atlas', role: null, systemPrompt: null, engine: 'claude', model: null, fastModel: null },
      'claude',
    ) as unknown as { runTurn(reason: string): Promise<void>; runEngineAttempt(): Promise<{ exitCode: number }> }
    const renewedInLease: boolean[] = []
    t.mock.method(runner, 'runEngineAttempt', async () => {
      for (let lease = 0; lease < 3; lease++) {
        const before = renewals
        t.mock.timers.tick(LEASE_MS - 1)
        await new Promise(setImmediate)
        renewedInLease.push(renewals > before)
      }
      return { exitCode: 0 }
    })

    await runner.runTurn('poll')
    assert.deepEqual(renewedInLease, [true, true, true])
    const atEnd = renewals
    t.mock.timers.tick(LEASE_MS)
    await new Promise(setImmediate)
    assert.equal(renewals, atEnd)
  })
}
