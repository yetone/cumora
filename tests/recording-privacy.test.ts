import assert from 'node:assert/strict'
import { test } from 'node:test'
import { dropSecretSends } from '../src/lib/recordingPrivacy'

type Captured = Parameters<typeof dropSecretSends>[0]
const request = (name: string): Captured => ({
  name, entryType: 'resource', startTime: 0, duration: 0, method: 'POST', requestBody: '{"value":"sk-live-123"}',
})

test('a session recording drops the request that sends a secret and keeps every other request', () => {
  assert.equal(dropSecretSends(request('https://chat.example/api/asks/m-1/secret')), null)
  assert.equal(dropSecretSends(request('https://chat.example/api/asks/m-1/secret?retry=1')), null)
  for (const name of ['https://chat.example/api/asks/m-1/answer', 'https://chat.example/api/asks/m-1/secretive']) {
    const kept = request(name)
    assert.equal(dropSecretSends(kept), kept, name)
  }
})
