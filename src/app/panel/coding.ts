/**
 * Pure presentation and composer-quote helpers for the room panel's Coding tab
 * (`CodingTab.tsx`), kept DOM-free so unit tests (`tests/coding-panel.test.ts`)
 * can verify grouping, ordering, quoting, and link safety directly.
 */
import type { CodingSession, CodingStanding } from '../../../shared/coding'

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
