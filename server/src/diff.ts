const MAX_LCS_CELLS = 1_000_000

function commonPairs(a: readonly string[], b: readonly string[]): Array<[number, number]> {
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let endA = a.length
  let endB = b.length
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) { endA--; endB-- }

  const pairs: Array<[number, number]> = []
  for (let i = 0; i < start; i++) pairs.push([i, i])
  const n = endA - start
  const m = endB - start
  if (n > 0 && m > 0 && n * m <= MAX_LCS_CELLS) {
    const w = m + 1
    const t = new Uint16Array((n + 1) * w)
    for (let i = n - 1; i >= 0; i--) {
      for (let j = m - 1; j >= 0; j--) {
        t[i * w + j] = a[start + i] === b[start + j]
          ? t[(i + 1) * w + j + 1] + 1
          : Math.max(t[(i + 1) * w + j], t[i * w + j + 1])
      }
    }
    let i = 0
    let j = 0
    while (i < n && j < m) {
      if (a[start + i] === b[start + j]) { pairs.push([start + i, start + j]); i++; j++ }
      else if (t[(i + 1) * w + j] >= t[i * w + j + 1]) i++
      else j++
    }
  }
  for (let k = 0; endA + k < a.length; k++) pairs.push([endA + k, endB + k])
  return pairs
}

type Seg = ['=' | '-' | '+', string]

export function diffLines(a: string, b: string): Seg[] {
  const la = a.split('\n')
  const lb = b.split('\n')
  const segs: Seg[] = []
  let i = 0
  let j = 0
  for (const [pi, pj] of commonPairs(la, lb)) {
    while (i < pi) segs.push(['-', la[i++]])
    while (j < pj) segs.push(['+', lb[j++]])
    segs.push(['=', la[pi]])
    i++
    j++
  }
  while (i < la.length) segs.push(['-', la[i++]])
  while (j < lb.length) segs.push(['+', lb[j++]])
  return segs
}
