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
    const body = await request.clone().json() as { stream?: boolean }
    if (body.stream) {
      return new Response(
        'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Hello"}\n\n' +
        'event: response.completed\ndata: {"type":"response.completed","response":{"id":"resp_1","status":"completed","output":[]}}\n\n',
        { headers: { 'content-type': 'text/event-stream' } },
      )
    }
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

test('Xindu needs both the model prefix and its own key and preserves the Responses stream', async (t) => {
  const previous = { XINDU_API_KEY: env.XINDU_API_KEY, XINDU_BASE_URL: env.XINDU_BASE_URL }
  t.after(() => { Object.assign(env, previous) })
  env.XINDU_API_KEY = ''
  env.XINDU_BASE_URL = 'https://xindu.xyz/v1'
  const warnings = t.mock.method(console, 'warn', () => {})
  const client = await getLlmClient(null)
  const model = 'xindu/gpt-6.3-astra'
  await client.responses.create({ model, input: 'Hello' })
  await client.responses.create({ model, input: 'Again' })
  assert.equal(warnings.mock.callCount(), 1)

  env.XINDU_API_KEY = 'fixture-xindu'
  await client.responses.create({ model: 'gpt-6.3-astra', input: 'Hello' })
  assert.equal(requests.length, 3)
  for (const [i, request] of requests.entries()) {
    assert.equal(request.url, `${client.baseURL}/responses`)
    assert.equal(request.headers.get('authorization'), `Bearer ${client.apiKey}`)
    const body = await request.json() as { model: string }
    assert.equal(body.model, i < 2 ? model : 'gpt-6.3-astra')
  }

  const reply = await client.responses.create({ model, input: 'Hello' })
  assert.equal(reply.output_text, 'ok')
  assert.equal(requests[3].url, 'https://xindu.xyz/v1/responses')
  assert.equal(requests[3].headers.get('authorization'), 'Bearer fixture-xindu')
  assert.equal(requests[3].headers.get('x-stainless-timeout'), '300')
  assert.deepEqual(await requests[3].json(), { model: 'gpt-6.3-astra', input: 'Hello' })

  const stream = await client.responses.create(
    { model, stream: true, input: 'Hello', max_output_tokens: 48 },
    { timeout: 34_000 },
  )
  const events = []
  for await (const event of stream) events.push(event.type)
  assert.deepEqual(events, ['response.output_text.delta', 'response.completed'])
  assert.equal(requests.length, 5)
  const sent = requests[4]
  assert.equal(sent.url, 'https://xindu.xyz/v1/responses')
  assert.equal(sent.headers.get('authorization'), 'Bearer fixture-xindu')
  assert.equal(sent.headers.get('x-stainless-timeout'), '34')
  assert.deepEqual(await sent.json(), { model: 'gpt-6.3-astra', stream: true, input: 'Hello', max_output_tokens: 48 })
})

test('a configured Xindu route rejects a missing model ID before sending any request', async (t) => {
  const previous = env.XINDU_API_KEY
  t.after(() => { env.XINDU_API_KEY = previous })
  env.XINDU_API_KEY = 'fixture-xindu'
  const client = await getLlmClient(null)
  await assert.rejects(
    async () => client.responses.create({ model: 'xindu/', input: 'Hello' }),
    /expected a model ID after xindu\//i,
  )
  assert.equal(requests.length, 0)
})
