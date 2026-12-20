/**
 * Claude Code local model discovery via the SDK `initialize` control handshake.
 *
 * Run: node --import tsx --test server/src/__tests__/claude-rpc.test.ts
 */
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { enrichClaudeConfiguredModel, parseClaudeInitModels, readClaudeInitModels } from '../agents/computer/claude-rpc.js'
import { clearModelCatalogCache, discoverEngineModelCatalog } from '../agents/computer/model-catalog.js'

afterEach(clearModelCatalogCache)

async function stubClaudeInit(
  payload: unknown,
  opts: { fail?: boolean; recordArgsFile?: string } = {},
): Promise<{ bin: string; root: string; cleanup: () => Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), 'cumora-claude-init-'))
  const script = join(root, 'claude.cjs')
  const bin = join(root, process.platform === 'win32' ? 'claude.cmd' : 'claude')
  const argsFile = opts.recordArgsFile ? JSON.stringify(opts.recordArgsFile) : 'null'
  await writeFile(script, `
const fs = require('node:fs')
const argsFile = ${argsFile}
if (argsFile) fs.writeFileSync(argsFile, JSON.stringify(process.argv.slice(2)))
if (${opts.fail ? 'true' : 'false'}) process.exit(1)
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (msg.type === 'control_request' && msg.request && msg.request.subtype === 'initialize') {
    process.stdout.write(JSON.stringify({
      type: 'control_response',
      response: {
        subtype: 'success',
        request_id: msg.request_id,
        response: { models: ${JSON.stringify(payload)} },
      },
    }) + '\\n')
  }
})
`)
  await writeFile(bin, process.platform === 'win32'
    ? `@echo off\r\n"${process.execPath}" "%~dp0claude.cjs" %*\r\n`
    : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 })
  return { bin, root, cleanup: () => rm(root, { recursive: true, force: true }) }
}

test('parseClaudeInitModels surfaces versioned names and descriptions from modern Claude Code', () => {
  const parsed = parseClaudeInitModels([
    {
      value: 'default',
      resolvedModel: 'claude-opus-5-5',
      displayName: 'Default (recommended)',
      description: 'Use the default model (currently Opus 5.5) · $4/$20 per Mtok',
      supportsFastMode: true,
    },
    {
      value: 'opus',
      resolvedModel: 'claude-opus-5-5',
      displayName: 'Opus',
      description: 'Opus 5.5 · For complex work and everyday tasks · $4/$20 per Mtok',
      supportsFastMode: true,
    },
    {
      value: 'fable',
      resolvedModel: 'claude-fable-5-2',
      displayName: 'Fable',
      description: 'Fable 5.2 · For your toughest challenges · $8/$40 per Mtok',
      supportsFastMode: true,
    },
    {
      value: 'sonnet',
      resolvedModel: 'claude-sonnet-5-5',
      displayName: 'Sonnet',
      description: 'Sonnet 5.5 · Most efficient for simpler tasks · $2/$10 per Mtok',
    },
    {
      value: 'haiku',
      resolvedModel: 'claude-haiku-5-5',
      displayName: 'Haiku',
      description: 'Haiku 5.5 · Fastest for quick answers · $0.10/$0.50 per Mtok',
    },
  ])

  assert.ok(parsed)
  assert.equal(parsed.defaultModel, 'opus')
  assert.equal(parsed.defaultModelLabel, null)
  assert.equal(parsed.defaultFastModel, 'haiku')
  assert.deepEqual(parsed.models, [
    {
      id: 'opus',
      label: 'Opus 5.5',
      description: 'For complex work and everyday tasks · $4/$20 per Mtok',
      resolvedModel: 'claude-opus-5-5',
      recommendedFor: ['big'],
      supportsFastMode: true,
    },
    {
      id: 'fable',
      label: 'Fable 5.2',
      description: 'For your toughest challenges · $8/$40 per Mtok',
      resolvedModel: 'claude-fable-5-2',
      supportsFastMode: true,
    },
    {
      id: 'sonnet',
      label: 'Sonnet 5.5',
      description: 'Most efficient for simpler tasks · $2/$10 per Mtok',
      resolvedModel: 'claude-sonnet-5-5',
      recommendedFor: ['big'],
    },
    {
      id: 'haiku',
      label: 'Haiku 5.5',
      description: 'Fastest for quick answers · $0.10/$0.50 per Mtok',
      resolvedModel: 'claude-haiku-5-5',
      recommendedFor: ['small'],
    },
  ])
})

