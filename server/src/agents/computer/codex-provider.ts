import { createHash } from 'node:crypto'
import { closeSync, existsSync, fstatSync, openSync, readSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, resolve } from 'node:path'
import { CODEX_RUNTIME_CONFIG_ARGS, codexRuntimeEnv, codexRuntimeHome } from './codex-runtime.js'
import { readCodexRpc } from './codex-rpc.js'
import { modelIdOrNull } from './model-id.js'
import type { ProviderCatalogConnection } from './provider-models.js'

/** Codex appends a `[projects."<dir>"]` table to `config.toml` for every folder
 *  opened, so long-lived personal configs routinely pass 1 MiB. */
export const MAX_CODEX_CONFIG_BYTES = 32 * 1024 * 1024
const MAX_CODEX_CONFIG_RPC_BYTES = 160 * 1024 * 1024
const CONFIG_HASH_CHUNK_BYTES = 64 * 1024

export interface CodexProvider {
  args: string[]
  defaultModel: string | null
  prefersLocalDefault: boolean
  connection: ProviderCatalogConnection | null
  catalogFile: string | null
  fingerprint: string
  identity: string
  ignoresOpenAIBaseEnv: boolean
}

interface CodexConfigSnapshot {
  present: boolean
  size: number
  digest: string
}

const cache = new Map<string, Promise<CodexProvider>>()
const ready = new Map<string, CodexProvider>()
const agentRuntimeEnv = new Set(['CUMORA_AGENT_ID', 'CUMORA_AGENT_IPC_DIR', 'CUMORA_AGENT_MCP_SHIM'])
const configReads = new Map<string, Promise<Record<string, unknown> | null>>()

function sourceHome(env: NodeJS.ProcessEnv): string {
  if (existsSync(join(codexRuntimeHome(), 'config.toml'))) return codexRuntimeHome()
  const home = env.CODEX_HOME || join(homedir(), '.codex')
  if (!isAbsolute(home)) throw new Error('Codex configuration home must be absolute')
  return home
}

function readConfigSnapshot(home: string): CodexConfigSnapshot {
  const file = join(home, 'config.toml')
  let fd: number
  try { fd = openSync(file, 'r') }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { present: false, size: 0, digest: '' }
    throw error
  }
  try {
    const info = fstatSync(fd)
    if (!info.isFile()) throw new Error('Codex provider configuration must be a regular file')
    if (info.size > MAX_CODEX_CONFIG_BYTES) throw new Error('Codex provider configuration is too large')
    if (info.size === 0) return { present: false, size: 0, digest: '' }
    const hash = createHash('sha256')
    const chunk = Buffer.allocUnsafe(Math.min(CONFIG_HASH_CHUNK_BYTES, info.size))
    let total = 0
    for (;;) {
      const bytesRead = readSync(fd, chunk, 0, chunk.length, null)
      if (bytesRead === 0) break
      total += bytesRead
      if (total > MAX_CODEX_CONFIG_BYTES) throw new Error('Codex provider configuration is too large')
      hash.update(chunk.subarray(0, bytesRead))
    }
    if (total === 0) return { present: false, size: 0, digest: '' }
    return { present: true, size: total, digest: hash.digest('hex') }
  } finally {
    closeSync(fd)
  }
}

function fingerprintFor(home: string, config: CodexConfigSnapshot, env: NodeJS.ProcessEnv): string {
  return createHash('sha256').update(home).update('\0').update(config.digest).update('\0')
    .update(JSON.stringify(Object.entries(env).sort(([a], [b]) => a.localeCompare(b)))).digest('hex')
}

