export type CodingEngine = 'claude' | 'codex'
export const CODING_PUBLISH_ACTIONS = ['push', 'pr', 'delete_branch'] as const
export type CodingPublishAction = typeof CODING_PUBLISH_ACTIONS[number]
export type CodingStanding = 'queued' | 'running' | 'waiting' | 'completed' | 'failed' | 'closed'

export interface CodingProject {
  key: string
  label: string
}

export interface CodingSession {
  id: string
  conversationId: string
  agentId: string
  backend: 'byoa' | 't3'
  projectKey: string
  title: string
  standing: CodingStanding
  branch: string | null
  headSha: string | null
  detail: string | null
  link: string | null
  updatedAt: string
}

export type CodingOperation =
  | { kind: 'launch'; prompt: string }
  | { kind: 'send'; prompt: string }
  | { kind: 'cleanup' }
  | { kind: CodingPublishAction; approvedHeadSha: string }

export interface CodingWork {
  id: string
  sessionId: string
  projectKey: string
  projectBinding: string
  engine: CodingEngine
  branch: string
  title: string
  resumeId: string | null
  /** Optional provider profile and model pins mirrored from the managing agent so
   *  coding turns use the same Claude/Codex provider namespace (e.g. providers.json). */
  providerProfile?: string | null
  model?: string | null
  fastModel?: string | null
  operation: CodingOperation
}

export interface CodingWorkResult {
  ok: boolean
  detail: string
  headSha?: string
  resumeId?: string
  link?: string
}

export const codingKey = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/.test(value)

export const codingEngine = (value: unknown): value is CodingEngine => value === 'claude' || value === 'codex'

export const codingSha = (value: unknown): value is string =>
  typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value)

export function codingProjects(value: unknown): CodingProject[] {
  if (!Array.isArray(value) || value.length > 50) throw new Error('expected up to 50 coding projects')
  const keys = new Set<string>()
  return value.map((project) => {
    const { key, label } = project ?? {}
    if (!codingKey(key) || keys.has(key) || typeof label !== 'string' || !label.trim() ||
        label.length > 100 || /[\x00-\x1f\x7f]/.test(label)) throw new Error('invalid coding project')
    keys.add(key)
    return { key, label: label.trim() }
  })
}
