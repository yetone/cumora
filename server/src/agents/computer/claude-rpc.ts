import { execFile, spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import { versionCommandInvocation } from './cli-version.js'
import type { EngineModelOption } from './model-catalog.js'
import { modelIdOrNull } from './model-id.js'
import { MAX_CATALOG_MODELS } from './provider-models.js'

const DEFAULT_TIMEOUT_MS = 10_000
const DEFAULT_MAX_BYTES = 2 * 1024 * 1024
const INIT_REQUEST_ID = '1'

interface ClaudeInitModelRow {
  value?: unknown
  displayName?: unknown
  description?: unknown
  resolvedModel?: unknown
  supportsFastMode?: unknown
}

export interface ParsedClaudeInitCatalog {
  models: EngineModelOption[]
  defaultModel: string | null
  defaultModelLabel: string | null
  defaultFastModel: string | null
}

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const text = value.replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim()
  return text ? text.slice(0, max) : null
}

/** Split a Claude Code `/model` description on its first display separator
 * (` · `, ` — `, ` – `, or ` - `) without splitting hyphenated model ids. */
function splitFirstSegment(text: string): [string, string | null] {
  const match = /\s+[·—–-]\s+/.exec(text)
  if (!match) return [text, null]
  const head = text.slice(0, match.index).trim()
  const tail = text.slice(match.index + match[0].length).trim()
  return [head, tail || null]
}

/** Extract the parenthetical model name from Claude Code's default description,
 * e.g. `Use the default model (currently Opus 4.6 (1M context)) · $5/$25 per Mtok`,
 * or fall back to a leading versioned segment like `Opus 4.6 · Most capable…`. */
function extractDefaultLabel(description: string): string | null {
  const marker = /\(currently\s+/i.exec(description)
  if (marker) {
    let depth = 1
    const start = marker.index + marker[0].length
    for (let i = start; i < description.length; i++) {
      if (description[i] === '(') depth++
      else if (description[i] === ')') {
        depth--
        if (depth === 0) {
          const inner = cleanText(description.slice(start, i), 160)
          if (inner) return inner
          break
        }
      }
    }
  }
  const [head] = splitFirstSegment(description)
  if (head && /\d/.test(head) && !/^use\s+the\s+default\b/i.test(head) && !/^\$/.test(head)) {
    return cleanText(head, 160)
  }
  return null
}

function deriveClaudeModelDisplay(
  id: string,
  rawDisplayName: string | null,
  rawDescription: string | null,
  resolvedModel: string | null,
): { label: string; description: string | null } {
  if (!rawDisplayName) {
    return { label: resolvedModel ?? id, description: rawDescription }
  }
  const paren = /\s*(\([^)]+\))\s*$/.exec(rawDisplayName)
  const baseName = paren ? rawDisplayName.slice(0, paren.index).trim() : rawDisplayName
  const suffix = paren ? paren[1] : null
  const [firstSeg, restDesc] = rawDescription ? splitFirstSegment(rawDescription) : [null, null]

  // Display names that already carry a version (e.g. `Sonnet 4.6 (1M context)`)
  // stay verbatim; strip the redundant lead from the description when it repeats.
  if (/\d/.test(baseName)) {
    const desc = firstSeg && firstSeg.toLowerCase() === rawDisplayName.toLowerCase()
      ? restDesc
      : rawDescription
    return { label: rawDisplayName, description: desc }
  }

  // Alias display names (e.g. `Opus`, `Opus (1M context)`, `Sonnet`, `Haiku`)
  // carry their versioned name at the start of `/model`'s description.
  if (
    firstSeg
    && /\d/.test(firstSeg)
    && firstSeg.toLowerCase().startsWith(`${baseName.toLowerCase()} `)
  ) {
    const needsSuffix = suffix && !/\b1m\b/i.test(firstSeg) && /\b1m\b/i.test(suffix)
    const label = cleanText(needsSuffix ? `${firstSeg} ${suffix}` : firstSeg, 160) ?? rawDisplayName
    return { label, description: restDesc }
  }

  // If a future/older CLI omits the version from description, surface the
  // concrete model id that the alias resolves to instead of only the alias.
  if (
    resolvedModel
    && /\d/.test(resolvedModel)
    && resolvedModel.toLowerCase() !== id.toLowerCase()
    && resolvedModel.toLowerCase() !== rawDisplayName.toLowerCase()
  ) {
    const label = suffix && /\[1m\]$/i.test(resolvedModel)
      ? cleanText(`${baseName} (${resolvedModel})`, 160) ?? rawDisplayName
      : cleanText(`${rawDisplayName} (${resolvedModel})`, 160) ?? rawDisplayName
    return { label, description: rawDescription }
  }

  return { label: rawDisplayName, description: rawDescription }
}

/** Parse the `models` array from Claude Code's `initialize` control response.
 * Exported so unit tests cover real `/model` shapes without spawning a CLI. */
