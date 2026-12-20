/**
 * The rows of the account menu that the avatar and the status bar's
 * workspace chip open (MeAvatar.tsx), and of first-run onboarding's workspace
 * menu. Free of React, so the role rules can be tested.
 */
import type { AuthCompany } from '@/stores/auth'

/** Onboarding's workspace button, the desktop account menu, or the phone's,
 *  whose sheet opens Settings from its own header. */
export type AccountMenuKind = 'workspace' | 'desktop' | 'phone'

export type AccountRow =
  | 'sep'
  | { kind: 'switchLabel' }
  | { kind: 'workspace'; company: AuthCompany; active: boolean }
  /** Settings of the active workspace for its owners and admins; a member
   *  sees the same page as the workspace's info. */
  | { kind: 'workspaceSettings'; admin: boolean }
  | { kind: 'invite'; company: AuthCompany }
  | { kind: 'create' }
  | { kind: 'settings' }
  | { kind: 'signOut' }

export function isWorkspaceAdmin(company: AuthCompany | null): boolean {
  return company !== null && (company.role === 'owner' || company.role === 'admin')
}

export function accountRows(companies: AuthCompany[], activeId: string | null, kind: AccountMenuKind): AccountRow[] {
  const active = companies.find((c) => c.id === activeId) ?? companies[0] ?? null
  const admin = isWorkspaceAdmin(active)
  const rows: AccountRow[] = [
    { kind: 'switchLabel' },
    ...companies.map((company) => ({ kind: 'workspace' as const, company, active: company.id === active?.id })),
    'sep',
  ]
  if (active) rows.push({ kind: 'workspaceSettings', admin })
  if (active && admin) rows.push({ kind: 'invite', company: active })
  rows.push({ kind: 'create' })
  if (kind === 'workspace') return rows
  rows.push('sep')
  if (kind === 'desktop') rows.push({ kind: 'settings' })
  rows.push({ kind: 'signOut' })
  return rows
}
