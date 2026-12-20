/**
 * Immediate Computer control-stream protocol and refresh coalescing.
 *
 * Run: node --import tsx --test server/src/__tests__/agents-computer-control.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  describeUnrecognizedControlEventKind,
  formatUnrecognizedControlEventWarning,
  parseComputerControlEvent,
} from '../agents/computer/control-event.js'
import { createEngineRescanQueue } from '../agents/computer/daemon.js'

test('engine detection control events validate the complete wire payload', () => {
  const raw = JSON.stringify({ kind: 'engine.detect', id: 'engine.detect-123', at: 1_725_000_000_000 })
  assert.deepEqual(parseComputerControlEvent(raw), {
    kind: 'engine.detect',
    id: 'engine.detect-123',
    at: 1_725_000_000_000,
  })
})

test('malformed and unknown control events are ignored', () => {
  assert.equal(parseComputerControlEvent('not-json'), null)
  assert.equal(parseComputerControlEvent(JSON.stringify({ kind: 'engine.detect', id: '', at: Date.now() })), null)
  assert.equal(parseComputerControlEvent(JSON.stringify({ kind: 'engine.detect', id: 'x' })), null)
  assert.equal(parseComputerControlEvent(JSON.stringify({ kind: 'daemon.stop', id: 'x', at: Date.now() })), null)
})

test('an engine update carries only an id, never a command', () => {
  const event = parseComputerControlEvent(JSON.stringify({ kind: 'engine.update', id: 'u1', at: 1, engine: 'codex' }))
  assert.deepEqual(event, { kind: 'engine.update', id: 'u1', at: 1, engine: 'codex' })
  // Anything that is not a plain engine id is refused: the daemon picks the
  // command itself, so a payload cannot smuggle one in.
  for (const engine of ['', 'codex; rm -rf /', '../x', 'CODE X']) {
    assert.equal(parseComputerControlEvent(JSON.stringify({ kind: 'engine.update', id: 'u1', at: 1, engine })), null)
  }
  assert.equal(parseComputerControlEvent(JSON.stringify({ kind: 'engine.update', id: 'u1', at: 1 })), null)
})

test('security mode control events carry only a boolean mode', () => {
  assert.deepEqual(parseComputerControlEvent(JSON.stringify({
    kind: 'security.mode', id: 'security.mode-1', at: 1, unsandboxed: true,
  })), { kind: 'security.mode', id: 'security.mode-1', at: 1, unsandboxed: true })
  assert.equal(parseComputerControlEvent(JSON.stringify({
    kind: 'security.mode', id: 'security.mode-1', at: 1, unsandboxed: '1',
  })), null)
})

test('network mode control events carry only a boolean mode', () => {
  assert.deepEqual(parseComputerControlEvent(JSON.stringify({
    kind: 'network.mode', id: 'network.mode-1', at: 1, networkAllowed: true,
  })), { kind: 'network.mode', id: 'network.mode-1', at: 1, networkAllowed: true })
  assert.equal(parseComputerControlEvent(JSON.stringify({
    kind: 'network.mode', id: 'network.mode-1', at: 1, networkAllowed: 'yes',
  })), null)
})

test('coding control events validate action, sessionId, and workId strictly', () => {
  for (const action of ['stop', 'kill'] as const) {
    assert.deepEqual(parseComputerControlEvent(JSON.stringify({
      kind: 'coding.control', id: 'ctrl-1', at: 1, action, sessionId: 'sess_1', workId: 'work-2',
    })), { kind: 'coding.control', id: 'ctrl-1', at: 1, action, sessionId: 'sess_1', workId: 'work-2' })
  }
  assert.equal(parseComputerControlEvent(JSON.stringify({
    kind: 'coding.control', id: 'ctrl-1', at: 1, action: 'restart', sessionId: 'sess_1', workId: 'work-2',
  })), null)
  assert.equal(parseComputerControlEvent(JSON.stringify({
    kind: 'coding.control', id: 'ctrl-1', at: 1, action: 'kill', sessionId: '../bad', workId: 'work-2',
  })), null)
  assert.equal(parseComputerControlEvent(JSON.stringify({
    kind: 'coding.control', id: 'ctrl-1', at: 1, action: 'stop', sessionId: 'sess_1',
  })), null)
})

test('github auth control events carry only opaque actions, never tokens', () => {
  for (const action of ['device', 'pat', 'logout', 'cancel'] as const) {
    assert.deepEqual(parseComputerControlEvent(JSON.stringify({
      kind: 'github.auth', id: 'gh-1', at: 1, action,
    })), { kind: 'github.auth', id: 'gh-1', at: 1, action })
  }
  assert.equal(parseComputerControlEvent(JSON.stringify({
    kind: 'github.auth', id: 'gh-1', at: 1, action: 'exec',
  })), null)
  assert.equal(parseComputerControlEvent(JSON.stringify({
    kind: 'github.auth', id: 'gh-1', at: 1,
  })), null)
})

test('unrecognized control events log only a safe kind identifier and never payload or credentials', () => {
  const secretPat = 'ghp_SuperSecretTokenNeverLog1234567890'
  const rawUnknown = JSON.stringify({
    kind: 'future.signal',
    id: 'sig-1',
    at: 1,
    token: secretPat,
    nested: { password: 'github_pat_NeverAppearInLogs999' },
  })
  assert.equal(parseComputerControlEvent(rawUnknown), null)
  assert.equal(describeUnrecognizedControlEventKind('future.signal', rawUnknown), 'future.signal')
  const warning = formatUnrecognizedControlEventWarning('future.signal', rawUnknown)
  assert.match(warning, /future\.signal/)
  assert.equal(warning.includes(secretPat), false)
  assert.equal(warning.includes('github_pat_'), false)
  assert.equal(warning.includes('sig-1'), false)

  // Falls back to SSE event header when JSON is malformed.
  assert.equal(describeUnrecognizedControlEventKind('custom.event-v2', '{not-json'), 'custom.event-v2')

  // Unsafe kind values (tokens with underscores, spaces, newlines) collapse to 'unknown'.
  assert.equal(describeUnrecognizedControlEventKind(secretPat, JSON.stringify({ kind: secretPat })), 'unknown')
  assert.equal(describeUnrecognizedControlEventKind('bad kind\nline', 'not-json'), 'unknown')
  const unsafeWarn = formatUnrecognizedControlEventWarning(secretPat, JSON.stringify({ kind: secretPat }))
  assert.match(unsafeWarn, /\(unknown\)/)
  assert.equal(unsafeWarn.includes(secretPat), false)
})

test('an immediate forced refresh arriving during a scan gets a forced follow-up', async () => {
  let releaseFirst!: () => void
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve })
  const calls: boolean[] = []
  const queue = createEngineRescanQueue(async (force) => {
    calls.push(force)
    if (calls.length === 1) await firstGate
  })

  const ordinary = queue()
  const immediate = queue(true)
  assert.equal(immediate, ordinary, 'concurrent callers must share one queue')
  assert.deepEqual(calls, [false])

  releaseFirst()
  await immediate
  assert.deepEqual(calls, [false, true])
})

test('a burst of immediate refreshes coalesces to one follow-up scan', async () => {
  let releaseFirst!: () => void
  const firstGate = new Promise<void>((resolve) => { releaseFirst = resolve })
  const calls: boolean[] = []
  const queue = createEngineRescanQueue(async (force) => {
    calls.push(force)
    if (calls.length === 1) await firstGate
  })

  const running = queue()
  queue(true)
  queue(true)
  queue(true)
  releaseFirst()
  await running

  assert.deepEqual(calls, [false, true])
})

test('the refresh queue is reusable after a failed scan', async () => {
  let attempts = 0
  const queue = createEngineRescanQueue(async () => {
    attempts += 1
    if (attempts === 1) throw new Error('transient detection failure')
  })

  await assert.rejects(queue(), /transient detection failure/)
  await queue(true)
  assert.equal(attempts, 2)
})
