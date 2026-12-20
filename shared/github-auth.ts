/** Shared types for web-initiated GitHub authentication on paired BYOA
 *  computers (Device Flow browser login + Personal Access Token) and the
 *  non-secret status reported back via heartbeats. */

export const GITHUB_AUTH_DEVICE_TTL_SECONDS = 1020
export const GITHUB_AUTH_PAT_TTL_SECONDS = 120
export const GITHUB_AUTH_PAT_SECRET_TTL_SECONDS = 60
export const GITHUB_AUTH_LOGOUT_TTL_SECONDS = 60
/** A healthy daemon claims or marks a `github.auth` job `running` on its very
 *  first HTTP round-trip before calling GitHub, and `github.auth` has no
 *  heartbeat polling fallback. A job still `queued` past 5s was ignored or lost. */
export const GITHUB_AUTH_QUEUE_TIMEOUT_MS = 5_000

export type ComputerGithubAuthState = 'connected' | 'invalid' | 'not_connected'
export type ComputerGithubAuthSource = 'device' | 'pat' | 'host_gh' | 'none'

export interface ComputerGithubAuthStatus {
  state: ComputerGithubAuthState
  login: string | null
  source: ComputerGithubAuthSource
  error: string | null
  checkedAt: string | null
}

export type GithubAuthJobMode = 'device' | 'pat' | 'logout'
export type GithubAuthJobStatus =
  | 'queued'
  | 'running'
  | 'awaiting_user'
  | 'succeeded'
  | 'failed'
  | 'cancelled'

export interface GithubAuthJob {
  id: string
  mode: GithubAuthJobMode
  status: GithubAuthJobStatus
  userCode?: string
  verificationUri?: string
  expiresAt?: string
  login?: string
  error?: string
}

const GITHUB_LOGIN = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,38}[a-zA-Z0-9])?(?:\[bot\])?$/

function cleanText(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const clean = value.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, max)
  return clean || null
}

function cleanIso(value: unknown): string | null {
  const raw = typeof value === 'string' ? Date.parse(value) : Number.NaN
  return Number.isNaN(raw) ? null : new Date(raw).toISOString()
}

export function sanitizeGithubLogin(value: unknown): string | null {
  const clean = cleanText(value, 64)
  return clean && GITHUB_LOGIN.test(clean) ? clean : null
}

export function sanitizeGithubAuthStatus(raw: unknown): ComputerGithubAuthStatus | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const r = raw as Record<string, unknown>
  const state = r.state === 'connected' || r.state === 'invalid' || r.state === 'not_connected'
    ? r.state
    : null
  if (!state) return null
  const source = r.source === 'device' || r.source === 'pat' || r.source === 'host_gh' || r.source === 'none'
    ? r.source
    : 'none'
  return {
    state,
    login: sanitizeGithubLogin(r.login),
    source,
    error: cleanText(r.error, 300),
    checkedAt: cleanIso(r.checkedAt),
  }
}
