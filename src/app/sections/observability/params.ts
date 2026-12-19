import type { ApiAgentRunStatus } from '@/api/client'

export type ObservabilityTab = 'traces' | 'workspace' | 'triage' | 'wakes'
export type RunStatusFilter = ApiAgentRunStatus | 'all'

export const OBSERVABILITY_TABS: ObservabilityTab[] = ['traces', 'workspace', 'triage', 'wakes']
export const RUN_STATUS_FILTERS: RunStatusFilter[] = ['all', 'running', 'stalled', 'failed', 'completed', 'skipped']
export const ECONOMICS_HOURS = [6, 24, 72, 168] as const

/** What `/observability`'s query names. A value the screen does not offer
 *  reads as its default, and a default is left out of the URL. */
export interface ObservabilityParams {
  tab: ObservabilityTab
  /** The agent the traces and both cost reports are filtered to; null is every agent. */
  agent: string | null
  status: RunStatusFilter
  hours: number
  run: string | null
  /** The agent whose workspace files show; null is the first agent. */
  workspaceAgent: string | null
  file: string | null
  autoRefresh: boolean
}

function oneOf<T extends string | number>(value: T, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value) ? value : fallback
}

export function observabilityParams(search: URLSearchParams): ObservabilityParams {
  return {
    tab: oneOf(search.get('tab') as ObservabilityTab, OBSERVABILITY_TABS, 'traces'),
    agent: search.get('agent'),
    status: oneOf(search.get('status') as RunStatusFilter, RUN_STATUS_FILTERS, 'all'),
    hours: oneOf(Number(search.get('hours')), ECONOMICS_HOURS, 24),
    run: search.get('run'),
    workspaceAgent: search.get('workspaceAgent'),
    file: search.get('file'),
    autoRefresh: search.get('auto') !== '0',
  }
}

export function observabilityPushed(search: URLSearchParams): boolean {
  const p = observabilityParams(search)
  return (p.tab === 'traces' && p.run !== null) || (p.tab === 'workspace' && p.file !== null)
}

/** The query params that change `/observability` to `next`, defaults left out. */
export function observabilityQuery(next: Partial<ObservabilityParams>): Record<string, string | null> {
  const out: Record<string, string | null> = {}
  if (next.tab !== undefined) out.tab = next.tab === 'traces' ? null : next.tab
  if (next.agent !== undefined) out.agent = next.agent
  if (next.status !== undefined) out.status = next.status === 'all' ? null : next.status
  if (next.hours !== undefined) out.hours = next.hours === 24 ? null : String(next.hours)
  if (next.run !== undefined) out.run = next.run
  if (next.workspaceAgent !== undefined) out.workspaceAgent = next.workspaceAgent
  if (next.file !== undefined) out.file = next.file
  if (next.autoRefresh !== undefined) out.auto = next.autoRefresh ? null : '0'
  return out
}
