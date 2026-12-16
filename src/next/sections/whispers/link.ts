import { href } from '../../router'

export const WHISPER_AGENTS = 'agent'

export function whispersHref(agentIds: readonly string[], id: string | null = null): string {
  return href({ section: 'whispers', id, params: { [WHISPER_AGENTS]: agentIds.join(',') } })
}
