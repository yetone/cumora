/**
 * The invite token: read from an invite link (`/invite/<token>`, `#invite=`
 * or `?invite=`), and kept in localStorage across the provider round trip,
 * which comes back to a URL without it.
 */
const INVITE_TOKEN_KEY = 'cumora.pending-invite'

/** The link's token, with `clear` to take it out of the address bar. */
export function consumeInviteFromUrl(): { token: string; clear: () => void } | null {
  const url = new URL(window.location.href)
  const replace = (next: string) => { try { history.replaceState(history.state, '', next) } catch { /* sandboxed frame */ } }
  const pathMatch = url.pathname.match(/^\/invite\/([^/?#]+)\/?$/)
  if (pathMatch) {
    return { token: decodeURIComponent(pathMatch[1]), clear: () => replace(`${url.origin}/${url.search}${url.hash}`) }
  }
  const hashParams = new URLSearchParams(url.hash.replace(/^#/, ''))
  const fromHash = hashParams.get('invite')
  if (fromHash) {
    return {
      token: decodeURIComponent(fromHash),
      clear: () => {
        hashParams.delete('invite')
        const rest = hashParams.toString()
        replace(`${url.origin}${url.pathname}${url.search}${rest ? `#${rest}` : ''}`)
      },
    }
  }
  const fromQuery = url.searchParams.get('invite')
  if (fromQuery) {
    return {
      token: decodeURIComponent(fromQuery),
      clear: () => {
        url.searchParams.delete('invite')
        const qs = url.searchParams.toString()
        replace(`${url.origin}${url.pathname}${qs ? `?${qs}` : ''}${url.hash}`)
      },
    }
  }
  return null
}

export function stashPendingInvite(token: string): void {
  try { localStorage.setItem(INVITE_TOKEN_KEY, token) } catch { /* storage off: the link has to be opened again */ }
}

export function getPendingInvite(): string | null {
  try { return localStorage.getItem(INVITE_TOKEN_KEY) } catch { return null }
}

export function clearPendingInvite(): void {
  try { localStorage.removeItem(INVITE_TOKEN_KEY) } catch { /* nothing stored */ }
}
