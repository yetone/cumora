/**
 * When an open question leaves the red count. The person sets how long that
 * takes (sections/me/oldAsks.tsx); off, the default, no question ever does.
 * Imports no store, so tests load it in node.
 */
export const OLD_ASKS = 'ui.old_asks'

const UNIT_MS = { hour: 3_600_000, day: 86_400_000 }

export interface OldAsks {
  on: boolean
  n: number
  unit: keyof typeof UNIT_MS
}

const DEFAULT: OldAsks = { on: false, n: 1, unit: 'day' }

const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 1

/** The stored preference. Anything that is not a valid one reads as the default. */
export function oldAsksOf(stored: unknown): OldAsks {
  const s = stored as OldAsks | null | undefined
  return typeof s?.on === 'boolean' && isCount(s.n) && (s.unit === 'hour' || s.unit === 'day') ? s : DEFAULT
}

/** Typed text as a whole number from 1, or null. */
export function countOf(text: string): number | null {
  const n = /^\d+$/.test(text.trim()) ? Number(text) : 0
  return isCount(n) ? n : null
}

/** "2 days", "2일", "2天": in the unit the person picked, never converted. */
export function ageText({ n, unit }: OldAsks, locale: string): string {
  return new Intl.NumberFormat(locale, { style: 'unit', unit, unitDisplay: 'long' }).format(n)
}

/** How long a question stays in the red count, in ms. */
export function redFor({ on, n, unit }: OldAsks): number {
  return on ? n * UNIT_MS[unit] : Infinity
}

/** How many of the questions asked at `times` have been open for `limit` ms or longer. */
export function countOld(times: readonly string[], limit: number, now: number): number {
  return times.filter((at) => now - Date.parse(at) >= limit).length
}
