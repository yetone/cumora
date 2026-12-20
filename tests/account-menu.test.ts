/**
 * The account menu that the avatar and the status bar's workspace chip open:
 * owners and admins manage the workspace and invite, a member sees its info
 * and no Invite, and only the phone leaves Settings to its sheet's header.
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
      const rows = accountRows([company('a', role), company('b', 'member')], 'a', 'desktop')
      assert.deepEqual(rows.find((r) => r !== 'sep' && r.kind === 'workspaceSettings'), { kind: 'workspaceSettings', admin: true })
      assert.ok(kinds(rows).includes('invite'))
    })
  }

  it('shows a member the workspace info and no Invite', () => {
    const rows = accountRows([company('a', 'owner'), company('b', 'member')], 'b', 'desktop')
    assert.deepEqual(rows.find((r) => r !== 'sep' && r.kind === 'workspaceSettings'), { kind: 'workspaceSettings', admin: false })
    assert.ok(!kinds(rows).includes('invite'))
  })

  it('ends the desktop menu with Settings and Sign out, the phone with Sign out only', () => {
    const companies = [company('a', 'owner')]
    assert.deepEqual(kinds(accountRows(companies, 'a', 'desktop')).slice(-3), ['sep', 'settings', 'signOut'])
    assert.deepEqual(kinds(accountRows(companies, 'a', 'phone')).slice(-2), ['sep', 'signOut'])
    assert.ok(!kinds(accountRows(companies, 'a', 'phone')).includes('settings'))
  })

  it('keeps onboarding to the workspace rows', () => {
    const rows = kinds(accountRows([company('a', 'owner')], 'a', 'workspace'))
    assert.ok(!rows.includes('settings') && !rows.includes('signOut'))
    assert.equal(rows.at(-1), 'create')
  })

  it('marks the active workspace, falling back to the first', () => {
    const rows = accountRows([company('a', 'member'), company('b', 'member')], null, 'desktop')
    const active = rows.flatMap((r) => (r !== 'sep' && r.kind === 'workspace' && r.active ? [r.company.id] : []))
    assert.deepEqual(active, ['a'])
  })
})
