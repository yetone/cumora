/**
 * Pure presentation and composer-quote helpers for the room panel's Coding tab
 * (`CodingTab.tsx`), kept DOM-free so unit tests (`tests/coding-panel.test.ts`)
 * can verify grouping, ordering, quoting, and link safety directly.
 */
import { computeCodingElapsedMs, type CodingSession, type CodingStanding } from '../../../shared/coding'

export const STANDING_ORDER: readonly CodingStanding[] = [
  'waiting',
  'running',
  'queued',
  'completed',
  'failed',
]

export interface CodingSessionGroup {
  standing: CodingStanding
  sessions: CodingSession[]
}

/** Group open sessions by standing in attention-first order, newest first within
 *  each group. Closed sessions are omitted once their worktree is cleaned up. */
export function groupCodingSessions(sessions: readonly CodingSession[]): CodingSessionGroup[] {
  const buckets = new Map<CodingStanding, CodingSession[]>()
  for (const s of sessions) {
    if (s.standing === 'closed') continue
    const list = buckets.get(s.standing)
    if (list) list.push(s)
    else buckets.set(s.standing, [s])
  }
  const groups: CodingSessionGroup[] = []
  for (const standing of STANDING_ORDER) {
    const list = buckets.get(standing)
    if (!list || list.length === 0) continue
    list.sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    groups.push({ standing, sessions: list })
  }
  return groups
}

/** What quoting a coding session adds to the room's composer draft.
 *  Mentions the managing agent in group rooms (mirroring opgginc/cumora's
 *  `quoteText` so every room agent knows whom the follow-up is for and even a
 *  muted agent wakes); omits the mention in a 1:1 DM. Returns null when the
 *  agent is no longer a member of the room. */
export function quoteSessionText(
  session: Pick<CodingSession, 'id' | 'agentId'>,
  room: { kind: string; members: string[] } | undefined,
): string | null {
  if (!room?.members.includes(session.agentId)) return null
  return `${room.kind === 'direct' ? '' : `@${session.agentId} `}coding ${session.id}`
}

/** Append a quote token onto an existing composer draft without clobbering typed text. */
export function appendQuoteToDraft(currentText: string, token: string): string {
  const trimmed = currentText.trimEnd()
  if (!trimmed) return `${token} `
  if (trimmed.includes(token)) return currentText
  return `${trimmed}\n${token} `
}

export function shortSha(sha: string | null): string | null {
  return sha ? sha.slice(0, 8) : null
}

/** Custom-scheme desktop links (`t3code:`) must open in the same window so the
 *  desktop WebView hands them to the OS handler instead of dropping a popup. */
export function isCustomSchemeLink(url: string): boolean {
  return /^t3code(?:-[a-z]+)?:/i.test(url)
}

export function isPullRequestLink(url: string): boolean {
  return /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+/i.test(url)
}

export function isCodingSessionLive(standing: CodingStanding): boolean {
  return standing === 'running' || standing === 'queued' || standing === 'waiting'
}

export function isCodingSessionTerminal(standing: CodingStanding): boolean {
  return standing === 'completed' || standing === 'failed' || standing === 'closed'
}

/** Resolve elapsed duration for display: live sessions tick against `nowMs`;
 *  terminal sessions use frozen `finishedAt - startedAt` (or server `elapsedMs`). */
export function sessionElapsedMs(
  session: Pick<CodingSession, 'standing' | 'startedAt' | 'finishedAt' | 'updatedAt' | 'elapsedMs'>,
  nowMs?: number,
): number | null {
  const computed = computeCodingElapsedMs(session, nowMs)
  if (computed !== null) return computed
  return typeof session.elapsedMs === 'number' && Number.isFinite(session.elapsedMs)
    ? Math.max(0, session.elapsedMs)
    : null
}

/** Show `detail` separately only when it adds information beyond `recentOutput`. */
export function shouldShowDetailSeparate(detail: string | null, recentOutput: string | null): boolean {
  const d = detail?.trim() ?? ''
  if (!d) return false
  return d !== (recentOutput?.trim() ?? '')
}

/** Widen any half-width fact that would sit alone on a two-column row. */
export function fullCodingFacts<T extends { wide?: boolean }>(facts: readonly T[]): T[] {
  let column = 0
  return facts.map((f, i) => {
    const alone = !f.wide && column === 0 && (!facts[i + 1] || !!facts[i + 1].wide)
    column = f.wide || alone ? 0 : 1 - column
    return alone ? { ...f, wide: true } : f
  })
}
