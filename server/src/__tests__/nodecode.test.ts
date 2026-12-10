/**
 * Unit tests for the Nodecode model-prefix routing (server/src/nodecode.ts).
 * No network access: the underlying client is stubbed via
 * `__setNodecodeClientOverrideForTesting` so these tests assert the prefix
 * stripping and forwarding logic, not live Nodecode behavior (that's the
 * live-smoke step with a real NODECODE_API_KEY).
 *
 * Run: node --import tsx --test server/src/__tests__/nodecode.test.ts
 */

import assert from 'node:assert/strict'
import { test } from 'node:test'
import type OpenAI from 'openai'
import {
  __setNodecodeClientOverrideForTesting,
  isNodecodeModel,
  nodecodeClient,
  nodecodeResponsesCreate,
  stripNodecodePrefix,
} from '../nodecode.js'

function fakeResponsesClient(create: (...args: unknown[]) => unknown): OpenAI {
  return { responses: { create } } as unknown as OpenAI
}

test('isNodecodeModel / stripNodecodePrefix', () => {
  assert.equal(isNodecodeModel('nodecode/nodecode-cyber-v1'), true)
  assert.equal(isNodecodeModel('orcarouter/openai/gpt-4o-mini'), false)
  assert.equal(isNodecodeModel('gpt-5.5'), false)
  assert.equal(isNodecodeModel(null), false)
  assert.equal(isNodecodeModel(undefined), false)
  assert.equal(stripNodecodePrefix('nodecode/nodecode-cyber-v1'), 'nodecode-cyber-v1')
})

test('nodecodeResponsesCreate forwards the call and options with the prefix stripped', async () => {
  let capturedArgs: { model?: string; input?: string; max_output_tokens?: number } = {}
  let capturedOpts: unknown
  __setNodecodeClientOverrideForTesting(fakeResponsesClient(async (args: unknown, opts: unknown) => {
    capturedArgs = args as typeof capturedArgs
    capturedOpts = opts
    return { id: 'resp_1', output_text: 'hi' }
  }))
  try {
    const controller = new AbortController()
    const r = await nodecodeResponsesCreate(
      { model: 'nodecode/nodecode-cyber-v1', input: 'hello', max_output_tokens: 10 } as never,
      { signal: controller.signal },
    ) as { id: string; output_text: string }
    assert.equal(r.output_text, 'hi')
    // The model prefix is stripped before the id is forwarded to Nodecode.
    assert.equal(capturedArgs.model, 'nodecode-cyber-v1')
    assert.equal(capturedArgs.input, 'hello')
    assert.equal(capturedArgs.max_output_tokens, 10)
    assert.deepEqual(capturedOpts, { signal: controller.signal })
  } finally {
    __setNodecodeClientOverrideForTesting(null)
  }
})

test('nodecodeClient uses the test override when set', () => {
  const fake = fakeResponsesClient(() => ({}))
  __setNodecodeClientOverrideForTesting(fake)
  try {
    assert.equal(nodecodeClient(), fake)
  } finally {
    __setNodecodeClientOverrideForTesting(null)
  }
})