export function parseClaudeInitModels(rawModels: unknown): ParsedClaudeInitCatalog | null {
  if (!Array.isArray(rawModels)) return null

  let defaultResolved: string | null = null
  let defaultLabel: string | null = null
  const rows: Array<{
    id: string
    rawDisplayName: string | null
    label: string
    description: string | null
    resolvedModel: string | null
    supportsFastMode?: boolean
  }> = []
  const seen = new Set<string>()

  for (const item of rawModels) {
    if (!item || typeof item !== 'object') continue
    const rec = item as ClaudeInitModelRow
    const rawValue = cleanText(rec.value, 160)
    if (!rawValue) continue
    const rawDisplayName = cleanText(rec.displayName, 160)
    const rawDescription = cleanText(rec.description, 320)
    const resolvedModel = typeof rec.resolvedModel === 'string' ? modelIdOrNull(rec.resolvedModel) : null

    if (rawValue.toLowerCase() === 'default') {
      defaultResolved ??= resolvedModel
      if (!defaultLabel && rawDescription) defaultLabel = extractDefaultLabel(rawDescription)
      continue
    }

    const id = modelIdOrNull(rawValue)
    if (!id || seen.has(id)) continue
    seen.add(id)
    const display = deriveClaudeModelDisplay(id, rawDisplayName, rawDescription, resolvedModel)
    rows.push({
      id,
      rawDisplayName,
      label: display.label,
      description: display.description,
      resolvedModel,
      ...(typeof rec.supportsFastMode === 'boolean' ? { supportsFastMode: rec.supportsFastMode } : {}),
    })
    if (rows.length >= MAX_CATALOG_MODELS) break
  }

  if (rows.length === 0 && !defaultResolved && !defaultLabel) return null

  const matchedDefault = (
    defaultResolved
      ? rows.find((row) => row.resolvedModel === defaultResolved && row.id !== defaultResolved)
        ?? rows.find((row) => row.resolvedModel === defaultResolved || row.id === defaultResolved)
      : undefined
  ) ?? (
    defaultLabel
      ? rows.find((row) => row.label.toLowerCase() === defaultLabel.toLowerCase())
      : undefined
  )

  const models: EngineModelOption[] = rows.map((row) => {
    const isDefault = matchedDefault?.id === row.id
    const isPrimaryBig = isDefault
      || /^(?:opus|sonnet)(?:\[1m\])?$/i.test(row.id)
      || (row.rawDisplayName !== null && /^(?:opus|sonnet)(?:\s*\(1m context\))?$/i.test(row.rawDisplayName))
    const isSmall = /^haiku(?:\[1m\])?$/i.test(row.id)
      || (row.rawDisplayName !== null && /^haiku(?:\s*\(1m context\))?$/i.test(row.rawDisplayName))
    const recommendedFor: Array<'big' | 'small'> = []
    if (isPrimaryBig) recommendedFor.push('big')
    if (isSmall) recommendedFor.push('small')
    return {
      id: row.id,
      label: row.label,
      description: row.description,
      ...(row.resolvedModel ? { resolvedModel: row.resolvedModel } : {}),
      ...(recommendedFor.length ? { recommendedFor } : {}),
      ...(typeof row.supportsFastMode === 'boolean' ? { supportsFastMode: row.supportsFastMode } : {}),
    }
  })

  const defaultModel = matchedDefault?.id ?? defaultResolved ?? null
  const defaultModelLabel = matchedDefault ? null : defaultLabel
  const defaultFastModel = models.find((model) => model.id.toLowerCase() === 'haiku')?.id
    ?? models.find((model) => model.recommendedFor?.includes('small'))?.id
    ?? null

  return { models, defaultModel, defaultModelLabel, defaultFastModel }
}

function strip1mSuffix(label: string): string {
  return label.replace(/\s*(?:with\s+1m\s+context|\(1m\s+context\))\s*$/i, '').trim() || label
}

/** Enrich a configured Claude model id (such as `opus[1m]` from settings.json)
 * using the installed Claude Code's discovered catalog, preserving the exact
 * stored id while surfacing the versioned name it resolves to. */
