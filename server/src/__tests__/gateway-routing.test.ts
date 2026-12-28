import assert from 'node:assert/strict'
import { after, before, beforeEach, mock, test } from 'node:test'
import { env } from '../env.js'
import { getLlmClient } from '../llm.js'

// The SDK stores fetch on each cached client, so install one transport for the file.
const requests: Request[] = []
before(() => {
  mock.method(globalThis, 'fetch', async (...args: Parameters<typeof fetch>) => {
    const request = new Request(...args)
    requests.push(request)
    if (request.url.endsWith('/chat/completions')) {
      return Response.json({ choices: [{ message: { role: 'assistant', content: 'ok' } }] })
    }
    return Response.json({
      id: 'resp_1',
      object: 'response',
      output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'ok' }] }],
    })
  })
})
beforeEach(() => { requests.length = 0 })
after(() => { mock.restoreAll() })

test('prefixed Responses and Chat requests keep the caller’s timeout budget', async (t) => {
  const previous = {
    NOVITA_API_KEY: env.NOVITA_API_KEY, NOVITA_BASE_URL: env.NOVITA_BASE_URL,
    ORCAROUTER_API_KEY: env.ORCAROUTER_API_KEY, ORCAROUTER_BASE_URL: env.ORCAROUTER_BASE_URL,
  }
  t.after(() => { Object.assign(env, previous) })
  env.NOVITA_API_KEY = 'novita-test'
  env.NOVITA_BASE_URL = 'https://chat.example/openai'
  env.ORCAROUTER_API_KEY = 'orca-test'
  env.ORCAROUTER_BASE_URL = 'https://responses.example/v1'
  const client = await getLlmClient(null)
  for (const model of ['novita/example', 'orcarouter/example']) {
    await client.responses.create({ model, input: 'Hello' })
    await client.responses.create({ model, input: 'Hello' }, { timeout: 12_000 })
  }
  assert.deepEqual(requests.map(r => [r.url, r.headers.get('authorization'), r.headers.get('x-stainless-timeout')]), [
    ['https://chat.example/openai/chat/completions', 'Bearer novita-test', '300'],
    ['https://chat.example/openai/chat/completions', 'Bearer novita-test', '12'],
    ['https://responses.example/v1/responses', 'Bearer orca-test', '300'],
    ['https://responses.example/v1/responses', 'Bearer orca-test', '12'],
  ])
  for (const request of requests) {
    const body = await request.json() as { model: string }
    assert.equal(body.model, 'example')
  }
})