/** Local hash only: changing credentials/config invalidates caches without publishing them. */
export function codexProviderFingerprint(env: NodeJS.ProcessEnv): string {
  const home = sourceHome(env)
  return fingerprintFor(home, readConfigSnapshot(home), env)
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function strings(value: unknown): Record<string, string> {
  return Object.fromEntries(Object.entries(record(value)).filter((entry): entry is [string, string] =>
    typeof entry[1] === 'string' && entry[1].length <= 4096 && !/[\r\n\0]/.test(entry[1])).slice(0, 64))
}

function toml(value: unknown): string {
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return JSON.stringify(value)
  return `{${Object.entries(record(value)).map(([key, v]) => `${JSON.stringify(key)}=${toml(v)}`).join(',')}}`
}

/** Only connection fields, never commands, hooks, MCP, permissions, profiles or tool settings. */
export function projectCodexProvider(config: Record<string, unknown>, env: NodeJS.ProcessEnv, home: string, fingerprint = ''): CodexProvider {
  const args: string[] = []
  const add = (key: string, value: unknown) => { args.push('-c', `${key}=${toml(value)}`) }
  const providerId = typeof config.model_provider === 'string' ? config.model_provider : 'openai'
  const raw = record(record(config.model_providers)[providerId])
  const provider: Record<string, unknown> = {}
  for (const key of ['name', 'base_url', 'model_catalog_url', 'env_key', 'experimental_bearer_token', 'wire_api']) {
    const value = raw[key]
    if (typeof value === 'string' && value.length <= 4096) provider[key] = value
  }
  for (const key of ['requires_openai_auth', 'supports_websockets']) {
    if (typeof raw[key] === 'boolean') provider[key] = raw[key]
  }
  for (const key of ['http_headers', 'env_http_headers', 'query_params']) {
    const entries = strings(raw[key])
    if (Object.keys(entries).length) provider[key] = entries
  }
  const usesOpenAIEnv = providerId === 'openai' && !raw.base_url && typeof config.openai_base_url !== 'string' && !!env.OPENAI_BASE_URL
  const openaiBase = providerId !== 'openai' ? null
    : typeof config.openai_base_url === 'string' ? config.openai_base_url : env.OPENAI_BASE_URL
  const baseUrl = (typeof raw.base_url === 'string' ? raw.base_url : null) || openaiBase
  if (typeof config.model_provider === 'string') {
    add('model_provider', providerId)
  }
  if (Object.keys(provider).length) {
    add('model_providers', { [providerId]: provider })
  }
  if (openaiBase && providerId === 'openai') add('openai_base_url', openaiBase)
  const defaultModel = modelIdOrNull(typeof config.model === 'string' ? config.model : null)
  if (defaultModel) add('model', defaultModel)
  let catalogFile: string | null = null
  if (typeof config.model_catalog_json === 'string') {
    catalogFile = resolve(home, config.model_catalog_json)
    add('model_catalog_json', catalogFile)
  }
  let connection: ProviderCatalogConnection | null = null
  const headers = strings(provider.http_headers)
  for (const [key, name] of Object.entries(strings(provider.env_http_headers))) {
    if (env[name]) headers[key] = env[name]!
  }
  const token = typeof provider.env_key === 'string' ? env[provider.env_key]
    : typeof provider.experimental_bearer_token === 'string' ? provider.experimental_bearer_token : env.OPENAI_API_KEY
  if (token && !Object.keys(headers).some(key => key.toLowerCase() === 'authorization')) headers.Authorization = `Bearer ${token}`
  if (baseUrl) {
    try {
      const base = new URL(baseUrl)
      if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) throw new Error()
      const explicit = typeof provider.model_catalog_url === 'string' ? new URL(provider.model_catalog_url, base) : null
      // Catalog credentials may never cross to another origin.
      if (explicit && explicit.origin !== base.origin) throw new Error()
      const standard = new URL(base)
      standard.pathname = `${standard.pathname.replace(/\/+$/, '')}/models`
      standard.hash = ''
      const url = explicit ?? standard
      // OAuth-only connections use the engine protocol; do not repurpose login tokens.
      const compatibleApi = !!raw.base_url || usesOpenAIEnv || !!explicit
      if (compatibleApi && (provider.requires_openai_auth !== true || token)) {
        connection = { url: url.href, headers, query: strings(provider.query_params) }
      }
    } catch { /* Invalid/unsupported endpoint: protocol and configured choices remain available. */ }
  }
  const prefersLocalDefault = !!baseUrl || providerId !== 'openai'
  const identity = createHash('sha256').update(JSON.stringify([
    providerId, provider, baseUrl, headers, token,
  ])).digest('hex')
  return { args, defaultModel, prefersLocalDefault, connection, catalogFile, fingerprint, identity,
    ignoresOpenAIBaseEnv: !!raw.base_url || typeof config.openai_base_url === 'string' || providerId !== 'openai' }
}

