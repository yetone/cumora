/**
 * The workspace menu opened from the desktop status bar and first-run
 * onboarding, and the phone account sheet: owners and admins manage the
 * workspace and invite, a member sees its info and no Invite, the workspace
 * menu leaves out personal Settings and Sign out, and the phone sheet keeps
 * Sign out at the end while placing Settings and appearance in its header.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { accountRows, type AccountRow } from '../src/app/accountMenu'
import type { AuthCompany } from '../src/stores/auth'

const company = (id: string, role: string): AuthCompany => ({ id, name: id, slug: id, role })
const kinds = (rows: AccountRow[]) => rows.map((r) => (r === 'sep' ? 'sep' : r.kind))

describe('account menu', () => {
  for (const role of ['owner', 'admin']) {
    it(`lets an ${role} open workspace settings and invite`, () => {
      const rows = accountRows([company('a', role), company('b', 'member')], 'a', 'workspace')
      assert.deepEqual(rows.find((r) => r !== 'sep' && r.kind === 'workspaceSettings'), { kind: 'workspaceSettings', admin: true })
      assert.ok(kinds(rows).includes('invite'))
    })
  }

  it('shows a member the workspace info and no Invite', () => {
    const rows = accountRows([company('a', 'owner'), company('b', 'member')], 'b', 'workspace')
    assert.deepEqual(rows.find((r) => r !== 'sep' && r.kind === 'workspaceSettings'), { kind: 'workspaceSettings', admin: false })
    assert.ok(!kinds(rows).includes('invite'))
  })

  it('omits personal Settings and Sign out from the desktop status bar workspace menu', () => {
    const rows = kinds(accountRows([company('a', 'owner'), company('b', 'member')], 'a', 'workspace'))
    assert.deepEqual(rows, ['switchLabel', 'workspace', 'workspace', 'sep', 'workspaceSettings', 'invite', 'create'])
    assert.ok(!rows.includes('signOut'))
  })

  it('ends the phone account sheet with Sign out only', () => {
    const companies = [company('a', 'owner')]
    assert.deepEqual(kinds(accountRows(companies, 'a', 'phone')).slice(-2), ['sep', 'signOut'])
  })

  it('marks the active workspace, falling back to the first', () => {
    const rows = accountRows([company('a', 'member'), company('b', 'member')], null, 'workspace')
    const active = rows.flatMap((r) => (r !== 'sep' && r.kind === 'workspace' && r.active ? [r.company.id] : []))
    assert.deepEqual(active, ['a'])
  })
})
