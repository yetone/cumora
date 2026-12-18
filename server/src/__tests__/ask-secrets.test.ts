import assert from 'node:assert/strict'
import { after, test } from 'node:test'

process.env.OPENAI_API_KEY ??= 'test-key'
process.env.AGENT_RUNTIME_SECRET = 'ask-secrets-unit-test-runtime-secret'

const { env } = await import('../env.js')
const { openSecret, sealSecret, secretsEnabled } = await import('../askSecrets.js')
const { redis, sub } = await import('../redis.js')
const { SECRET_TAKE_WINDOW_MS, SECRET_TTL_MS, secretState } = await import('../../../shared/askSecret.js')

after(() => {
  redis.disconnect()
  sub.disconnect()
})

test('fix 6: a sealed secret opens only for its own card, untouched, with this server key', () => {
  assert.equal(secretsEnabled(), true)
  const sealed = sealSecret('sk-live-123', 'm-1')
  assert.ok(!Buffer.from(sealed, 'base64').includes('sk-live-123'))
  assert.notEqual(sealSecret('sk-live-123', 'm-1'), sealed, 'every seal has its own IV')
  assert.equal(openSecret(sealed, 'm-1')?.toString('utf8'), 'sk-live-123')
  assert.equal(openSecret(sealed, 'm-2'), null, 'another card cannot open it')
  const raw = Buffer.from(sealed, 'base64')
  raw[raw.length - 1] ^= 1
  assert.equal(openSecret(raw.toString('base64'), 'm-1'), null, 'a changed byte is caught')
  assert.equal(openSecret('', 'm-1'), null, 'an empty entry is caught')
  const secret = env.AGENT_RUNTIME_SECRET
  env.AGENT_RUNTIME_SECRET = 'another-server-runtime-secret'
  try {
    assert.equal(openSecret(sealed, 'm-1'), null, 'another server key cannot open it')
  } finally {
    env.AGENT_RUNTIME_SECRET = secret
  }
})

test('an empty or blank AGENT_RUNTIME_SECRET leaves secrets off, so nothing is sealed with a key anyone can guess', () => {
  const secret = env.AGENT_RUNTIME_SECRET
  try {
    for (const blank of ['', '   ']) {
      env.AGENT_RUNTIME_SECRET = blank
      assert.equal(secretsEnabled(), false, JSON.stringify(blank))
      assert.throws(() => sealSecret('sk-live-123', 'm-1'), /disabled/)
    }
  } finally {
    env.AGENT_RUNTIME_SECRET = secret
  }
})

test('secretState reads open, sent, taken and expired from the card and the clock', () => {
  const sentAt = Date.parse('2026-12-18T05:00:00.123456+00:00')
  const sent = { answer: { at: '2026-12-18T05:00:00.123456+00:00' }, takenAt: null }
  assert.equal(secretState({ answer: null, takenAt: null }, sentAt), 'open')
  assert.equal(secretState(sent, sentAt + SECRET_TTL_MS - 1), 'sent')
  assert.equal(secretState(sent, sentAt + SECRET_TTL_MS), 'expired')
  assert.equal(secretState({ ...sent, takenAt: '2026-12-18T05:01:00Z' }, sentAt + SECRET_TTL_MS + SECRET_TAKE_WINDOW_MS), 'taken')
})
