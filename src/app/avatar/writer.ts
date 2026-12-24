import type { Attrs } from './mascot'

export type Write = (attrs: Attrs) => void

/** Changes the attributes of a node, and leaves out one that keeps its value. */
export function writer(node: Element): Write {
  const held: Attrs = {}
  return (attrs) => {
    for (const k in attrs) {
      if (held[k] === attrs[k]) continue
      held[k] = attrs[k]
      node.setAttribute(k, String(attrs[k]))
    }
  }
}
