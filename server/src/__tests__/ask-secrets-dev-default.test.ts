import assert from 'node:assert/strict'
import { after, test } from 'node:test'

process.env.OPENAI_API_KEY ??= 'test-key'
process.env.DOTENV_CONFIG_PATH = '/nonexistent/cumora-ask-secrets.env'
delete process.env.AGENT_RUNTIME_SECRET

const { SecretError, openSecret, sealSecret, secretsEnabled, storeSentSecret, takeSecret } = await import('../askSecrets.js')
const { redis, sub } = await import('../redis.js')

after(() => {
  redis.disconnect()
  sub.disconnect()
})

const disabled = (e: unknown) => e instanceof SecretError && e.status === 503 && e.code === 'secrets_disabled'

test('fix 1: the development default AGENT_RUNTIME_SECRET refuses to seal, open, store or take', async () => {
  assert.equal(secretsEnabled(), false)
  assert.throws(() => sealSecret('sk-live-123', 'm-1'), disabled)
  assert.throws(() => openSecret('AAAA', 'm-1'), disabled)
  const untouched = { query: async () => { throw new Error('no query may run') } }
  await assert.rejects(storeSentSecret(untouched, 'm-1', 'sk-live-123'), disabled)
  await assert.rejects(takeSecret({ companyId: 'c-1', agentId: 'a-1', messageId: 'm-1', readFor: 'm-1' }), disabled)
})
