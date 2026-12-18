import { after, before, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import express, { type Request } from 'express'
import { pool } from '../db/pool.js'
import { runCli } from '../agents/cli.js'
import { createSession } from '../auth.js'
import { api } from '../api/router.js'
import { PUBLIC_ASK, type PublicAsk } from '../asks.js'
import { ensureSchemaOnce, resetAllTables, seedCompanyWithAgent, seedUserMembership, teardownAll } from './_helpers.js'

const STYLE = 'Answers in short sentences.\nKind to people.'
const TOKEN = 'ghp_0123456789abcdefghijABCDEFGHIJ012345'

type Body = any
type Ids = { companyId: string; agentId: string; owner: string; admin: string; member: string; computer: string; room: string; iris: string }

let server: Server
let base = ''
let gate: ((req: Request) => Promise<void>) | null = null
const sessions: Record<string, string> = {}
let ids: Ids

before(async () => {
  await ensureSchemaOnce()
  const app = express()
  app.use(async (req, _res, next) => {
    const held = gate
    if (held && req.method === 'POST' && req.path === '/api/agents') {
      gate = null
      await held(req)
    }
    next()
  })
  app.use('/api', api)
  server = await new Promise<Server>((resolve) => {
    const s = createServer(app).listen(0, '127.0.0.1', () => resolve(s))
  })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  base = `http://127.0.0.1:${address.port}`
})

beforeEach(async () => {
  await resetAllTables()
  gate = null
})

after(async () => {
  await teardownAll(server)
})

async function seed(opts: { iris?: boolean } = {}): Promise<Ids> {
  const run = randomUUID().slice(0, 8)
  const { companyId, agentId } = await seedCompanyWithAgent({ companyId: `c-change-${run}`, agentId: `a-asker-${run}` })
  const seeded: Ids = {
    companyId, agentId,
    owner: `u-change-owner-${run}`, admin: `u-change-admin-${run}`, member: `u-change-member-${run}`,
    computer: `computer-change-${run}`, room: `g-team-${run}`, iris: `iris-${run}`,
  }
  for (const [user, role] of [[seeded.owner, 'owner'], [seeded.admin, 'admin'], [seeded.member, 'member']] as const) {
    await seedUserMembership(user, companyId)
    await pool.query('UPDATE company_members SET role = $3 WHERE company_id = $1 AND user_id = $2', [companyId, user, role])
    sessions[user] = (await createSession(user, {})).token
  }
  await pool.query(
    `INSERT INTO computers (id, company_id, owner_user_id, name, kind, available_engines, status)
     VALUES ($1, $2, $3, 'Mac mini', 'local', '["claude","codex"]'::jsonb, 'online')`,
    [seeded.computer, companyId, seeded.owner],
  )
  await pool.query(
    `UPDATE participants SET computer_id = $1, engine = 'claude', engine_inherit = true WHERE id = $2`,
    [seeded.computer, agentId],
  )
  const team = [seeded.owner, seeded.admin, seeded.member, agentId]
  if (opts.iris) {
    await seedCompanyWithAgent({ companyId, agentId: seeded.iris })
    await pool.query(
      `UPDATE participants SET name = 'Iris', system_prompt = $1, computer_id = $2, engine = 'claude', engine_inherit = false, model = 'opus'
        WHERE id = $3`,
      [STYLE, seeded.computer, seeded.iris],
    )
    team.push(seeded.iris)
  }
  await addRoom(seeded.room, companyId, team)
  ids = seeded
  return seeded
}

async function addRoom(roomId: string, companyId: string, members: string[]): Promise<void> {
  await pool.query(
    `INSERT INTO conversations (id, kind, title, members, tag, company_id)
     VALUES ($1, 'group', $1, $2::jsonb, 'group', $3)`,
    [roomId, JSON.stringify(members), companyId],
  )
}

const cli = (agentId: string, ...argv: string[]) => runCli(['--as', agentId, 'agent', ...argv])
const seen = async (agentId: string, ...argv: string[]) => {
  const first = await cli(agentId, ...argv)
  return first.text.startsWith('not asked. HELD') ? cli(agentId, ...argv) : first
}
const askedId = (text: string) => text.match(/^asked · (\S+)/)?.[1] ?? ''

function hasChangeRequest(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasChangeRequest)
  if (!value || typeof value !== 'object') return false
  return Object.entries(value).some(([key, inner]) => /^change_?request$/i.test(key) || hasChangeRequest(inner))
}

