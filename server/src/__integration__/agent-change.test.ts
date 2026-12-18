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
const noRequestInEvents = async () => assert.equal(
  hasChangeRequest((await pool.query('SELECT payload FROM realtime_outbox')).rows), false, 'an event carries a change_request key')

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
  await noRequestInEvents()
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

const decide = (user: string, id: string, action: 'approve' | 'reject', body: unknown = {}, how: Auth = 'bearer') =>
  call(user, 'POST', `/asks/${id}/${action}`, body, how)
const styleOf = (user: string, id: string) => call(user, 'GET', `/asks/${id}/request`)
async function request(agentId: string, ...argv: string[]): Promise<string> {
  const asked = await seen(agentId, ...argv)
  assert.equal(asked.ok, true, asked.text)
  return askedId(asked.text)
}
const createdId = async () => (await pool.query<{ id: string }>(
  `SELECT id FROM participants WHERE company_id = $1 AND kind = 'agent' AND id <> $2 AND id <> $3`,
  [ids.companyId, ids.agentId, ids.iris])).rows.map((r) => r.id)
const directWith = async (user: string, agentId: string) => (await pool.query(
  `SELECT 1 FROM conversations c
    WHERE c.company_id = $1 AND c.kind = 'direct'
      AND EXISTS (SELECT 1 FROM conversation_members m WHERE m.conversation_id = c.id AND m.participant_id = $2)
      AND EXISTS (SELECT 1 FROM conversation_members m WHERE m.conversation_id = c.id AND m.participant_id = $3)`,
  [ids.companyId, user, agentId])).rowCount
const refusal = (res: { status: number; body: Body }, status: number, code: string, card: 'open' | 'decided' | null) => {
  assert.equal(res.status, status, JSON.stringify(res.body))
  assert.equal(res.body.code, code, JSON.stringify(res.body))
  assert.equal(typeof res.body.error, 'string')
  if (card === null) assert.equal('ask' in res.body, false, `${code} carries no card`)
  else assert.equal(res.body.ask.answer === null, card === 'open', `${code} carries the card ${card}`)
}

test('[integration] a create waits for an approval: a member is refused before anything applies, and the owner\'s approval creates the agent as the owner and closes the card', async () => {
  const { agentId, owner, member, computer } = await seed()
  const id = await request(agentId, 'create', ids.room, '--name', 'Mira', '--engine', 'codex', '--model', 'gpt-6.2-sol', '--', STYLE)
  refusal(await styleOf(member, id), 403, 'not_decider', null)
  assert.deepEqual(await styleOf(owner, id), { status: 200, body: { style: ['+ Answers in short sentences.', '+ Kind to people.'] } })

  assert.equal((await decide(owner, id, 'approve', {}, 'none')).status, 401, 'a call without a session is not trusted')
  assert.equal((await decide(owner, id, 'approve', {}, 'cookie')).status, 401, 'this server has no cookie session')
  refusal(await decide(member, id, 'approve'), 403, 'not_decider', null)
  assert.equal((await cardOf(id)).answer, null, 'the card stays open')
  assert.equal(await agentCount(), 1, 'nothing applied')
  assert.deepEqual(await replies(id), [])

  const res = await decide(owner, id, 'approve')
  assert.equal(res.status, 200, JSON.stringify(res.body))
  const [created] = await createdId()
  const { ask, replyId } = res.body as { ask: PublicAsk; replyId: string }
  assert.deepEqual([ask.answer?.option, ask.answer?.text, ask.answer?.by, ask.answer?.messageId], [0, `Approved: created @${created}`, owner, replyId])
  assert.deepEqual(await agent(created), {
    name: 'Mira', system_prompt: STYLE, computer_id: computer, engine: 'codex', engine_inherit: false, model: 'gpt-6.2-sol',
  })
  assert.equal(await directWith(owner, created), 1, 'the editor route ran as the owner')
  assert.deepEqual(await replies(id), [{ author_id: owner, body: `Approved: created @${created}` }])
  const events = await askEvents(id)
  assert.deepEqual(events.map((e) => [e.ask.answer?.option ?? null, e.open.deciders]), [[null, 1], [0, 0]])
  const [reply] = await messageEvents(replyId)
  assert.deepEqual(reply.message.answersAsk, { questionId: id, kind: 'agent' })
  assert.equal(reply.message.quoted.questionKind, 'agent')
  for (const payload of [...events, reply]) assert.equal(hasChangeRequest(payload), false)
  assert.deepEqual((await page(member)).find((m) => m.id === replyId).answersAsk, { questionId: id, kind: 'agent' })

  refusal(await decide(owner, id, 'approve'), 409, 'decided', 'decided')
  refusal(await decide(ids.admin, id, 'reject'), 409, 'decided', 'decided')
  assert.equal(await agentCount(), 2)
  await noRequestInEvents()
})

