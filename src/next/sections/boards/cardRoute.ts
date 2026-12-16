import { getRoute, historyMark, navigate, withRoute } from '../../router'

const mark = (id: string) => `card:${id}`

/** Opening a card from the board pushes a history entry so Back closes it;
 *  switching cards while one is open replaces that entry. */
export function openCard(id: string): void {
  const r = getRoute()
  const open = r.search.get('card')
  if (open === id) return
  const pushed = open === null || historyMark() === mark(open)
  navigate(withRoute(r, { params: { card: id } }), { replace: open !== null, mark: pushed ? mark(id) : undefined })
}

export function closeCard(): void {
  const r = getRoute()
  const open = r.search.get('card')
  if (open !== null && historyMark() === mark(open)) history.back()
  else navigate(withRoute(r, { params: { card: null } }), { replace: true })
}
