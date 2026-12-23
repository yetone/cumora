/**
 * Every model call of a BYOA chat turn reaches the cost ledger with its room.
 * The hook read the wake's room, which the turn has already consumed by then,
 * so the ledger could not say which room a chat turn's spend was for.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, test } from 'node:test'

const root = mkdtempSync(join(tmpdir(), 'cumora-ledger-room-'))
process.env.HOME = root
const { AgentRunner } = await import('../agents/computer/daemon.js')
after(() => rmSync(root, { recursive: true, force: true }))

for (const [name, inbox, room] of [
  ['chat', [{ id: 'm-1', conversation_id: 'dm-1', conversation_kind: 'direct', author_kind: 'human', kind: 'text', body: 'hi' }], 'dm-1'],
  ['agenda', [], null],
] as const) {
  test(`a model call of a ${name} turn is ledgered on ${room ?? 'no room'}`, async (t) => {
    t.mock.method(console, 'log', () => {})
    const ledgered: Array<string | null | undefined> = []
    t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
      const path = new URL(url).pathname.replace('/runtime', '')
      if (path.endsWith('-token')) return Response.json({ token: 'run', expiresInSeconds: 3600 })
      if (path === '/llm-calls') ledgered.push(...JSON.parse(String(init.body)).hops.map((hop: { conversationId?: string | null }) => hop.conversationId))
      if (path === '/inbox') return Response.json({ rows: inbox })
      if (path === '/inbox-triage/payload') return Response.json({ verdict: { actionable: true, source: 'human-dm' } })
      if (path === '/agenda') return Response.json({ actionable: true, brief: 'A card is due' })
      return Response.json({})
    })
    const runner = new AgentRunner(
      { serverUrl: 'https://server.example.test', computerId: 'fixture', deviceToken: 'fixture' },
      { id: 'atlas', name: 'Atlas', role: null, systemPrompt: null, engine: 'claude', model: null, fastModel: null },
      'claude',
    ) as unknown as {
      lastWakeConvo: string | null
      reporter: { flush(): Promise<void> }
      runTurn(reason: string): Promise<void>
      runEngineAttempt(): Promise<{ exitCode: number }>
      onEngineHop(hop: { model: string; hopIndex: number }, purpose: string): void
    }
    runner.lastWakeConvo = 'dm-1'
    t.mock.method(runner, 'runEngineAttempt', async () => {
      runner.lastWakeConvo = 'dm-2' // a wake for another room lands mid-turn
      runner.onEngineHop({ model: 'claude-opus-5-5', hopIndex: 1 }, 'agent-turn')
      return { exitCode: 0 }
    })

    await runner.runTurn('sse-wake')
    await runner.reporter.flush()
    assert.deepEqual(ledgered, [room])
  })
}