test('[integration] an update goes through PUT and, for a new engine, the computer route with its model', async () => {
  const { agentId, admin, owner, iris } = await seed({ iris: true })
  const profileId = await request(agentId, 'update', iris, ids.room, '--name', 'Iris Blunt', '--model', 'opus', '--', `${STYLE}\nBlunt with people.`)
  assert.deepEqual(await styleOf(admin, profileId), { status: 200, body: { style: ['+ Blunt with people.'] } })
  const res = await decide(admin, profileId, 'approve')
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.ask.answer.text, `Approved: name, style changed for @${iris}`)
  assert.deepEqual(await agent(iris), {
    name: 'Iris Blunt', system_prompt: `${STYLE}\nBlunt with people.`, computer_id: ids.computer, engine: 'claude', engine_inherit: false, model: 'opus',
  })

  const engineId = await request(agentId, 'update', iris, ids.room, '--engine', 'codex')
  assert.equal(await bodyOf(engineId), ['Change Iris Blunt', 'engine: claude → codex', 'model: opus → default'].join('\n'))
  assert.deepEqual(await styleOf(owner, engineId), { status: 200, body: { style: null } })
  const moved = await decide(owner, engineId, 'approve')
  assert.equal(moved.status, 200, JSON.stringify(moved.body))
  assert.equal(moved.body.ask.answer.text, `Approved: engine, model changed for @${iris}`)
  const now = await agent(iris)
  assert.deepEqual([now.engine, now.engine_inherit, now.model], ['codex', false, null], 'the new engine took the cleared model with it')
})

test('[integration] a rejection posts its reason and changes nothing; only an owner or admin rejects, and a reason has a limit', async () => {
  const { agentId, owner, member, iris } = await seed({ iris: true })
  const id = await request(agentId, 'update', iris, ids.room, '--name', 'Iris Blunt')
  refusal(await decide(member, id, 'reject', { reason: 'no' }), 403, 'not_decider', null)
  refusal(await decide(owner, id, 'reject', { reason: 'x'.repeat(4001) }), 400, 'too_long', null)
  assert.equal((await cardOf(id)).answer, null)
  const res = await decide(owner, id, 'reject', { reason: '  Not now  ' })
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.deepEqual([res.body.ask.answer.option, res.body.ask.answer.text, res.body.ask.answer.messageId], [1, 'Not now', res.body.replyId])
  assert.deepEqual(await replies(id), [{ author_id: owner, body: 'Rejected. Not now' }])
  assert.equal((await agent(iris)).name, 'Iris')
  refusal(await decide(owner, id, 'approve'), 409, 'decided', 'decided')
  assert.equal((await agent(iris)).name, 'Iris')

  const bare = await request(agentId, 'update', iris, ids.room, '--name', 'Iris Kind', '--continue')
  const plain = await decide(ids.admin, bare, 'reject')
  assert.equal(plain.status, 200, JSON.stringify(plain.body))
  assert.equal(plain.body.ask.answer.text, null)
  assert.deepEqual(await replies(bare), [{ author_id: ids.admin, body: 'Rejected.' }])
  await noRequestInEvents()
})