async function readEffectiveCodexConfig(
  command: string,
  env: NodeJS.ProcessEnv,
  home: string,
  config: CodexConfigSnapshot,
): Promise<Record<string, unknown>> {
  const keyEnv = Object.entries(env).filter(([key]) => !agentRuntimeEnv.has(key)).sort(([a], [b]) => a.localeCompare(b))
  const key = createHash('sha256').update(command).update('\0').update(home).update('\0').update(config.digest).update('\0').update(JSON.stringify(keyEnv)).digest('hex')
  let pending = configReads.get(key)
  if (!pending) {
    // `config/read` emits both `config` and per-key `origins`, which is ~3-4x
    // the TOML size when `[projects."..."]` tables accumulate in config.toml.
    const maxBytes = Math.min(MAX_CODEX_CONFIG_RPC_BYTES, Math.max(8 * 1024 * 1024, config.size * 8))
    const timeoutMs = config.size > 1024 * 1024 ? 20_000 : 10_000
    // Share only the effective-config read; provider projection still uses each agent's environment.
    pending = readCodexRpc(command, [
      ...CODEX_RUNTIME_CONFIG_ARGS,
      '-c', 'features.hooks=false', '-c', 'features.apps=false',
      '-c', 'features.remote_plugin=false', '-c', 'mcp_servers={}',
    ], { ...env, CODEX_HOME: home }, 'config/read', { includeLayers: false }, { maxBytes, timeoutMs })
    configReads.set(key, pending)
    void pending.then(() => {
      if (configReads.get(key) === pending) configReads.delete(key)
    }, () => {
      if (configReads.get(key) === pending) configReads.delete(key)
    })
  }
  const result = await pending
  if (!result || !result.config || typeof result.config !== 'object') {
    throw new Error('Cannot read effective Codex provider configuration; refresh the engine after correcting its configuration')
  }
  return record(result.config)
}

export function cachedCodexProvider(env: NodeJS.ProcessEnv): CodexProvider | undefined {
  const home = sourceHome(env)
  const config = readConfigSnapshot(home)
  const fingerprint = fingerprintFor(home, config, env)
  const cached = ready.get(fingerprint)
  if (cached) return cached
  return config.present ? undefined : projectCodexProvider({}, env, home, fingerprint)
}

export async function prepareCodexProvider(command: string, env: NodeJS.ProcessEnv): Promise<CodexProvider> {
  const home = sourceHome(env)
  const snapshot = readConfigSnapshot(home)
  const fingerprint = fingerprintFor(home, snapshot, env)
  const key = `${command}\0${fingerprint}`
  const existing = cache.get(key)
  if (existing) return existing
  const pending = (async () => {
    let config: Record<string, unknown> = {}
    if (snapshot.present) {
      // Resolve TOML/profiles using the installed engine, with startup integrations disabled.
      config = await readEffectiveCodexConfig(command, env, home, snapshot)
    }
    const projected = projectCodexProvider(config, env, home, fingerprint)
    ready.set(fingerprint, projected)
    if (ready.size > 64) ready.delete(ready.keys().next().value!)
    return projected
  })()
  cache.set(key, pending)
  if (cache.size > 64) cache.delete(cache.keys().next().value!)
  try { return await pending } catch (error) { cache.delete(key); throw error }
}

export async function codexProviderRuntime(command: string, env: NodeJS.ProcessEnv) {
  const provider = await prepareCodexProvider(command, env)
  return { provider, env: codexProviderEnv(provider, env) }
}

export function codexProviderEnv(provider: CodexProvider, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const runtime = codexRuntimeEnv(env)
  if (provider.ignoresOpenAIBaseEnv) delete runtime.OPENAI_BASE_URL
  return runtime
}
