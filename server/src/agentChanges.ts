import type { Request } from 'express'
import { APPROVED, REJECTED, type AgentRequestStyle } from '../../shared/agentChange.js'
import { InvalidModelIdError, parseModelId } from './agents/computer/model-id.js'
import { resolveComputerAssignment } from './agents/computer/registry.js'
import { AskConflict, MAX_ANSWER, decideAgentAsk, findAsk, type PublicAsk } from './asks.js'
import { pool } from './db/pool.js'
import { diffLines } from './diff.js'
import { requestHash } from './idempotent-create.js'
import { HttpError } from './messages.js'
import { REDACTED, redact } from './redact.js'

export interface AgentFields {
  name: string
  style: string
  engine: string
  model: string | null
}

export interface AgentChangeRequest {
  action: 'create' | 'update'
  agent_id: string | null
  computer_id: string | null
  after: Partial<AgentFields>
  base: Partial<Record<keyof AgentFields, string>>
}

export interface RequestInput {
  action: AgentChangeRequest['action']
  name?: string
  style?: string
  engine?: string
  model?: string
}

export const AGENT_USAGE =
  'usage: agent create <room> --name "<name>" [--engine <engine>|default] [--model <id>|default] (--file <style.md> | -- "<style>")\n' +
  '       agent update <agent_id> <room> [--name "<name>"] [--engine <engine>|default] [--model <id>|default] [--file <style.md> | -- "<style>"]'

export const AGENT_HELP = `${AGENT_USAGE}

\`agent create\` and \`agent update\` ask a workspace owner or admin to create
an agent or to change one. The request goes out as your message in <room>, a
room you are in with an owner or admin in it, with an approval card under it,
and nothing changes until an owner or admin in that room approves it. Their
reply quoting your request says what applied, or that they rejected it and why.

The style is the agent's CLAUDE.md or AGENTS.md body: a create needs one, an
update only when the style changes. In a shell, give it with --file <style.md>;
where --file is not available (the structured cumora tool, a cloud pod), put
it after -- as one argument. The message counts its lines, and
an owner or admin reads them on the card. --engine pins one of the computer's
engines, and default follows the computer's default; a new engine clears the
model pin the request does not set. --model pins a model, and default clears
the pin. A new agent runs on your computer. An update needs only what
changes, and may target you. A name holds only letters, digits, spaces and
- _ . ', at most 64 characters. Never put a secret in a name or style, nor a
hash or random id, which looks like one: a request is refused when either
holds a known key format, a long random or hex string, or a secret word such
as password or token with a value after it, and so is a style that holds the
${REDACTED} mark that stands in for a masked secret, since the secret would
be lost. Say where a secret lives instead, as in "the token in $GITHUB_TOKEN".
--continue and --send-anyway work as in \`cumora reply\`.`

export const AGENT_FLAGS = new Set(['as', 'name', 'engine', 'model', 'continue', 'also', 'send-anyway'])

export const AGENT_FIELDS = ['name', 'style', 'engine', 'model'] as const satisfies ReadonlyArray<keyof AgentFields>

export const MAX_STYLE_BYTES = 100_000
const MIN_STYLE = 10

const isSet = (fields: AgentFields, key: keyof AgentFields, value: unknown): boolean =>
  (key === 'style' ? fields.style.trim() : fields[key]) === value

const masks = (text: string): number => text.split(REDACTED).length - 1

