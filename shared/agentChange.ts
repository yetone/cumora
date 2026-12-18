/** The card answer's option for each decision on an agent request. */
export const APPROVED = 0
export const REJECTED = 1

export type AgentChangeState = 'open' | 'approved' | 'rejected'

/** Where an agent request stands. */
export function agentChangeState(card: { answer: { option: number | null } | null }): AgentChangeState {
  if (!card.answer) return 'open'
  return card.answer.option === REJECTED ? 'rejected' : 'approved'
}

/** GET /api/asks/:messageId/request: the style lines a request changes, against
 *  the agent's style as it is now, as `+ line` and `- line` (all of a new
 *  agent's style as `+` lines), with secrets masked; null when the request
 *  leaves the style. */
export interface AgentRequestStyle {
  style: string[] | null
}
