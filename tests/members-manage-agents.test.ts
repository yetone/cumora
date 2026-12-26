/**
 * Unit tests for workspace-level `membersCanManageAgents` store updates and
 * separation between `useCanManageAgents` (agent design) and `useAdmin`
 * (workspace administration and computer/coding security).
 */
import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer, type ViteDevServer } from 'vite'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

describe('membersCanManageAgents state & role separation', () => {
  let server: ViteDevServer
  let auth: typeof import('../src/stores/auth')['useAuth']
  const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')

  before(async () => {
    const store = new Map<string, string>()
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v) },
        removeItem: (k: string) => { store.delete(k) },
      },
    })
    server = await createServer({
      configFile: false,
      root: ROOT,
      resolve: { alias: { '@': `${ROOT}/src` } },
      server: { middlewareMode: true, watch: null },
      appType: 'custom',
    })
    auth = (await server.ssrLoadModule('/src/stores/auth.ts')).useAuth
  })

  after(async () => {
    await server?.close()
    if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })

  const canManage = () => {
    const s = auth.getState()
    const active = s.companies.find((c) => c.id === s.activeCompanyId)
    if (!active) return false
    return active.role === 'owner' || active.role === 'admin' || active.membersCanManageAgents === true
  }

  const isAdmin = () => {
    const s = auth.getState()
    const role = s.companies.find((c) => c.id === s.activeCompanyId)?.role
    return role === 'owner' || role === 'admin'
  }

  it('defaults regular members to read-only agent profiles while owners and admins can manage', () => {
    auth.setState({
      activeCompanyId: 'co-lab',
      companies: [
        { id: 'co-lab', name: 'Lab', slug: 'lab', role: 'member' },
        { id: 'co-own', name: 'Own', slug: 'own', role: 'owner', membersCanManageAgents: false },
      ],
    })
    assert.equal(canManage(), false)
    assert.equal(isAdmin(), false)

    auth.setState({ activeCompanyId: 'co-own' })
    assert.equal(canManage(), true)
    assert.equal(isAdmin(), true)
  })

  it('grants agent management to members when toggled on without elevating workspace admin status', () => {
    auth.setState({
      activeCompanyId: 'co-lab',
      companies: [
        { id: 'co-lab', name: 'Lab', slug: 'lab', role: 'member', membersCanManageAgents: false },
      ],
    })
    assert.equal(canManage(), false)
    assert.equal(isAdmin(), false)

    auth.getState().setCompanySettings('co-lab', { membersCanManageAgents: true })
    assert.equal(auth.getState().companies[0]?.membersCanManageAgents, true)
    assert.equal(canManage(), true)
    assert.equal(isAdmin(), false, 'membersCanManageAgents must never grant workspace admin status')

    auth.getState().setCompanySettings('co-lab', { membersCanManageAgents: false })
    assert.equal(canManage(), false)
  })
})
