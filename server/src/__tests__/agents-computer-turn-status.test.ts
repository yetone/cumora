/**
 * A BYOA turn reports what the agent is doing: thinking, then working from its
 * first tool call until the turn ends. Clients animate the agent's mascot from
 * it, so a status that lands out of order (a tool call's `working` after the
 * turn's closing `avail`) would leave the agent looking busy after it finished,
 * and a status that flips between two calls would make it twitch.
 */
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { AgentRunner } from '../agents/computer/daemon.js'
import type { EngineHopReport } from '../agents/computer/engine.js'
import type { ToolKind } from '../../../shared/toolKind.js'

type Runner = {
  postStatus(token: () => Promise<string>, status: 'avail' | 'thinking' | 'working', tool?: string | null): Promise<void>
  beatStatus(token: () => Promise<string>): () => void
  onTool(kind: ToolKind | null): void
  onEngineHop(report: EngineHopReport, purpose: 'agent-turn'): void
  statusPump: Promise<void> | null
}

const runToken = async () => 'fixture-token'
const hop = (toolUses: number): EngineHopReport => ({ model: 'fixture-model', usage: { input_tokens: 1, output_tokens: 1 }, toolUses })

/** A runner whose status POSTs are recorded as `status` or `status:tool` when
 *  they are sent; the first one answers only once `firstAnswered` settles. */
function fixture(t: TestContext, firstAnswered: Promise<void> = Promise.resolve()) {
  const sent: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    if (!String(url).endsWith('/runtime/status')) return Response.json({})
    const { status, tool } = JSON.parse(String(init.body)) as { status: string; tool?: string | null }
    sent.push(tool === undefined ? status : `${status}:${tool}`)
    if (sent.length === 1) await firstAnswered
    return Response.json({ ok: true })
  })
  const runner = new AgentRunner(
    { serverUrl: 'https://server.example.test', computerId: 'fixture', deviceToken: 'fixture' },
    { id: 'fixture', name: 'Fixture', role: null, systemPrompt: null, engine: 'claude', model: null, fastModel: null },
    'claude',
  ) as unknown as Runner
  return { runner, sent }
}

test('statuses asked for behind a post in flight collapse to the newest, and nothing lands after avail', async (t) => {
  let answer = (): void => {}
  const { runner, sent } = fixture(t, new Promise<void>((resolve) => { answer = resolve }))

  const thinking = runner.postStatus(runToken, 'thinking')
  while (sent.length === 0) await new Promise((resolve) => setImmediate(resolve))
  // The turn runs on while its `thinking` is still in flight.
  const stop = runner.beatStatus(runToken)
  runner.onTool('read')
  runner.onTool('write')
  stop()
  const avail = runner.postStatus(runToken, 'avail')
  answer()
  await Promise.all([thinking, avail])
  assert.deepEqual(sent, ['thinking', 'avail'])
})

test('a tool call turns the agent to working for the rest of the turn, and each new kind of tool is posted once', async (t) => {
  const { runner, sent } = fixture(t)
  const tool = async (kind: ToolKind | null) => {
    runner.onTool(kind)
    await runner.statusPump
  }

  await runner.postStatus(runToken, 'thinking')
  const stop = runner.beatStatus(runToken)
  await tool('read')
  // The usage of the response comes after its calls, and says nothing new.
  runner.onEngineHop(hop(1), 'agent-turn')
  await runner.statusPump
  await tool('write')
  await tool('write')
  stop()
  await runner.postStatus(runToken, 'avail')
  // Outside a turn a tool call changes nothing.
  await tool('read')
  assert.deepEqual(sent, ['thinking', 'working:read', 'working:write', 'avail'])
})

test('every renewal of the status names the tool again, for an app that was opened since', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const { runner, sent } = fixture(t)
  const renew = async () => {
    t.mock.timers.tick(20_000)
    await runner.statusPump
  }
  await runner.postStatus(runToken, 'thinking')
  const stop = runner.beatStatus(runToken)
  await renew()
  runner.onTool('terminal')
  await runner.statusPump
  await renew()
  await renew()
  stop()
  await renew()
  assert.deepEqual(sent, ['thinking', 'thinking', 'working:terminal', 'working:terminal', 'working:terminal'])
})

test('an engine that only counts its tool calls turns the agent to working too', async (t) => {
  const { runner, sent } = fixture(t)
  await runner.postStatus(runToken, 'thinking')
  const stop = runner.beatStatus(runToken)
  for (const toolUses of [0, 2, 1]) {
    runner.onEngineHop(hop(toolUses), 'agent-turn')
    await runner.statusPump
  }
  stop()
  assert.deepEqual(sent, ['thinking', 'working:null'])
})
