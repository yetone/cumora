/**
 * What Mail shows for addresses, as pure functions over the strings the
 * server stores: "Name <addr@host>" or a bare "addr@host". Imports no store,
 * so tests load it in node.
 */
import type { LastEmail } from '@/types'

export interface Mailbox {
  /** The display name the sender wrote, or null. Mail from outside the
   *  workspace can claim any name, so the address always shows beside it. */
  name: string | null
  /** Lowercased, like the server's parseAddress. */
  addr: string
}

export function parseMailbox(raw: string): Mailbox {
  const m = /^\s*(?:"?([^"<]*?)"?\s*)?<([^>]+)>\s*$/.exec(raw)
  if (m) return { name: (m[1] ?? '').trim() || null, addr: m[2].trim().toLowerCase() }
  return { name: null, addr: raw.trim().toLowerCase() }
}

/** The name a mailbox carries, else its address. A name that looks like an
 *  address shows the real address instead: `"ceo@corp.example" <x@evil.example>`
 *  reads as x@evil.example, not as the address it imitates. */
export function displayOf(p: Mailbox): string {
  return p.name && !p.name.includes('@') ? p.name : p.addr
}

export function shownName(raw: string): string {
  return displayOf(parseMailbox(raw))
}

/** Who a mailbox row names: the sender of mail that came in, the recipients
 *  of mail that went out. */
export function counterpart(last: LastEmail): { out: boolean; names: string[] } {
  return last.direction === 'in'
    ? { out: false, names: [shownName(last.from)] }
    : { out: true, names: last.to.map(shownName) }
}

/** Who a reply in the thread reaches. The server answers the thread's latest
 *  mail to everyone on it but the replier, splitting them into To and Cc
 *  (replyInEmailConversation); this is the same set. `self` holds the
 *  replier's Cumora address and sign-in email, either of which the latest
 *  mail may name. */
export function replyAudience(latest: { from: string; to: string[]; cc: string[] }, self: readonly string[]): Mailbox[] {
  const seen = new Set(self.map((s) => s.toLowerCase()))
  const out: Mailbox[] = []
  for (const raw of [latest.from, ...latest.to, ...latest.cc]) {
    const p = parseMailbox(raw)
    if (!p.addr || seen.has(p.addr)) continue
    seen.add(p.addr)
    out.push(p)
  }
  return out
}
