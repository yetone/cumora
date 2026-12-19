export const SECRET_TTL_MS = 24 * 60 * 60 * 1000
export const SECRET_TAKE_WINDOW_MS = 10 * 60 * 1000
export const MAX_SECRET_BYTES = 16 * 1024

export type SecretState = 'open' | 'sent' | 'taken' | 'expired'

export interface SecretCard {
  answer: { at: string } | null
  takenAt: string | null
}

export function secretState(card: SecretCard, now: number): SecretState {
  if (!card.answer) return 'open'
  if (card.takenAt) return 'taken'
  return Date.parse(card.answer.at) + SECRET_TTL_MS <= now ? 'expired' : 'sent'
}
