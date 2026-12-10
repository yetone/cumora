/**
 * Nodecode LLM provider - model-prefix routing, like OrcaRouter.
 *
 * Nodecode (https://nodecode.ai/abliterated) is an OpenAI-compatible inference
 * API that natively implements the Responses API (POST /v1/responses,
 * streaming and tool calls included). Opting a model in is a pure base-URL
 * swap, not a translation: an agent prefixes its `model` id with `nodecode/`,
 * e.g. `nodecode/nodecode-cyber-v1`, and the prefix is stripped before the id
 * is sent to Nodecode. Nothing needs translating between the Responses API and
 * Chat Completions the way Novita does (server/src/novita.ts).
 *
 * Mirrors the Novita and OrcaRouter convention: `isNodecodeModel` gates the
 * route in llm.ts's `withProviderRouting`, and an unset key degrades to the
 * tenant's normal client instead of failing the run.
 */
import OpenAI from 'openai'
import { env } from './env.js'

export const NODECODE_MODEL_PREFIX = 'nodecode/'

export function isNodecodeModel(model: string | null | undefined): boolean {
  return typeof model === 'string' && model.startsWith(NODECODE_MODEL_PREFIX)
}

export function stripNodecodePrefix(model: string): string {
  return model.slice(NODECODE_MODEL_PREFIX.length)
}

let _nodecodeClient: OpenAI | null = null
/** Test-only override for the underlying Nodecode client - lets unit tests
 *  assert the prefix-strip + forward logic without a real NODECODE_API_KEY or
 *  network access. Production code never sets this. */
let testNodecodeClientOverride: OpenAI | null = null
export function __setNodecodeClientOverrideForTesting(client: OpenAI | null): void {
  testNodecodeClientOverride = client
}
export function nodecodeClient(): OpenAI {
  if (testNodecodeClientOverride) return testNodecodeClientOverride
  if (!_nodecodeClient) {
    _nodecodeClient = new OpenAI({
      apiKey: env.NODECODE_API_KEY,
      baseURL: env.NODECODE_BASE_URL,
    })
  }
  return _nodecodeClient
}

/** Route a single `responses.create` call to Nodecode. The model prefix is
 *  stripped before the id is forwarded; everything else passes through
 *  untouched because Nodecode speaks the Responses API natively. */
export function nodecodeResponsesCreate(
  args: { model?: string } & Record<string, unknown>,
  opts?: unknown,
): unknown {
  const { model, ...rest } = args
  return nodecodeClient().responses.create(
    { ...rest, model: stripNodecodePrefix(model ?? '') } as never,
    opts as never,
  )
}