test('parseClaudeInitModels preserves 1M context variants and explicit versioned display names', () => {
  const parsed = parseClaudeInitModels([
    {
      value: 'default',
      resolvedModel: 'claude-opus-4-6[1m]',
      displayName: 'Default (recommended)',
      description: 'Use the default model (currently Opus 4.6 (1M context)) · $5/$25 per Mtok',
    },
    {
      value: 'opus[1m]',
      resolvedModel: 'claude-opus-4-6[1m]',
      displayName: 'Opus (1M context)',
      description: 'Opus 4.6 with 1M context · For complex work and everyday tasks · $5/$25 per Mtok',
    },
    {
      value: 'claude-sonnet-4-6',
      resolvedModel: 'claude-sonnet-4-6',
      displayName: 'Sonnet 4.6',
      description: 'Sonnet 4.6 · Legacy',
    },
    {
      value: 'claude-sonnet-4-6[1m]',
      resolvedModel: 'claude-sonnet-4-6[1m]',
      displayName: 'Sonnet 4.6 (1M context)',
      description: 'Sonnet 4.6 for long sessions · $3/$15 per Mtok',
    },
    {
      value: 'haiku',
      resolvedModel: 'claude-haiku-4-5-20251001',
      displayName: 'Haiku',
      description: 'Haiku 4.5 · Fastest for quick answers · $1/$5 per Mtok',
    },
  ])

  assert.ok(parsed)
  assert.equal(parsed.defaultModel, 'opus[1m]')
  assert.equal(parsed.defaultFastModel, 'haiku')
  assert.deepEqual(parsed.models.map((m) => ({ id: m.id, label: m.label, description: m.description, recommendedFor: m.recommendedFor })), [
    {
      id: 'opus[1m]',
      label: 'Opus 4.6 with 1M context',
      description: 'For complex work and everyday tasks · $5/$25 per Mtok',
      recommendedFor: ['big'],
    },
    {
      id: 'claude-sonnet-4-6',
      label: 'Sonnet 4.6',
      description: 'Legacy',
      recommendedFor: undefined,
    },
    {
      id: 'claude-sonnet-4-6[1m]',
      label: 'Sonnet 4.6 (1M context)',
      description: 'Sonnet 4.6 for long sessions · $3/$15 per Mtok',
      recommendedFor: undefined,
    },
    {
      id: 'haiku',
      label: 'Haiku 4.5',
      description: 'Fastest for quick answers · $1/$5 per Mtok',
      recommendedFor: ['small'],
    },
  ])
})

test('parseClaudeInitModels handles older Claude Code output without resolvedModel or a separate default row', () => {
  const parsed = parseClaudeInitModels([
    {
      value: 'default',
      displayName: 'Default (recommended)',
      description: 'Opus 4.6 · Most capable for complex work',
    },
    {
      value: 'sonnet',
      displayName: 'Sonnet',
      description: 'Sonnet 4.6 · Best for everyday tasks',
    },
    {
      value: 'haiku',
      displayName: 'Haiku',
      description: 'Haiku 4.5 · Fastest for quick answers',
    },
  ])

  assert.ok(parsed)
  assert.equal(parsed.defaultModel, null)
  assert.equal(parsed.defaultModelLabel, 'Opus 4.6')
  assert.equal(parsed.defaultFastModel, 'haiku')
  assert.deepEqual(parsed.models.map((m) => [m.id, m.label]), [
    ['sonnet', 'Sonnet 4.6'],
    ['haiku', 'Haiku 4.5'],
  ])
})

test('parseClaudeInitModels falls back to resolvedModel when description omits version', () => {
  const parsed = parseClaudeInitModels([
    {
      value: 'opus',
      resolvedModel: 'claude-opus-4-6',
      displayName: 'Opus',
      description: 'Most capable for complex work',
    },
  ])
  assert.ok(parsed)
  assert.equal(parsed.models[0].label, 'Opus (claude-opus-4-6)')
  assert.equal(parsed.models[0].description, 'Most capable for complex work')
})