export function enrichClaudeConfiguredModel(
  id: string,
  discovered: readonly EngineModelOption[],
): EngineModelOption {
  const lower = id.toLowerCase()
  const exact = discovered.find((model) => model.id.toLowerCase() === lower)
  if (exact) return exact

  const byResolved = discovered.find((model) => model.resolvedModel?.toLowerCase() === lower)
  if (byResolved) {
    return {
      id,
      label: byResolved.label,
      description: byResolved.description ?? null,
      ...(byResolved.resolvedModel ? { resolvedModel: byResolved.resolvedModel } : {}),
      ...(typeof byResolved.supportsFastMode === 'boolean' ? { supportsFastMode: byResolved.supportsFastMode } : {}),
    }
  }

  if (/\[1m\]$/i.test(id)) {
    const base = id.slice(0, -4).toLowerCase()
    const match = discovered.find((model) =>
      model.id.toLowerCase() === base || model.resolvedModel?.toLowerCase() === base)
    if (match) {
      const label = /\b1m\b/i.test(match.label) ? match.label : `${match.label} (1M context)`
      return {
        id,
        label,
        description: match.description ?? null,
        ...(match.resolvedModel ? { resolvedModel: match.resolvedModel } : {}),
        ...(typeof match.supportsFastMode === 'boolean' ? { supportsFastMode: match.supportsFastMode } : {}),
      }
    }
  } else {
    const with1m = `${lower}[1m]`
    const match = discovered.find((model) =>
      model.id.toLowerCase() === with1m || model.resolvedModel?.toLowerCase() === with1m)
    if (match) {
      return {
        id,
        label: strip1mSuffix(match.label),
        description: match.description ?? null,
        ...(match.resolvedModel
          ? { resolvedModel: match.resolvedModel.replace(/\[1m\]$/i, '') }
          : {}),
        ...(typeof match.supportsFastMode === 'boolean' ? { supportsFastMode: match.supportsFastMode } : {}),
      }
    }
  }

  return { id, label: id }
}

/** Probe Claude Code's local SDK `initialize` control handshake without making
 * an API call or running user hooks/MCP servers. Returns the raw `models` list
 * or `null` when the binary cannot answer. */
export function readClaudeInitModels(
  command: string,
  env: NodeJS.ProcessEnv,
  limits: { timeoutMs?: number; maxBytes?: number } = {},
): Promise<unknown[] | null> {
  return new Promise((resolve) => {
    const unsandboxed = env.CUMORA_BYOA_ALLOW_UNSANDBOXED === '1'
    const args = [
      '-p',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      '--no-session-persistence',
      ...(unsandboxed ? ['--setting-sources', ''] : ['--restricted']),
      '--tools', '',
      '--strict-mcp-config',
      '--disable-slash-commands',
    ]
    const invocation = versionCommandInvocation(command, args)
    let child: ReturnType<typeof spawn>
    try {
      child = spawn(invocation.command, invocation.args, {
        env,
        cwd: tmpdir(),
        stdio: ['pipe', 'pipe', 'ignore'],
        windowsHide: true,
        detached: process.platform !== 'win32',
        windowsVerbatimArguments: invocation.windowsVerbatimArguments === true,
      })
    } catch {
      resolve(null)
      return
    }

    let done = false
    let closed = false
    let lineChunks: Buffer[] = []
    let bytes = 0
    const finish = (value: unknown[] | null) => {
      if (done) return
      done = true
      lineChunks = []
      clearTimeout(timer)
      if (closed) { resolve(value); return }
      const cleanupDeadline = setTimeout(() => {
        resolve(value)
        child.stdin?.destroy()
        child.stdout?.destroy()
        child.unref()
      }, 1500)
      cleanupDeadline.unref()
      child.once('close', () => { clearTimeout(kill); clearTimeout(cleanupDeadline); resolve(value) })
      child.stdin?.end()
      const kill = setTimeout(() => {
        if (!child.pid) return
        if (process.platform === 'win32') {
          execFile('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true }, () => {})
        } else {
          try { process.kill(-child.pid, 'SIGKILL') } catch { /* already exited */ }
        }
      }, 250)
      kill.unref()
    }

    const timer = setTimeout(() => finish(null), limits.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    timer.unref()
    child.stdin?.on('error', () => finish(null))
    child.once('error', () => finish(null))
    child.once('close', () => { closed = true; finish(null) })

    child.stdout?.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
      bytes += buf.length
      if (bytes > (limits.maxBytes ?? DEFAULT_MAX_BYTES)) { finish(null); return }
      let start = 0
      while (!done) {
        const newline = buf.indexOf(0x0a, start)
        if (newline < 0) {
          if (start < buf.length) lineChunks.push(start === 0 ? buf : buf.subarray(start))
          break
        }
        const piece = buf.subarray(start, newline)
        const line = lineChunks.length === 0
          ? piece.toString('utf8')
          : (piece.length ? Buffer.concat([...lineChunks, piece]) : Buffer.concat(lineChunks)).toString('utf8')
        lineChunks = []
        start = newline + 1
        let message: {
          type?: unknown
          response?: {
            subtype?: unknown
            request_id?: unknown
            response?: { models?: unknown }
          }
        }
        try { message = JSON.parse(line) } catch { continue }
        if (message.type !== 'control_response' || message.response?.request_id !== INIT_REQUEST_ID) continue
        const models = message.response.subtype === 'success' ? message.response.response?.models : null
        finish(Array.isArray(models) ? models : null)
      }
    })

    child.stdin?.write(`${JSON.stringify({
      type: 'control_request',
      request_id: INIT_REQUEST_ID,
      request: { subtype: 'initialize' },
    })}\n`)
  })
}