const NAME = /^[\p{L}\p{M}\p{Nd} _.'-]{1,64}$/u
const TOKEN_RUN = /[A-Za-z0-9+/=_.-]{16,}/g
const WORD = /[A-Z]{2,}(?![a-z])|[A-Z]?[a-z]+|\d+|./g
const WORDS = /(?:(?:pass(?:word|wd)|secret(?:[ _-]?key)?|token|api[ _-]?key|private[ _-]?key)(?:_\w{0,40})?\b|비밀번호|암호|토큰|시크릿|API ?키)/
const SECRET_WORD = new RegExp(`${WORDS.source}[\\s"'\`*_~]*(=|:|\\bis\\b|는|은)[\\s*_~]*(["']?)\`?([^\\s"'\`]+)`, 'giu')
const BARE = new RegExp(`${WORDS.source}(?:이|가|을|를)?\\s+\`?([A-Za-z0-9][^\\s"'\`]*)`, 'giu')
const BEARER = /\bbearer\s+`?([^\s"'`]+)/giu
const REFERENCE = /^(?:<|[~.]?\/|\$(?:[A-Z_][A-Z0-9_]*\b|[{(]))/

const credential = (value: string): boolean =>
  (/[^\p{L}\p{M}.,;:!?()'*_~-]/u.test(value) && !value.includes('/')) || (value.length >= 16 && tokenLike(value))

const QUANTITY = /^\d{1,4}(?:[.,]\d{1,2})?(?:\p{Script=Hangul}+|[a-z]{1,3})?[.,;:!?)]*$/u

const bareValue = (value: string): boolean => value.length >= 6 && /\d/.test(value) && !QUANTITY.test(value)

function secretValue(line: string, match: RegExpExecArray): boolean {
  const [, sep, quote, value] = match
  if (REFERENCE.test(value)) return false
  if (sep === '=' || quote !== '') return true
  const goesOn = (): boolean => /\p{L}/u.test(line.slice(match.index + match[0].length))
  if (credential(value)) return !(QUANTITY.test(value) && goesOn())
  return sep === ':' && !goesOn()
}

function tokenLike(run: string): boolean {
  const bare = run.replace(/^[=._-]+|[=._-]+$/g, '')
  const parts = bare.split(/[-_./+]/)
  if (/[A-Za-z]/.test(bare) && parts.some((part) => /^\d{10,}$/.test(part))) return true
  for (const part of parts) {
    if (part.length >= 16 && (part.match(/[a-z](?=\d)|\d(?=[a-z])/gi) ?? []).length >= 2) return true
    const letters = part.replace(/[^A-Za-z]/g, '')
    if (letters.length >= 16 && (letters.match(/[aeiou]/gi) ?? []).length / letters.length < 0.25) return true
  }
  const words = (bare.match(WORD) ?? []).filter((w) => /[A-Za-z]/.test(w))
  return words.length > 0 && words.reduce((sum, w) => sum + w.length, 0) / words.length < 3
}

export function secretShape(text: string): string | null {
  const lines = text.split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const where = lines.length > 1 ? `line ${i + 1} holds` : 'it holds'
    for (const match of line.matchAll(SECRET_WORD)) if (secretValue(line, match)) return `${where} a secret word with a value`
    for (const [, value] of line.matchAll(BARE)) if (bareValue(value)) return `${where} a secret word with a value`
    for (const [, value] of line.matchAll(BEARER)) if (!REFERENCE.test(value) && credential(value)) return `${where} a bearer token`
    for (const [run] of line.matchAll(TOKEN_RUN)) {
      const keyed = run.match(/=([^=]{16,})=*$/)?.[1]
      if ((run.length >= 24 && tokenLike(run)) || (keyed !== undefined && tokenLike(keyed))) return `${where} what looks like a token`
    }
  }
  return null
}

export function checkRequest(input: RequestInput, current: AgentFields | null): { after: Partial<AgentFields> } | { error: string } {
  const after: Partial<AgentFields> = {}
  if (input.name !== undefined) {
    after.name = input.name.trim()
    if (!after.name) return { error: 'the name must not be empty' }
    if (!NAME.test(after.name)) return { error: "the name may hold only letters, digits, spaces and - _ . ', at most 64 characters" }
  } else if (input.action === 'create') {
    return { error: `a create needs --name\n${AGENT_USAGE}` }
  }
  if (input.style !== undefined || input.action === 'create') {
    after.style = (input.style ?? '').trim()
    if (after.style.length < MIN_STYLE) return { error: `the style (--file) must be at least ${MIN_STYLE} characters` }
    if (Buffer.byteLength(after.style) > MAX_STYLE_BYTES) {
      return { error: `the style (--file) must be at most ${MAX_STYLE_BYTES.toLocaleString('en-US')} bytes` }
    }
  }
  if (input.engine !== undefined) {
    after.engine = input.engine.trim().toLowerCase()
    if (!after.engine) return { error: '--engine needs an engine id such as claude, or default' }
  }
  if (input.model !== undefined) {
    try {
      after.model = input.model.trim() === 'default' ? null : parseModelId(input.model) ?? null
    } catch (err) {
      if (err instanceof InvalidModelIdError) return { error: `--model ${input.model} is not a model id` }
      throw err
    }
  }
  for (const key of ['name', 'style'] as const) {
    const value = after[key]
    if (value === undefined) continue
    if (redact(value) !== value) {
      return { error: `the ${key} looks like it holds a secret, which every room the agent speaks in would see; leave it out` }
    }
    const shape = secretShape(value)
    if (shape) {
      return { error: `the ${key} looks like it holds a secret (${shape}), which every room the agent speaks in would see; leave it out` }
    }
    if (masks(value) > masks(current?.[key] ?? '')) {
      return { error: `the ${key} holds ${REDACTED}, which stands in for a masked secret, so the secret would be lost; a person changes it in the agent editor` }
    }
  }
  if (!current) return { after }
  if (after.engine !== undefined && after.engine !== current.engine && after.model === undefined && current.model !== null) after.model = null
  for (const key of AGENT_FIELDS) {
    if (after[key] !== undefined && isSet(current, key, after[key])) delete after[key]
  }
  return { after }
}

interface Target {
  id: string
  fields: AgentFields
  providerProfile: string | null
  computer: { id: string; name: string; engines: string[] } | null
}

export async function loadAgent(companyId: string, agentId: string): Promise<Target | null> {
  const { rows } = await pool.query<{
    name: string; system_prompt: string | null; engine: string | null; engine_inherit: boolean | null; model: string | null
    provider_profile: string | null; computer_id: string | null; computer_name: string | null; available_engines: string[] | null
  }>(
    `SELECT p.name, p.system_prompt, p.engine, p.engine_inherit, p.model, p.provider_profile,
            c.id AS computer_id, c.name AS computer_name, c.available_engines
       FROM participants p
       LEFT JOIN computers c ON c.id = p.computer_id AND c.company_id = p.company_id AND c.revoked_at IS NULL
      WHERE p.id = $1 AND p.company_id = $2 AND p.kind = 'agent' AND p.departed_at IS NULL`,
    [agentId, companyId],
  )
  const r = rows[0]
  if (!r) return null
  return {
    id: agentId,
    fields: {
      name: r.name, style: r.system_prompt ?? '',
      engine: r.engine_inherit !== false || !r.engine ? 'default' : r.engine,
      model: r.model,
    },
    providerProfile: r.provider_profile,
    computer: r.computer_id ? { id: r.computer_id, name: r.computer_name ?? r.computer_id, engines: r.available_engines ?? [] } : null,
  }
}

export async function engineRefusal(
  companyId: string, computer: NonNullable<Target['computer']>, engine: string, who: string,
): Promise<string | null> {
  const inherit = engine === 'default'
  const placed = await resolveComputerAssignment({ companyId, computerId: computer.id, engine: inherit ? undefined : engine, inherit, strictEngine: true })
  if (!placed) {
    return inherit ? `${computer.name} has no engine yet` : `${engine} is not an engine of ${computer.name}; it runs ${computer.engines.join(', ') || 'none yet'}`
  }
  if (placed.inherit !== inherit || (!inherit && placed.engine !== engine)) return `${who} runs on ${computer.name}, which picks its own engine`
  return null
}

export function redactFields(fields: AgentFields): AgentFields {
  return { name: redact(fields.name), style: redact(fields.style), engine: fields.engine, model: fields.model === null ? null : redact(fields.model) }
}

const shown = (key: 'name' | 'engine' | 'model', value: string | null | undefined): string => {
  if (key === 'engine') return value === 'default' ? 'computer default' : String(value)
  if (key === 'model') return value ?? 'default'
  return value || '(none)'
}

export function styleChanges(before: string | null, after: string): string[] {
  const segs = before === null ? after.split('\n').map((line) => ['+', line] as const) : diffLines(before, after).filter(([op]) => op !== '=')
  return segs.map(([op, line]) => `${op} ${line}`)
}

export function requestSummary(question: string, before: AgentFields | null, after: Partial<AgentFields>): string {
  const lines = [question]
  for (const key of ['name', 'engine', 'model'] as const) {
    if (after[key] === undefined || (key === 'name' && !before)) continue
    lines.push(before ? `${key}: ${shown(key, before[key])} → ${shown(key, after[key])}` : `${key}: ${shown(key, after[key])}`)
  }
  if (after.style !== undefined) {
    const changed = styleChanges(before?.style ?? null, after.style)
    const count = before
      ? `+${changed.filter((l) => l.startsWith('+')).length} -${changed.filter((l) => l.startsWith('-')).length} lines`
      : `${changed.length} lines`
    lines.push(`style: ${count}, which an owner or admin reads on the card`)
  }
  return lines.join('\n')
}

type DecisionCode =
  | 'wrong_kind' | 'too_long' | 'not_decider' | 'not_found' | 'decided' | 'rejected_while_applying'
  | 'changed' | 'no_computer' | 'gone' | 'editor_refused'

export class DecisionError extends HttpError {
  constructor(
    status: number,
    readonly code: DecisionCode,
    message: string,
    public ask?: PublicAsk,
    readonly fields?: string[],
  ) { super(status, message) }

  get body() {
    return { error: this.message, code: this.code, ...(this.ask ? { ask: this.ask } : {}), ...(this.fields ? { fields: this.fields } : {}) }
  }
}

export function asDecisionError(e: unknown): DecisionError | null {
  if (e instanceof DecisionError) return e
  if (e instanceof AskConflict) return decided(e.ask)
  if (e instanceof HttpError && e.status === 404) return new DecisionError(404, 'not_found', 'not found')
  return null
}

const decided = (ask: PublicAsk) => new DecisionError(409, 'decided', 'it was approved or rejected first', ask)

export interface Decider { userId: string; companyId: string }

const EDITOR_TIMEOUT_MS = 60_000

async function agentCard({ userId, companyId }: Decider, messageId: string) {
  const { ask, changeRequest } = await findAsk({ messageId, companyId, personId: userId })
  if (!changeRequest) throw new DecisionError(400, 'wrong_kind', `${ask.kind} cards are not agent requests`)
  return { ask, change: changeRequest }
}

export async function agentRequestStyle(who: Decider, messageId: string): Promise<AgentRequestStyle> {
  const { change } = await agentCard(who, messageId)
  if (change.after.style === undefined) return { style: null }
  const target = change.agent_id ? await loadAgent(who.companyId, change.agent_id) : null
  if (change.agent_id && !target) throw new DecisionError(410, 'gone', `@${change.agent_id} no longer exists`)
  return { style: styleChanges(target ? redact(target.fields.style) : null, redact(change.after.style)) }
}

export async function rejectAgentChange(who: Decider, messageId: string, input: unknown): Promise<{ ask: PublicAsk; replyId: string }> {
  const { ask } = await agentCard(who, messageId)
  if (ask.answer) throw decided(ask)
  const given = (input as { reason?: unknown } | null)?.reason
  const reason = typeof given === 'string' ? given.trim() : ''
  if (reason.length > MAX_ANSWER) throw new DecisionError(400, 'too_long', `the reason must be at most ${MAX_ANSWER} characters`)
  const { ask: closed, replyId } = await decideAgentAsk(
    { messageId, companyId: who.companyId, personId: who.userId }, ask.conversationId,
    { body: reason ? `Rejected. ${reason}` : 'Rejected.', option: REJECTED, text: reason || null },
  )
  return { ask: closed, replyId }
}

export async function approveAgentChange(who: Decider, messageId: string, caller: Request): Promise<{ ask: PublicAsk; replyId: string }> {
  const action = { messageId, companyId: who.companyId, personId: who.userId }
  const { ask, change } = await agentCard(who, messageId)
  if (ask.answer) throw decided(ask)
  const result = await applyChange(caller, who.companyId, messageId, change).catch(async (e: unknown) => {
    if (e instanceof DecisionError && e.status === 409) e.ask = (await findAsk(action)).ask
    throw e
  })
  const closed = await decideAgentAsk(action, ask.conversationId, { body: result, option: APPROVED, text: result })
  if (closed.rejectedFirst) {
    throw new DecisionError(409, 'rejected_while_applying',
      `it was rejected while your approval applied, so your reply "${result}" says what changed`, closed.ask)
  }
  return { ask: closed.ask, replyId: closed.replyId }
}

async function callEditor(
  caller: Request, companyId: string, method: 'POST' | 'PUT', path: string, body: unknown,
): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = { 'content-type': 'application/json', 'x-company-id': companyId }
  for (const name of ['authorization', 'x-session-token']) {
    const value = caller.headers[name]
    if (typeof value === 'string') headers[name] = value
  }
  const res = await fetch(`http://127.0.0.1:${caller.socket.localPort}${caller.baseUrl}${path}`, {
    method, headers, body: JSON.stringify(body), signal: AbortSignal.timeout(EDITOR_TIMEOUT_MS),
  })
  const data = await res.json().catch(() => ({})) as Record<string, unknown>
  if (!res.ok) {
    throw new DecisionError(res.status >= 500 ? 502 : res.status, 'editor_refused',
      `the agent editor refused it: ${typeof data.error === 'string' ? data.error : `HTTP ${res.status}`}`)
  }
  return data
}

async function applyChange(caller: Request, companyId: string, messageId: string, change: AgentChangeRequest): Promise<string> {
  try {
    return change.action === 'create'
      ? await applyCreate(caller, companyId, messageId, change)
      : await applyUpdate(caller, companyId, change)
  } catch (err) {
    if (err instanceof DecisionError) throw err
    throw new DecisionError(502, 'editor_refused',
      `the change did not finish (${err instanceof Error ? err.message : String(err)}); approve again to finish it`)
  }
}

async function applyCreate(caller: Request, companyId: string, messageId: string, change: AgentChangeRequest): Promise<string> {
  const { after } = change
  const pinned = after.engine !== undefined && after.engine !== 'default' ? after.engine : undefined
  const created = await callEditor(caller, companyId, 'POST', '/agents', {
    name: after.name, systemPrompt: after.style, computerId: change.computer_id,
    engine: pinned, inherit: !pinned, model: after.model ?? null, requestId: `agent-change:${messageId}`,
  })
  return `Approved: created @${String(created.id)}`
}

async function applyUpdate(caller: Request, companyId: string, change: AgentChangeRequest): Promise<string> {
  const id = change.agent_id as string
  const now = await loadAgent(companyId, id)
  if (!now) throw new DecisionError(410, 'gone', `@${id} no longer exists`)
  const keys = AGENT_FIELDS.filter((k) => change.after[k] !== undefined)
  const drifted = keys.filter((k) => requestHash(now.fields[k]) !== change.base[k] && !isSet(now.fields, k, change.after[k]))
  if (drifted.length > 0) {
    throw new DecisionError(409, 'changed',
      `@${id}'s ${drifted.join(', ')} changed since this request; reject it, or ask the agent to ask again`, undefined, drifted)
  }
  const due = keys.filter((k) => !isSet(now.fields, k, change.after[k]))
  const engineMoves = due.includes('engine')
  if (engineMoves) {
    if (!now.computer) throw new DecisionError(409, 'no_computer', `@${id} has no computer now`)
    const pinned = change.after.engine !== 'default' ? change.after.engine : undefined
    await callEditor(caller, companyId, 'POST', `/agents/${encodeURIComponent(id)}/computer`, {
      computerId: now.computer.id, engine: pinned, inherit: !pinned,
      model: change.after.model !== undefined ? change.after.model : now.fields.model,
      providerProfile: now.providerProfile,
    })
  }
  const profile = Object.fromEntries(due.filter((k) => k === 'name' || k === 'style' || (k === 'model' && !engineMoves))
    .map((k) => [k === 'style' ? 'systemPrompt' : k, change.after[k]]))
  if (Object.keys(profile).length > 0 || !engineMoves) {
    await callEditor(caller, companyId, 'PUT', `/agents/${encodeURIComponent(id)}`, Object.keys(profile).length > 0 ? profile : { name: now.fields.name })
  }
  return `Approved: ${keys.join(', ')} changed for @${id}`
}
