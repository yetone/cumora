import type { BoardCard, BoardSnapshot } from '@/types'

const NO_CARDS: BoardCard[] = []

export function cardsIn(snap: BoardSnapshot | undefined, columnId: string): BoardCard[] {
  if (!snap) return NO_CARDS
  return snap.cards.filter((c) => c.columnId === columnId).sort((a, b) => a.position - b.position)
}

export interface Span { start: number; end: number }

export function nearest(spans: Span[], at: number): number {
  let best = -1
  let bestGap = Number.POSITIVE_INFINITY
  spans.forEach((s, i) => {
    const gap = at < s.start ? s.start - at : at > s.end ? at - s.end : 0
    if (gap < bestGap) { bestGap = gap; best = i }
  })
  return best
}

export function dropSlot(cards: Span[], y: number): number {
  return cards.filter((c) => (c.start + c.end) / 2 < y).length
}

export function dropLine(cards: Span[], slot: number, gap: number): number {
  if (cards.length === 0) return gap / 2
  return slot === 0 ? cards[0].start - gap / 2 : cards[Math.min(slot, cards.length) - 1].end + gap / 2
}

export function nudgeTarget(columnIds: string[], counts: Record<string, number>, from: string, index: number, dCol: number, dIdx: number): { to: string; index: number } | null {
  if (dCol !== 0) {
    const to = columnIds[columnIds.indexOf(from) + dCol]
    return to ? { to, index: counts[to] ?? 0 } : null
  }
  const next = index + dIdx
  return next >= 0 && next < (counts[from] ?? 0) ? { to: from, index: next } : null
}
