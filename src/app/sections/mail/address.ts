import { useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { api } from '@/api/client'
import { useAuth } from '@/stores/auth'
import { useParticipants } from '@/stores/participants'
import type { NameOf } from './model'

/** The participants' names by the addresses they carry: an agent's Cumora
 *  address, a person's Cumora address or sign-in email. Selected as flat
 *  pairs, so a status change elsewhere in the roster renders nothing. */
export function useNameOf(): NameOf {
  const pairs = useParticipants(useShallow((s) => Object.values(s.byId).flatMap((p) => (p.email ? [p.email.toLowerCase(), p.name] : []))))
  return useMemo(() => {
    const names = new Map<string, string>()
    for (let i = 0; i < pairs.length; i += 2) names.set(pairs[i], pairs[i + 1])
    return (addr) => names.get(addr)
  }, [pairs])
}

/** The viewer's mail address in the active workspace: `null` when the server
 *  has no mail domain, `undefined` while it loads or after a failed read (the
 *  server still sends from it; the screen just cannot name it). */
export type MailAddress = string | null | undefined

/** One read per person and workspace; a failed read is tried again on the
 *  next mount. */
const reads = new Map<string, Promise<string | null>>()

export function useMailAddress(): MailAddress {
  const user = useAuth((s) => s.user?.id ?? null)
  const company = useAuth((s) => s.activeCompanyId)
  const key = user && company ? `${user}:${company}` : null
  const [read, setRead] = useState<{ key: string; address: string | null } | null>(null)
  useEffect(() => {
    if (!key) return
    let live = true
    let pending = reads.get(key)
    if (!pending) {
      pending = api.emailAddress().then((r) => r.address)
      reads.set(key, pending)
    }
    pending.then(
      (address) => { if (live) setRead({ key, address }) },
      (e) => {
        reads.delete(key)
        console.warn('[mail] address read failed', e)
      },
    )
    return () => { live = false }
  }, [key])
  return read && read.key === key ? read.address : undefined
}
