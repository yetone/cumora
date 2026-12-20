import type { ComputerCapability } from '../../../../shared/host-info.js'

/** Wire protocol shared by the API server and the standalone Computer daemon. */
export type ComputerControlEvent =
  /** Opaque nudge only; the daemon pulls full coding work over authenticated HTTPS. */
  | { kind: 'coding.work'; id: string; at: number }
  /** Targeted stop/force-kill signal for a single running coding session work item. */
  | { kind: 'coding.control'; id: string; at: number; action: 'stop' | 'kill'; sessionId: string; workId: string }
  | { kind: 'engine.detect'; id: string; at: number }
  /** `engine` names what to update; the daemon derives the command itself. */
  | { kind: 'engine.update'; id: string; at: number; engine: string }
  | { kind: 'security.mode'; id: string; at: number; unsandboxed: boolean }
  | { kind: 'network.mode'; id: string; at: number; networkAllowed: boolean }
  /** Opaque nudge only; PAT secrets are never carried on the control stream. */
  | { kind: 'github.auth'; id: string; at: number; action: 'device' | 'pat' | 'logout' | 'cancel' }

type ControlEventsMatchCapabilities =
  Exclude<ComputerControlEvent['kind'], ComputerCapability> extends never
    ? Exclude<ComputerCapability, ComputerControlEvent['kind']> extends never
      ? true
      : never
    : never
const CONTROL_EVENTS_MATCH_CAPABILITIES: ControlEventsMatchCapabilities = true
void CONTROL_EVENTS_MATCH_CAPABILITIES

const ENGINE_ID = /^[a-z][a-z0-9-]{0,31}$/
const SAFE_ID = /^[a-zA-Z0-9_-]{1,128}$/
const GITHUB_AUTH_ACTIONS = new Set(['device', 'pat', 'logout', 'cancel'])
const CODING_CONTROL_ACTIONS = new Set(['stop', 'kill'])
// Strictly lowercase dotted/hyphenated identifiers: rejects tokens (ghp_...,
// github_pat_...), spaces, control characters, and arbitrary payload text.
const SAFE_EVENT_KIND = /^[a-z][a-z0-9.-]{0,63}$/

export function describeUnrecognizedControlEventKind(
  sseEvent: string | undefined,
  rawData: string | undefined,
): string {
  if (rawData) {
    try {
      const parsed = JSON.parse(rawData) as { kind?: unknown } | null
      if (parsed && typeof parsed === 'object' && typeof parsed.kind === 'string') {
        const trimmed = parsed.kind.trim()
        if (SAFE_EVENT_KIND.test(trimmed)) return trimmed
      }
    } catch { /* malformed JSON */ }
  }
  if (typeof sseEvent === 'string') {
    const trimmed = sseEvent.trim()
    if (SAFE_EVENT_KIND.test(trimmed)) return trimmed
  }
  return 'unknown'
}

export function formatUnrecognizedControlEventWarning(
  sseEvent: string | undefined,
  rawData: string | undefined,
): string {
  return `[computer] ignoring unrecognized control event (${describeUnrecognizedControlEventKind(sseEvent, rawData)}) — daemon may need updating`
}

export function parseComputerControlEvent(raw: string): ComputerControlEvent | null {
  try {
    const value = JSON.parse(raw) as {
      kind?: unknown; id?: unknown; at?: unknown; engine?: unknown
      unsandboxed?: unknown; networkAllowed?: unknown; action?: unknown
      sessionId?: unknown; workId?: unknown
    } | null
    if (!value) return null
    const { kind, id, at } = value
    if (typeof id !== 'string' || !id || typeof at !== 'number' || !Number.isFinite(at)) return null
    if (kind === 'engine.detect' || kind === 'coding.work') return { kind, id, at }
    if (
      kind === 'coding.control' &&
      typeof value.action === 'string' && CODING_CONTROL_ACTIONS.has(value.action) &&
      typeof value.sessionId === 'string' && SAFE_ID.test(value.sessionId) &&
      typeof value.workId === 'string' && SAFE_ID.test(value.workId)
    ) {
      return {
        kind, id, at,
        action: value.action as 'stop' | 'kill',
        sessionId: value.sessionId,
        workId: value.workId,
      }
    }
    if (kind === 'security.mode' && typeof value.unsandboxed === 'boolean') {
      return { kind, id, at, unsandboxed: value.unsandboxed }
    }
    if (kind === 'network.mode' && typeof value.networkAllowed === 'boolean') {
      return { kind, id, at, networkAllowed: value.networkAllowed }
    }
    if (kind === 'github.auth' && typeof value.action === 'string' && GITHUB_AUTH_ACTIONS.has(value.action)) {
      return { kind, id, at, action: value.action as 'device' | 'pat' | 'logout' | 'cancel' }
    }
    const { engine } = value
    // Only a plain engine id crosses the wire: the daemon picks the command, so
    // a payload can never smuggle one in.
    if (kind === 'engine.update' && typeof engine === 'string' && ENGINE_ID.test(engine)) {
      return { kind, id, at, engine }
    }
    return null
  } catch {
    return null
  }
}
