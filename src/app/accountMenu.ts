/**
 * The rows of the workspace menu opened from the desktop status bar and
 * first-run onboarding, and of the phone's account sheet (MeAvatar.tsx). Free
 * of React, so the role rules can be tested.
 */
import type { AuthCompany } from '@/stores/auth'

/** Desktop status bar / onboarding workspace menu, or the phone's account
 *  sheet (whose header holds Settings and appearance, leaving Sign out below). */
export type AccountMenuKind = 'workspace' | 'phone'

export type AccountRow =
  | 'sep'
  | { kind: 'switchLabel' }
  | { kind: 'workspace'; company: AuthCompany; active: boolean }
  /** Settings of the active workspace for its owners and admins; a member
   *  sees the same page as the workspace's info. */
  | { kind: 'workspaceSettings'; admin: boolean }
  | { kind: 'invite'; company: AuthCompany }
  | { kind: 'create' }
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
  rows.push('sep', { kind: 'signOut' })
  return rows
}
