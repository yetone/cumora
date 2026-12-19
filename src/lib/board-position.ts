export function slotPosition(siblings: Array<{ position: number }>, index: number): number {
  const at = Math.max(0, Math.min(index, siblings.length))
  const before = siblings[at - 1]
  const after = siblings[at]
  if (before && after) return (before.position + after.position) / 2
  if (before) return before.position + 1000
  if (after) return after.position - 1000
  return 1000
}