test('[integration] a value changed since the request refuses the approval with nothing applied; one changed to the requested value counts as applied', async () => {
  const { agentId, owner, member, iris } = await seed({ iris: true })
  const id = await request(agentId, 'update', iris, ids.room, '--name', 'Iris Blunt', '--model', 'sonnet')
  await pool.query(`UPDATE participants SET name = 'Iris Kind' WHERE id = $1`, [iris])
  const drift = await decide(owner, id, 'approve')
  refusal(drift, 409, 'changed', 'open')
  assert.deepEqual(drift.body.fields, ['name'])
  assert.match(drift.body.error, new RegExp(`@${iris}'s name changed since this request`))
  assert.deepEqual([(await agent(iris)).name, (await agent(iris)).model], ['Iris Kind', 'opus'], 'nothing was called, not even the model')

  await pool.query(`UPDATE participants SET name = 'Iris Blunt' WHERE id = $1`, [iris])
  const res = await decide(owner, id, 'approve')
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(res.body.ask.answer.text, `Approved: name, model changed for @${iris}`)
  assert.deepEqual([(await agent(iris)).name, (await agent(iris)).model], ['Iris Blunt', 'sonnet'])

  const same = await request(agentId, 'update', iris, ids.room, '--model', 'haiku', '--continue')
  await pool.query(`UPDATE participants SET model = 'haiku' WHERE id = $1`, [iris])
  refusal(await decide(member, same, 'approve'), 403, 'not_decider', null)
  assert.equal((await decide(owner, same, 'approve')).status, 200)
})

test('[integration] an approval stopped after the agent was created leaves the card open, and approving again, by another admin, creates no second agent', async () => {
  const { agentId, owner, admin } = await seed()
  const id = await request(agentId, 'create', ids.room, '--name', 'Mira', '--', STYLE)
  gate = async () => {
    await pool.query('DELETE FROM conversation_members WHERE conversation_id = $1 AND participant_id = $2', [ids.room, owner])
  }
  refusal(await decide(owner, id, 'approve'), 404, 'not_found', null)
  assert.equal(await agentCount(), 2, 'the first approval created the agent')
  assert.equal((await cardOf(id)).answer, null, 'and left the card open')
  assert.deepEqual(await replies(id), [])
  const res = await decide(admin, id, 'approve')
  assert.equal(res.status, 200, JSON.stringify(res.body))
  assert.equal(await agentCount(), 2, 'the second approval found the first one\'s agent')
  assert.equal(res.body.ask.answer.text, `Approved: created @${(await createdId())[0]}`)
})

test('[integration] two approvals that both apply give one agent and one "Approved"; the later one answers 409 decided', async () => {
  const { agentId, owner, admin } = await seed()
  const id = await request(agentId, 'create', ids.room, '--name', 'Mira', '--', STYLE)
  let first: { status: number; body: Body } | undefined
  gate = async () => { first = await decide(admin, id, 'approve') }
  refusal(await decide(owner, id, 'approve'), 409, 'decided', 'decided')
  assert.equal(first?.status, 200, JSON.stringify(first?.body))
  assert.equal(await agentCount(), 2, 'one agent')
  assert.deepEqual(await replies(id), [{ author_id: admin, body: `Approved: created @${(await createdId())[0]}` }])
  assert.equal((await cardOf(id)).answer?.by, admin)
})