type Auth = 'bearer' | 'x-session-token' | 'cookie' | 'none'
const headersOf = (user: string, how: Auth): Record<string, string> => {
  const token = sessions[user]
  const auth: Record<Auth, Record<string, string>> = {
    bearer: { authorization: `Bearer ${token}` },
    'x-session-token': { 'x-session-token': token },
    cookie: { cookie: `session=${token}; token=${token}` },
    none: {},
  }
  return { 'content-type': 'application/json', 'x-company-id': ids.companyId, ...auth[how] }
}

async function call(user: string, method: 'GET' | 'POST', path: string, body?: unknown, how: Auth = 'bearer'): Promise<{ status: number; body: Body }> {
  const res = await fetch(`${base}/api${path}`, {
    method, headers: headersOf(user, how), ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
  const json = await res.json().catch(() => null)
  assert.equal(hasChangeRequest(json), false, `${method} ${path} answered with a change_request key`)
  return { status: res.status, body: json }
}

const page = async (user: string) => {
  const res = await call(user, 'GET', `/conversations/${ids.room}/messages`)
  assert.equal(res.status, 200, JSON.stringify(res.body))
  return res.body as Body[]
}
const agent = async (id: string) => (await pool.query<{
  name: string; system_prompt: string; computer_id: string | null; engine: string | null; engine_inherit: boolean; model: string | null
}>('SELECT name, system_prompt, computer_id, engine, engine_inherit, model FROM participants WHERE id = $1', [id])).rows[0]
const replies = async (id: string) => (await pool.query<{ author_id: string; body: string }>(
  'SELECT author_id, body FROM messages WHERE quoted_message_id = $1 ORDER BY sequence', [id])).rows
const bodyOf = async (id: string) => (await pool.query<{ body: string }>('SELECT body FROM messages WHERE id = $1', [id])).rows[0].body
const agentCount = async () => (await pool.query<{ n: number }>(
  `SELECT count(*)::int AS n FROM participants WHERE company_id = $1 AND kind = 'agent'`, [ids.companyId])).rows[0].n
const requestOf = async (id: string) => (await pool.query<{ change_request: Body }>(
  'SELECT change_request FROM message_asks WHERE message_id = $1', [id])).rows[0]?.change_request
const cardOf = async (id: string) => (await pool.query<{ ask: PublicAsk }>(
  `SELECT ${PUBLIC_ASK} AS ask FROM message_asks a WHERE a.message_id = $1`, [id])).rows[0]?.ask
const outbox = async (channel: string, where: string, id: string) => (await pool.query<{ payload: Body }>(
  `SELECT payload FROM realtime_outbox WHERE channel = $1 AND ${where} = $2 ORDER BY created_at`, [channel, id])).rows.map((r) => r.payload)
const askEvents = (id: string) => outbox('cumora:asks', `payload->>'messageId'`, id)
const messageEvents = (id: string) => outbox('cumora:msg.new', `payload->'message'->>'id'`, id)
const sha256 = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')

test('[integration] a create request posts its summary with an agent card, keeps the request on the server, and creates nothing', async () => {
  const { agentId, computer, member } = await seed()
  const asked = await cli(agentId, 'create', ids.room, '--name', 'Mira', '--engine', 'codex', '--model', 'gpt-6.2-sol', '--', STYLE)
  assert.equal(asked.ok, true, asked.text)
  const id = askedId(asked.text)
  assert.match(asked.text, /An owner or admin in \S+ approves or rejects it on its card/)
  assert.deepEqual(await requestOf(id), {
    action: 'create', agent_id: null, computer_id: computer,
    after: { name: 'Mira', style: STYLE, engine: 'codex', model: 'gpt-6.2-sol' }, base: {},
  })
  assert.equal(await bodyOf(id), ['Create agent Mira', 'engine: codex', 'model: gpt-6.2-sol', 'style: 2 lines, which an owner or admin reads on the card'].join('\n'))
  const card = await cardOf(id)
  assert.deepEqual([card.kind, card.question, card.options, card.answer, card.agentId], ['agent', 'Create agent Mira', [], null, agentId])
  assert.equal(await agentCount(), 1, 'nothing is created before an approval')

  const [created] = await askEvents(id)
  assert.equal(created.type, 'ask.updated')
  assert.equal(created.ask.kind, 'agent')
  assert.deepEqual([created.open.members, created.open.deciders], [0, 1], 'only owners and admins count a request')
  const [message] = await messageEvents(id)
  assert.equal(message.message.ask.kind, 'agent')
  for (const payload of [created, message]) assert.equal(hasChangeRequest(payload), false)
  const row = (await page(member)).find((m) => m.id === id)
  assert.equal(row.ask.kind, 'agent')
  assert.doesNotMatch(JSON.stringify(row), /Answers in short sentences/)
})

test('[integration] an update request keeps only what changes, with the hash of each value it replaces, and counts style lines', async () => {
  const { agentId, iris } = await seed({ iris: true })
  const asked = await cli(agentId, 'update', iris, ids.room, '--name', 'Iris Blunt', '--model', 'opus', '--', `${STYLE}\nBlunt with people.`)
  assert.equal(asked.ok, true, asked.text)
  const id = askedId(asked.text)
  assert.deepEqual(await requestOf(id), {
    action: 'update', agent_id: iris, computer_id: ids.computer,
    after: { name: 'Iris Blunt', style: `${STYLE}\nBlunt with people.` },
    base: { name: sha256('Iris'), style: sha256(STYLE) },
  }, 'the model iris has already drops out')
  assert.equal(await bodyOf(id), ['Change Iris', 'name: Iris → Iris Blunt', 'style: +1 -0 lines, which an owner or admin reads on the card'].join('\n'))
  assert.equal((await cardOf(id)).question, 'Change Iris')
})

test('[integration] a request whose name or style holds a secret, or that sets what a request cannot, is refused before it posts', async () => {
  const { agentId, iris } = await seed({ iris: true })
  const secret = await cli(agentId, 'create', ids.room, '--name', 'Mira', '--', `${STYLE}\nDeploy with ${TOKEN}`)
  assert.deepEqual([secret.ok, secret.text], [false, 'the style looks like it holds a secret, which every room the agent speaks in would see; leave it out'])
  const named = await cli(agentId, 'update', iris, ids.room, '--name', `Iris ${TOKEN}`)
  assert.equal(named.ok, false)
  const hex = createHash('sha1').update('fork-agent-change').digest('hex')
  const shaped = await cli(agentId, 'create', ids.room, '--name', 'Mira', '--', `${STYLE}\nDeploy with ${hex}`)
  assert.deepEqual([shaped.ok, shaped.text],
    [false, 'the style looks like it holds a secret (line 3 holds what looks like a token), which every room the agent speaks in would see; leave it out'])
  const told = await cli(agentId, 'update', iris, ids.room, '--', `${STYLE}\nThe staging password is hunter2!`)
  assert.deepEqual([told.ok, told.text],
    [false, 'the style looks like it holds a secret (line 3 holds a secret word with a value), which every room the agent speaks in would see; leave it out'])
  const tokenName = await cli(agentId, 'update', iris, ids.room, '--name', hex.slice(0, 32))
  assert.deepEqual([tokenName.ok, tokenName.text],
    [false, 'the name looks like it holds a secret (it holds what looks like a token), which every room the agent speaks in would see; leave it out'])
  const symbol = await cli(agentId, 'update', iris, ids.room, '--name', 'Iris <ops@example.com>')
  assert.deepEqual([symbol.ok, symbol.text], [false, "the name may hold only letters, digits, spaces and - _ . ', at most 64 characters"])
  const role = await cli(agentId, 'update', iris, ids.room, '--role', 'Reviewer')
  assert.deepEqual([role.ok, role.text], [false, 'agent update takes no --role; a request sets only --name, --engine, --model and the style (--file)'])
  const nothing = await cli(agentId, 'update', iris, ids.room, '--name', 'Iris')
  assert.deepEqual([nothing.ok, nothing.text], [false, `nothing to change: @${iris} already has every value this request sets`])
  const engine = await cli(agentId, 'update', iris, ids.room, '--engine', 'claude2')
  assert.deepEqual([engine.ok, engine.text], [false, 'claude2 is not an engine of Mac mini; it runs claude, codex'])
  const unknownAgent = await cli(agentId, 'update', 'nobody', ids.room, '--name', 'Nobody')
  assert.deepEqual([unknownAgent.ok, unknownAgent.text], [false, 'unknown agent nobody'])
  const posted = await pool.query(`SELECT count(*)::int AS n FROM messages WHERE conversation_id = $1`, [ids.room])
  assert.equal(posted.rows[0].n, 0, 'no refused request posted a message')
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM message_asks')).rows[0].n, 0)
})

test('[integration] a style holding a secret neither check takes for one reaches no one in the room: not the message, the card, a page or an event', async () => {
  const { agentId, member, owner } = await seed()
  const hidden = 'The staging login is ops / hunter2-horse'
  const asked = await cli(agentId, 'create', ids.room, '--name', 'Mira', '--', `${STYLE}\n${hidden}`)
  assert.equal(asked.ok, true, asked.text)
  const id = askedId(asked.text)
  assert.ok(!(await bodyOf(id)).includes('hunter2'), 'the message counts the style lines')
  for (const user of [member, owner]) assert.ok(!JSON.stringify(await page(user)).includes('hunter2'), user)
  for (const payload of [...await askEvents(id), ...await messageEvents(id)]) assert.ok(!JSON.stringify(payload).includes('hunter2'))
})

test('[integration] a request needs a room with a workspace owner or admin in it, and a room the agent is in', async () => {
  const { agentId, companyId, member } = await seed()
  const membersOnly = `g-members-${randomUUID().slice(0, 8)}`
  await addRoom(membersOnly, companyId, [member, agentId])
  const refused = await cli(agentId, 'create', membersOnly, '--name', 'Mira', '--', STYLE)
  assert.deepEqual([refused.ok, refused.text],
    [false, `nobody in ${membersOnly} is a workspace owner or admin who could approve it; ask in a room with one in it`])
  const agentsOnly = `g-agents-${randomUUID().slice(0, 8)}`
  await addRoom(agentsOnly, companyId, [agentId])
  assert.equal((await cli(agentId, 'create', agentsOnly, '--name', 'Mira', '--', STYLE)).ok, false)
  const outside = `g-outside-${randomUUID().slice(0, 8)}`
  await addRoom(outside, companyId, [ids.owner])
  assert.deepEqual(await cli(agentId, 'create', outside, '--name', 'Mira', '--', STYLE),
    { ok: false, text: `you are not in ${outside}`, exitCode: 1 })
  await pool.query(`UPDATE participants SET departed_at = NOW() WHERE id = $1`, [ids.admin])
  await pool.query(`UPDATE company_members SET role = 'member' WHERE company_id = $1 AND user_id = $2`, [companyId, ids.owner])
  assert.equal((await cli(agentId, 'create', ids.room, '--name', 'Mira', '--', STYLE)).ok, false, 'a departed admin and a demoted owner decide nothing')
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM message_asks')).rows[0].n, 0)
})

test('[integration] cumora --help and agent --help name the request commands', async () => {
  const { agentId } = await seed()
  assert.match((await runCli(['--as', agentId, 'help'])).text, /agent create <convo_id>/)
  const help = await runCli(['--as', agentId, 'agent', '--help'])
  assert.equal(help.ok, true)
  assert.match(help.text, /^usage: agent create <room>/)
  assert.match(help.text, /nothing changes until an owner or admin in that room approves it/)
  assert.equal((await cli(agentId, 'show', agentId)).ok, false, '`agent show` is not part of this')
})
