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

/** A participant's name by the lowercased address mail reaches them at. */
export type NameOf = (addr: string) => string | undefined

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

/** How Mail names an address where nothing shows beside it: a participant's
 *  own name, else the address. A header's name is whatever its sender wrote,
 *  so it never stands alone for someone. */
export function shownName(raw: string, nameOf: NameOf): string {
  const { addr } = parseMailbox(raw)
  return nameOf(addr) ?? addr
}

/** Who a mailbox row names: whoever wrote the latest mail, or the people it
 *  went to when the viewer wrote it. An agent's reply leaves Cumora too, so
 *  the author decides, not the direction. A member goes by their own name;
 *  a sender the server tied to no member goes by their address, even one
 *  that belongs to a member, since the server could not tell that the
 *  member sent it. `authorName` is the author's participant name, if loaded. */
export function counterpart(last: LastEmail, me: string | null, authorName: string | undefined, nameOf: NameOf): { out: boolean; names: string[] } {
  if (last.authorId === me) return { out: true, names: last.to.map((raw) => shownName(raw, nameOf)) }
  const from = parseMailbox(last.from)
  if (last.authorId.startsWith('external:')) return { out: false, names: [from.addr] }
  return { out: false, names: [authorName ?? displayOf(from)] }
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