test('enrichClaudeConfiguredModel resolves [1m] and concrete model ids without changing stored ids', () => {
  const discovered = [
    {
      id: 'opus',
      label: 'Opus 5.5',
      description: 'For complex work',
      resolvedModel: 'claude-opus-5-5',
      supportsFastMode: true,
    },
    {
      id: 'opus-alt[1m]',
      label: 'Opus 4.6 with 1M context',
      description: 'Long context',
      resolvedModel: 'claude-opus-4-6[1m]',
    },
  ]

  assert.deepEqual(enrichClaudeConfiguredModel('opus[1m]', discovered), {
    id: 'opus[1m]',
    label: 'Opus 5.5 (1M context)',
    description: 'For complex work',
    resolvedModel: 'claude-opus-5-5',
    supportsFastMode: true,
  })
  assert.deepEqual(enrichClaudeConfiguredModel('claude-opus-5-5', discovered), {
    id: 'claude-opus-5-5',
    label: 'Opus 5.5',
    description: 'For complex work',
    resolvedModel: 'claude-opus-5-5',
    supportsFastMode: true,
  })
  assert.deepEqual(enrichClaudeConfiguredModel('opus-alt', discovered), {
    id: 'opus-alt',
    label: 'Opus 4.6',
    description: 'Long context',
    resolvedModel: 'claude-opus-4-6',
  })
  assert.deepEqual(enrichClaudeConfiguredModel('unknown-id', discovered), {
    id: 'unknown-id',
    label: 'unknown-id',
  })
})

test('readClaudeInitModels passes --restricted in secure mode and --setting-sources "" in compatibility mode', async () => {
  const argsDir = await mkdtemp(join(tmpdir(), 'cumora-claude-args-'))
  const argsFile = join(argsDir, 'args.json')
  const stub = await stubClaudeInit([{ value: 'opus', displayName: 'Opus', description: 'Opus 5.5 · Complex work' }], { recordArgsFile: argsFile })
  try {
    const secure = await readClaudeInitModels(stub.bin, { PATH: process.env.PATH })
    assert.equal(secure?.length, 1)
    const secureArgs = JSON.parse(await (await import('node:fs/promises')).readFile(argsFile, 'utf8')) as string[]
    assert.ok(secureArgs.includes('--restricted'))
    assert.ok(secureArgs.includes('--strict-mcp-config'))
    assert.ok(secureArgs.includes('--no-session-persistence'))

    const compat = await readClaudeInitModels(stub.bin, { PATH: process.env.PATH, CUMORA_BYOA_ALLOW_UNSANDBOXED: '1' })
    assert.equal(compat?.length, 1)
    const compatArgs = JSON.parse(await (await import('node:fs/promises')).readFile(argsFile, 'utf8')) as string[]
    assert.equal(compatArgs.includes('--restricted'), false)
    assert.ok(compatArgs.includes('--setting-sources'))
  } finally {
    await stub.cleanup()
    await rm(argsDir, { recursive: true, force: true })
  }
})