test('[integration] a rejection that closes the card while an approval applies gets what applied as the approver\'s own reply (409 rejected_while_applying)', async () => {
  const { agentId, owner, admin, member } = await seed()
  const id = await request(agentId, 'create', ids.room, '--name', 'Mira', '--', STYLE)
  let rejected: { status: number; body: Body } | undefined
  gate = async () => { rejected = await decide(admin, id, 'reject', { reason: 'Not now' }) }
  const approved = await decide(owner, id, 'approve')
  refusal(approved, 409, 'rejected_while_applying', 'decided')
  assert.equal(approved.body.ask.answer.option, 1)
  assert.equal(rejected?.status, 200, JSON.stringify(rejected?.body))
  const [created] = await createdId()
  assert.ok(created, 'the approval applied')
  assert.match(approved.body.error, new RegExp(`your reply "Approved: created @${created}" says what changed`))
  assert.deepEqual(await replies(id), [
    { author_id: admin, body: 'Rejected. Not now' },
    { author_id: owner, body: `Approved: created @${created}` },
  ], 'the room reads both, in the order they happened')
  assert.equal((await cardOf(id)).answer?.option, 1, 'the card keeps the rejection that closed it')
  const rows = await page(member)
  const late = rows.find((m) => m.body === `Approved: created @${created}`)
  assert.deepEqual([late.answersAsk, late.quoted.questionKind], [null, 'agent'], 'a reply of its own, quoting the request')
  const [lateEvent] = await messageEvents(late.id)
  assert.equal(lateEvent.message.answersAsk, undefined)
  await noRequestInEvents()
})

test('[integration] two approvals at once give one agent and one "Approved" reply (race not proven on PGlite)', async () => {
  const { agentId, owner, admin } = await seed()
  const id = await request(agentId, 'create', ids.room, '--name', 'Mira', '--', STYLE)
  const both = await Promise.all([decide(owner, id, 'approve'), decide(admin, id, 'approve')])
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409])
  refusal(both.find((r) => r.status === 409) as { status: number; body: Body }, 409, 'decided', 'decided')
  assert.equal(await agentCount(), 2, 'one agent')
  const posted = await replies(id)
  assert.equal(posted.length, 1)
  assert.match(posted[0].body, /^Approved: created @\S+$/)
  assert.equal((await cardOf(id)).answer?.option, 0)
})

test('[integration] an approval and a rejection at once leave one decision, and any agent that applied is on record (race not proven on PGlite)', async () => {
  const { agentId, owner, admin } = await seed()
  const id = await request(agentId, 'create', ids.room, '--name', 'Mira', '--', STYLE)
  const [approved, rejected] = await Promise.all([decide(owner, id, 'approve'), decide(admin, id, 'reject')])
  assert.deepEqual([approved.status, rejected.status].sort(), [200, 409])
  const card = await cardOf(id)
  assert.equal(card.answer?.option, approved.status === 200 ? 0 : 1)
  const created = await createdId()
  const recorded = (await replies(id)).filter((r) => r.body.startsWith('Approved: created @'))
  assert.deepEqual(recorded.map((r) => r.body), created.map((agentId) => `Approved: created @${agentId}`))
  assert.ok(created.length <= 1)
})

test('[integration] /answer and /dismiss keep refusing an agent request, which approve closes', async () => {
  const { agentId, owner } = await seed()
  const id = await request(agentId, 'create', ids.room, '--name', 'Mira', '--', STYLE)
  assert.deepEqual(await call(owner, 'POST', `/asks/${id}/answer`, { option: 0 }), { status: 400, body: { error: 'agent cards do not take an answer' } })
  assert.deepEqual(await call(owner, 'POST', `/asks/${id}/answer`, { text: 'yes' }), { status: 400, body: { error: 'agent cards do not take an answer' } })
  assert.deepEqual(await call(owner, 'POST', `/asks/${id}/dismiss`, {}), { status: 400, body: { error: 'agent cards cannot be dismissed' } })
  assert.equal((await cardOf(id)).answer, null)
  assert.equal((await decide(owner, id, 'approve')).status, 200)
})

test('[integration] the approval reaches the editor routes as the approver for an x-session-token too', async () => {
  const { agentId, admin } = await seed()
  const id = await request(agentId, 'create', ids.room, '--name', 'Mira', '--', STYLE)
  const res = await decide(admin, id, 'approve', {}, 'x-session-token')
  assert.equal(res.status, 200, JSON.stringify(res.body))
  const [created] = await createdId()
  assert.equal(await directWith(admin, created), 1, 'the editor route ran as the admin')
  assert.equal(await directWith(ids.owner, created), 0)
})

