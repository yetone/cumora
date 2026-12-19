import { useEffect, useState } from 'react'
import { api } from '@/api/client'
import { useAuth } from '@/stores/auth'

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
