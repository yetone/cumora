import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { after, before, beforeEach, test } from 'node:test'
import express from 'express'
import { api } from '../api/router.js'
import { createSession, authMiddleware } from '../auth.js'
import { pool } from '../db/pool.js'
import {
  ensureSchemaOnce, resetAllTables, seedUserMembership, teardownAll,
} from './_helpers.js'

let server: Server
let baseUrl = ''

before(async () => {
  await ensureSchemaOnce()
  const app = express()
  app.use(express.json())
  app.use(authMiddleware)
  app.use('/api', api)
  await new Promise<void>((resolve) => {
    server = createServer(app).listen(0, '127.0.0.1', () => {
      const addr = server.address()
      if (!addr || typeof addr === 'string') throw new Error('test server failed to bind')
      baseUrl = `http://127.0.0.1:${addr.port}`
      resolve()
    })
  })
})

beforeEach(async () => {
  await resetAllTables()
})

after(async () => {
  await teardownAll(server)
})

async function req(
  token: string,
  companyId: string,
  method: string,
  path: string,
  body?: unknown,
): Promise<Response> {
  return fetch(`${baseUrl}/api${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      'x-company-id': companyId,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

test('[integration] members_can_manage_agents lets workspace members manage agents while preserving owner/admin boundaries', async () => {
  const ownerId = `u-owner-${randomUUID().slice(0, 8)}`
  const memberId = `u-member-${randomUUID().slice(0, 8)}`
  const companyId = `co-flat-${randomUUID().slice(0, 8)}`

  await pool.query(
    `INSERT INTO companies (id, name, slug, owner_user_id)
     VALUES ($1, 'Flat Lab', $2, $3)`,
    [companyId, companyId, ownerId],
  )
  await seedUserMembership(ownerId, companyId, { email: 'owner@lab.test', displayName: 'Owner' })
  await seedUserMembership(memberId, companyId, { email: 'member@lab.test', displayName: 'Member' })
  await pool.query(`UPDATE company_members SET role = 'member' WHERE company_id = $1 AND user_id = $2`, [companyId, memberId])
  // Upgrade owner tier to 'pro' so Cumora Cloud computer assignment works without BYOA pairing.
  await pool.query(`UPDATE users SET tier = 'pro' WHERE id = $1`, [ownerId])

  const cloudComputerId = `cloud-${companyId}`
  await pool.query(
    `INSERT INTO computers (id, company_id, name, kind, available_engines, status)
     VALUES ($1, $2, 'Cumora Cloud', 'cloud', '["managed"]'::jsonb, 'online')`,
    [cloudComputerId, companyId],
  )

  const ownerSession = await createSession(ownerId, {})
  const memberSession = await createSession(memberId, {})

  // 1. Default is false in /auth/me and /companies.
  const initialMe = await (await req(memberSession.token, companyId, 'GET', '/auth/me')).json() as {
    companies: Array<{ id: string; membersCanManageAgents?: boolean }>
  }
  assert.equal(initialMe.companies.find((c) => c.id === companyId)?.membersCanManageAgents, false)

  // 2. Member cannot create agents or toggle the workspace setting when false.
  const deniedCreate = await req(memberSession.token, companyId, 'POST', '/agents', {
    name: 'Scout',
    role: 'Researcher',
    systemPrompt: 'Investigate carefully and report concisely.',
  })
  assert.equal(deniedCreate.status, 403)

  const deniedPatchSetting = await req(memberSession.token, companyId, 'PATCH', `/companies/${companyId}`, {
    membersCanManageAgents: true,
  })
  assert.equal(deniedPatchSetting.status, 403)

  // 3. Owner enables membersCanManageAgents via PATCH /companies/:id.
  const enableRes = await req(ownerSession.token, companyId, 'PATCH', `/companies/${companyId}`, {
    membersCanManageAgents: true,
  })
  assert.equal(enableRes.status, 200)
  assert.deepEqual(await enableRes.json(), { ok: true, membersCanManageAgents: true })

  // Outbox recorded settings_changed for live WS session sync.
  const { rows: outboxRows } = await pool.query<{ kind: string }>(
    `SELECT payload->>'kind' AS kind FROM realtime_outbox WHERE channel = 'cumora:workspaces'`,
  )
  assert.ok(outboxRows.some((r) => r.kind === 'settings_changed'))

  const enabledMe = await (await req(memberSession.token, companyId, 'GET', '/auth/me')).json() as {
    companies: Array<{ id: string; membersCanManageAgents?: boolean }>
  }
  assert.equal(enabledMe.companies.find((c) => c.id === companyId)?.membersCanManageAgents, true)

  // 4. Member can now create, edit, assign computer, fire, and re-hire agents.
  const createRes = await req(memberSession.token, companyId, 'POST', '/agents', {
    name: 'Scout',
    role: 'Researcher',
    systemPrompt: 'Investigate carefully and report concisely.',
  })
  assert.equal(createRes.status, 201)
  const { id: agentId } = await createRes.json() as { id: string }

  const editRes = await req(memberSession.token, companyId, 'PUT', `/agents/${agentId}`, {
    role: 'Lead Researcher',
  })
  assert.equal(editRes.status, 200)

  const assignRes = await req(memberSession.token, companyId, 'POST', `/agents/${agentId}/computer`, {
    computerId: cloudComputerId,
  })
  assert.equal(assignRes.status, 200)

  const fireRes = await req(memberSession.token, companyId, 'DELETE', `/agents/${agentId}`)
  assert.equal(fireRes.status, 200)

  const rehireRes = await req(memberSession.token, companyId, 'POST', `/agents/${agentId}/rehire`)
  assert.equal(rehireRes.status, 200)

  // 5. Non-agent privileged routes remain 403 for members even while enabled!
  const projectRes = await req(ownerSession.token, companyId, 'POST', '/projects', { name: 'Core' })
  assert.equal(projectRes.status, 201)
  const { id: projectId } = await projectRes.json() as { id: string }

  assert.equal((await req(memberSession.token, companyId, 'PUT', `/projects/${projectId}`, { name: 'Hijack' })).status, 403)
  assert.equal((await req(memberSession.token, companyId, 'POST', `/projects/${projectId}/archive`, { archive: true })).status, 403)
  assert.equal((await req(memberSession.token, companyId, 'POST', '/computers')).status, 403)
  assert.equal((await req(memberSession.token, companyId, 'POST', `/companies/${companyId}/invitations`, { multiUse: true })).status, 403)
  assert.equal((await req(memberSession.token, companyId, 'PATCH', `/companies/${companyId}`, { membersCanManageAgents: false })).status, 403)

  // 6. Disabling the setting immediately revokes member agent management.
  const disableRes = await req(ownerSession.token, companyId, 'PATCH', `/companies/${companyId}`, {
    membersCanManageAgents: false,
  })
  assert.equal(disableRes.status, 200)
  assert.equal((await req(memberSession.token, companyId, 'PUT', `/agents/${agentId}`, { role: 'Blocked' })).status, 403)
  assert.equal((await req(memberSession.token, companyId, 'DELETE', `/agents/${agentId}`)).status, 403)
})