test('[integration] each refusal of the three routes has its status and code, checked in order: decider, card, kind, decision', async () => {
  const { agentId, owner, admin, member, iris } = await seed({ iris: true })
  const missing = `m-missing-${randomUUID()}`
  await runCli(['--as', agentId, 'ask', ids.room, 'Ship it?', 'Yes', 'No'])
  const { rows: [{ message_id: choiceId }] } = await pool.query<{ message_id: string }>(
    `SELECT message_id FROM message_asks WHERE kind = 'choice' AND conversation_id = $1`, [ids.room])
  for (const [method, path] of [['GET', 'request'], ['POST', 'approve'], ['POST', 'reject']] as const) {
    refusal(await call(member, method, `/asks/${choiceId}/${path}`, method === 'POST' ? {} : undefined), 403, 'not_decider', null)
    refusal(await call(owner, method, `/asks/${choiceId}/${path}`, method === 'POST' ? {} : undefined), 400, 'wrong_kind', null)
    refusal(await call(owner, method, `/asks/${missing}/${path}`, method === 'POST' ? {} : undefined), 404, 'not_found', null)
  }

  const id = await request(agentId, 'update', iris, ids.room, '--name', 'Iris Blunt', '--continue', '--', `${STYLE}\nBlunt.`)
  const elsewhere = `c-elsewhere-${randomUUID().slice(0, 8)}`
  await pool.query(`INSERT INTO companies (id, name, slug, owner_user_id) VALUES ($1, $1, $1, $2)`, [elsewhere, owner])
  const foreign = await fetch(`${base}/api/asks/${id}/approve`, {
    method: 'POST', headers: { ...headersOf(owner, 'bearer'), 'x-company-id': elsewhere }, body: '{}',
  })
  assert.deepEqual([foreign.status, ((await foreign.json()) as Body).code], [404, 'not_found'], 'a workspace the caller is not in')
  await pool.query('DELETE FROM conversation_members WHERE conversation_id = $1 AND participant_id = $2', [ids.room, admin])
  refusal(await decide(admin, id, 'approve'), 404, 'not_found', null)
  refusal(await styleOf(admin, id), 404, 'not_found', null)

  await pool.query(`UPDATE participants SET departed_at = NOW() WHERE id = $1`, [iris])
  refusal(await styleOf(owner, id), 410, 'gone', null)
  refusal(await decide(owner, id, 'approve'), 410, 'gone', null)
  await pool.query(`UPDATE participants SET departed_at = NULL WHERE id = $1`, [iris])

  const engineId = await request(agentId, 'update', iris, ids.room, '--engine', 'codex', '--continue')
  await pool.query(`UPDATE participants SET computer_id = NULL WHERE id = $1`, [iris])
  refusal(await decide(owner, engineId, 'approve'), 409, 'no_computer', 'open')

  const createId = await request(agentId, 'create', ids.room, '--name', 'Mira', '--continue', '--', STYLE)
  await pool.query(`UPDATE participants SET creation_request_id = $2, creation_request_hash = 'another' WHERE id = $1`,
    [agentId, `agent-change:${createId}`])
  const conflict = await decide(owner, createId, 'approve')
  refusal(conflict, 409, 'editor_refused', 'open')
  assert.match(conflict.body.error, /^the agent editor refused it: requestId was already used/)
  await pool.query(`UPDATE participants SET creation_request_id = NULL, creation_request_hash = NULL WHERE id = $1`, [agentId])
  await pool.query(`UPDATE computers SET revoked_at = NOW() WHERE id = $1`, [ids.computer])
  const revoked = await decide(owner, createId, 'approve')
  refusal(revoked, 400, 'editor_refused', null)
  assert.equal(revoked.body.error, 'the agent editor refused it: invalid computer or engine for this company')
  assert.equal((await cardOf(createId)).answer, null, 'a refusal leaves the card open')
  await noRequestInEvents()
})