test('discoverEngineModelCatalog probes first-party Claude Code and enriches settings.json defaults', async () => {
  const configDir = await mkdtemp(join(tmpdir(), 'cumora-claude-settings-'))
  await writeFile(join(configDir, 'settings.json'), JSON.stringify({ model: 'opus[1m]' }), 'utf8')
  const stub = await stubClaudeInit([
    { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)', description: 'Use the default model (currently Opus 5.5) · $4/$20 per Mtok' },
    { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus', description: 'Opus 5.5 · For complex work · $4/$20 per Mtok', supportsFastMode: true },
    { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet', description: 'Sonnet 5.5 · Everyday tasks · $2/$10 per Mtok' },
    { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku', description: 'Haiku 5.5 · Quick answers · $0.10/$0.50 per Mtok' },
  ])
  try {
    const catalog = await discoverEngineModelCatalog('claude', stub.bin, true, {
      PATH: process.env.PATH,
      CLAUDE_CONFIG_DIR: configDir,
    })
    assert.equal(catalog.source, 'protocol')
    assert.equal(catalog.trustedModels, true)
    assert.equal(catalog.defaultModel, 'opus[1m]')
    assert.equal(catalog.defaultFastModel, 'haiku')
    assert.deepEqual(catalog.models.map((m) => [m.id, m.label]), [
      ['opus[1m]', 'Opus 5.5 (1M context)'],
      ['opus', 'Opus 5.5'],
      ['sonnet', 'Sonnet 5.5'],
      ['haiku', 'Haiku 5.5'],
    ])
  } finally {
    await stub.cleanup()
    await rm(configDir, { recursive: true, force: true })
  }
})

test('discoverEngineModelCatalog avoids duplicating opus[1m] when Claude Code already lists it', async () => {
  const configDir = await mkdtemp(join(tmpdir(), 'cumora-claude-1m-'))
  await writeFile(join(configDir, 'settings.json'), JSON.stringify({ model: 'opus[1m]' }), 'utf8')
  const stub = await stubClaudeInit([
    { value: 'default', resolvedModel: 'claude-opus-4-6[1m]', displayName: 'Default (recommended)', description: 'Use the default model (currently Opus 4.6 (1M context))' },
    { value: 'opus[1m]', resolvedModel: 'claude-opus-4-6[1m]', displayName: 'Opus (1M context)', description: 'Opus 4.6 with 1M context · Complex work' },
    { value: 'sonnet', resolvedModel: 'claude-sonnet-4-6', displayName: 'Sonnet', description: 'Sonnet 4.6 · Everyday tasks' },
    { value: 'haiku', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku', description: 'Haiku 4.5 · Quick answers' },
  ])
  try {
    const catalog = await discoverEngineModelCatalog('claude', stub.bin, true, {
      PATH: process.env.PATH,
      CLAUDE_CONFIG_DIR: configDir,
    })
    assert.equal(catalog.defaultModel, 'opus[1m]')
    assert.deepEqual(catalog.models.map((m) => [m.id, m.label]), [
      ['opus[1m]', 'Opus 4.6 with 1M context'],
      ['sonnet', 'Sonnet 4.6'],
      ['haiku', 'Haiku 4.5'],
    ])
  } finally {
    await stub.cleanup()
    await rm(configDir, { recursive: true, force: true })
  }
})

test('discoverEngineModelCatalog falls back to aliases on cold failure and marks stale on refresh failure', async () => {
  const configDir = await mkdtemp(join(tmpdir(), 'cumora-claude-fallback-'))
  await writeFile(join(configDir, 'settings.json'), JSON.stringify({ model: 'opus[1m]' }), 'utf8')
  const stateFile = join(configDir, 'state.json')
  const script = join(configDir, 'claude.cjs')
  const bin = join(configDir, process.platform === 'win32' ? 'claude.cmd' : 'claude')
  await writeFile(script, `
const fs = require('node:fs')
const state = JSON.parse(fs.readFileSync(${JSON.stringify(stateFile)}, 'utf8'))
if (state.fail) process.exit(1)
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  let msg
  try { msg = JSON.parse(line) } catch { return }
  if (msg.type === 'control_request') {
    process.stdout.write(JSON.stringify({
      type: 'control_response',
      response: { subtype: 'success', request_id: msg.request_id, response: { models: state.models } },
    }) + '\\n')
  }
})
`)
  await writeFile(bin, process.platform === 'win32'
    ? `@echo off\r\n"${process.execPath}" "%~dp0claude.cjs" %*\r\n`
    : `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`, { mode: 0o755 })
  const env = { PATH: process.env.PATH, CLAUDE_CONFIG_DIR: configDir }
  try {
    // Cold failure: falls back to configured id + alias presets.
    await writeFile(stateFile, JSON.stringify({ fail: true }))
    const fallback = await discoverEngineModelCatalog('claude', bin, true, env)
    assert.equal(fallback.source, 'cli')
    assert.equal(fallback.trustedModels, true)
    assert.deepEqual(fallback.models.map((m) => [m.id, m.label]), [
      ['opus[1m]', 'opus[1m]'],
      ['opus', 'Opus'],
      ['sonnet', 'Sonnet'],
      ['haiku', 'Haiku'],
    ])

    // Live probe succeeds: picks up real model names.
    await writeFile(stateFile, JSON.stringify({
      fail: false,
      models: [
        { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus', description: 'Opus 5.5 · Complex work' },
        { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku', description: 'Haiku 5.5 · Quick answers' },
      ],
    }))
    const live = await discoverEngineModelCatalog('claude', bin, true, env)
    assert.equal(live.source, 'protocol')
    assert.equal(live.stale, undefined)
    assert.deepEqual(live.models.map((m) => [m.id, m.label]), [
      ['opus[1m]', 'Opus 5.5 (1M context)'],
      ['opus', 'Opus 5.5'],
      ['haiku', 'Haiku 5.5'],
    ])

    // Transient refresh failure after success retains live names and marks stale.
    await writeFile(stateFile, JSON.stringify({ fail: true }))
    const stale = await discoverEngineModelCatalog('claude', bin, true, env)
    assert.equal(stale.stale, true)
    assert.deepEqual(stale.models.map((m) => [m.id, m.label]), [
      ['opus[1m]', 'Opus 5.5 (1M context)'],
      ['opus', 'Opus 5.5'],
      ['haiku', 'Haiku 5.5'],
    ])

    // Custom endpoint never borrows first-party Claude probe models.
    const customDir = join(configDir, 'custom')
    await mkdir(customDir)
    const custom = await discoverEngineModelCatalog('claude', bin, true, {
      PATH: process.env.PATH,
      CLAUDE_CONFIG_DIR: customDir,
      ANTHROPIC_BASE_URL: 'https://provider.example.test',
    })
    assert.deepEqual(custom.models, [])
    assert.equal(custom.prefersLocalDefault, true)
  } finally {
    await rm(configDir, { recursive: true, force: true })
  }
})
