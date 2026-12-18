import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'

const ENV_MODULE = new URL('../env.ts', import.meta.url).href

function bootInProduction(secret: string) {
  return spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `await import(${JSON.stringify(ENV_MODULE)})`], {
    env: {
      PATH: process.env.PATH,
      NODE_ENV: 'production',
      OPENAI_API_KEY: 'test-key',
      DOTENV_CONFIG_PATH: '/nonexistent/cumora-env-runtime-secret.env',
      AGENT_RUNTIME_SECRET: secret,
    },
    encoding: 'utf8',
  })
}

test('production refuses to start with an empty or blank AGENT_RUNTIME_SECRET', () => {
  for (const secret of ['', '   ']) {
    const boot = bootInProduction(secret)
    assert.equal(boot.status, 1, `${JSON.stringify(secret)} started: ${boot.stderr}`)
    assert.match(boot.stderr, /AGENT_RUNTIME_SECRET is unset, empty or still the dev default/)
  }
})

test('production starts with a real AGENT_RUNTIME_SECRET', () => {
  const boot = bootInProduction('9f2c41d6b8e07a35c1f4d29e6b0a87c3')
  assert.equal(boot.status, 0, boot.stderr)
})
