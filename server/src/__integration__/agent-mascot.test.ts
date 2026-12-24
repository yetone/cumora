/**
 * An agent's avatar through the API: the mascot it gets when it is hired, the
 * one people pick, and the portrait where somebody chose it. The mistakes worth
 * catching: two hires that look the same, a hire that pays for a portrait nobody
 * asked for, a picture that takes the mascot's place by itself, a mascot or a
 * portrait that is lost when people switch between the two, and an agent from
 * before mascots that loses the face its team knows.
 */
import { after, before, beforeEach, test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { runCli } from '../agents/cli.js'
import { getLlmTopAgents } from '../agents/llm-ledger.js'
import { dressAgent } from '../agents/mascot.js'
import { inprocClient } from '../agents/runtime/inproc-client.js'
import { generateAndPersistAvatar } from '../api/router.js'
import { AGENT_MASCOT_SQL } from '../db/migrations/0024-agent-mascot.js'
import { pool } from '../db/pool.js'
import { __setLlmClientOverrideForTesting, type getLlmClient } from '../llm.js'
import { announceParticipant } from '../onboardCompany.js'
import { storage } from '../storage.js'
import { MASCOT_COLORS, MASCOT_PROPS, MASCOT_WEATHER, type AvatarKind, type Mascot } from '../../../shared/mascot.js'
import { buildApiTestApp, ensureSchemaOnce, resetAllTables, seedUserMembership, teardownAll } from './_helpers.js'

const OWNER = 'u-mascot'
const COMPANY = 'co-mascot'
const STYLE = 'Writes changelogs from merged pull requests.'
/** One pixel. */
const GIF = Buffer.from('GIF89a\x01\0\x01\0\x80\0\0\0\0\0\xff\xff\xff,\0\0\0\0\x01\0\x01\0\0\x02\x02D\x01\0;', 'latin1').toString('base64')
let server: Server
let baseUrl = ''

before(async () => {
  await ensureSchemaOnce()
  server = createServer(await buildApiTestApp(OWNER)).listen(0)
  await new Promise((resolve) => server.once('listening', resolve))
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`
})
beforeEach(async () => {
  await resetAllTables()
  await pool.query(`INSERT INTO companies (id, name, slug, owner_user_id) VALUES ($1, $1, $1, $2)`, [COMPANY, OWNER])
  await pool.query(`INSERT INTO users (id, email, display_name, tier) VALUES ($1, $1, 'Jo', 'pro')`, [OWNER])
  await seedUserMembership(OWNER, COMPANY)
})
after(async () => { await teardownAll(server) })

/** An image model that counts the portraits it draws. `meanwhile` happens while it draws one. */
function images(t: TestContext, meanwhile = async () => {}) {
  const drawn: string[] = []
  const client = {
    images: { generate: async ({ prompt }: { prompt: string }) => { drawn.push(prompt); await meanwhile(); return { data: [{ b64_json: GIF }] } } },
    responses: { create: async () => ({ output_text: '{"gender":"androgynous"}' }) },
  }
  __setLlmClientOverrideForTesting(async () => client as unknown as Awaited<ReturnType<typeof getLlmClient>>)
  t.after(() => __setLlmClientOverrideForTesting(null))
  t.mock.method(storage, 'put', async (key: string) => `https://files.test/${key}`)
  return drawn
}

const send = (method: string, path: string, body?: object) => fetch(`${baseUrl}${path}`, {
  method, headers: { 'content-type': 'application/json', 'x-company-id': COMPANY }, body: body && JSON.stringify(body),
})
async function hire(name: string, avatar: object = {}): Promise<string> {
  const res = await send('POST', '/agents', { requestId: `hire-${name}`, name, systemPrompt: STYLE, ...avatar })
  assert.ok(res.ok, `${res.status} ${await res.clone().text()}`)
  return ((await res.json()) as { id: string }).id
}
interface Shown { id: string; kind: string; avatarKind: AvatarKind | null; avatarUrl: string | null; portraitUrl?: string | null; mascot: Mascot | null }
async function shown(id: string): Promise<Shown> {
  const roster = (await (await send('GET', '/participants')).json()) as Shown[]
  return roster.find((p) => p.id === id) ?? assert.fail(`${id} is not on the roster`)
}

test('[integration] an agent hired without an avatar gets a mascot that no teammate wears, and nothing is drawn', async (t) => {
  const drawn = images(t)
  const team: Mascot[] = []
  for (const name of ['Ann', 'Ben', 'Cem', 'Dee']) {
    const agent = await shown(await hire(name))
    assert.deepEqual([agent.avatarKind, agent.avatarUrl], ['mascot', null])
    assert.ok(agent.mascot)
    team.push(agent.mascot)
  }
  assert.equal(new Set(team.map((m) => m.color)).size, team.length)
  assert.equal(new Set(team.map((m) => m.weather ?? m.props.join())).size, team.length)
  assert.equal(drawn.length, 0)
  assert.equal((await shown(OWNER)).avatarKind, null, 'a person has no mascot')
})

test('[integration] a teammate whose portrait was never drawn shows its mascot, so a hire does not get the same', async () => {
  const [free, ...worn] = MASCOT_COLORS.flatMap((color) => [
    ...MASCOT_PROPS.slice(0, 6).map((id): Mascot => ({ color, props: [id], weather: null })),
    ...MASCOT_WEATHER.map((weather): Mascot => ({ color, props: [], weather })),
  ])
  await pool.query(
    `INSERT INTO participants (id, company_id, kind, name, initial, avatar_bg, status, mascot, avatar_kind)
     SELECT 'mate-' || i, $1, 'agent', 'M', 'M', '#fff', 'avail', mascot, CASE i WHEN 1 THEN 'portrait' ELSE 'mascot' END
       FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS team(mascot, i)`,
    [COMPANY, JSON.stringify([...worn, free])],
  )
  for (let i = 0; i < 8; i++) {
    await dressAgent({ companyId: COMPANY, agentId: 'mate-132' })
    assert.deepEqual((await shown('mate-132')).mascot, free)
  }
})

test('[integration] a picked mascot is kept as it was sent, and a value that is none is refused', async (t) => {
  images(t)
  const mascot: Mascot = { color: 'pink', props: ['tie', 'crown'], weather: 'sun' }
  const id = await hire('Eve', { mascot })
  assert.deepEqual((await shown(id)).mascot, mascot)

  for (const bad of [{ mascot: 'pink' }, { mascot: { color: 'pink' } }, { mascot: null }, { avatarKind: 'gif' }]) {
    assert.equal((await send('PUT', `/agents/${id}`, bad)).status, 400, JSON.stringify(bad))
    assert.equal((await send('POST', '/agents', { name: 'Fay', systemPrompt: STYLE, ...bad })).status, 400, JSON.stringify(bad))
  }
  assert.deepEqual((await shown(id)).mascot, mascot)
})

/** The agent once its portrait is drawn. */
async function painted(id: string): Promise<Shown> {
  let agent = await shown(id)
  for (let i = 0; i < 300 && !agent.avatarUrl; i++) {
    await new Promise((resolve) => setTimeout(resolve, 10))
    agent = await shown(id)
  }
  return agent
}

test('[integration] a hire that is sent again brings the avatar that is picked by then', async (t) => {
  let release = () => {}
  const drawn = images(t, () => new Promise<void>((resolve) => { release = resolve }))
  const [red, blue]: Mascot[] = [{ color: 'red', props: [], weather: 'lightning' }, { color: 'blue', props: ['tie'], weather: null }]
  const id = await hire('Rae', { avatarKind: 'mascot', mascot: red })
  assert.equal(await hire('Rae'), id)
  assert.deepEqual((await shown(id)).mascot, red, 'a request without an avatar changes none')

  for (let i = 0; i < 3; i++) assert.equal(await hire('Rae', { avatarKind: 'portrait', mascot: blue }), id)
  assert.deepEqual(await shown(id).then((p) => [p.avatarKind, p.mascot]), ['portrait', blue])
  while (drawn.length === 0) await new Promise((resolve) => setTimeout(resolve, 10))
  release()
  assert.ok((await painted(id)).avatarUrl)
  assert.equal(drawn.length, 1, 'the portrait is drawn once')
})

test('[integration] a portrait is drawn for whoever wants one, and both avatars stay when people switch', async (t) => {
  const drawn = images(t)
  const id = await hire('Gia', { avatarKind: 'portrait', mascot: { color: 'green', props: [], weather: 'rain' } })
  const agent = await painted(id)
  assert.equal(drawn.length, 1)
  assert.match(agent.avatarUrl ?? '', /avatars\//)
  assert.equal(agent.avatarKind, 'portrait')
  const { avatarUrl } = agent

  assert.equal((await send('PUT', `/agents/${id}`, { avatarKind: 'mascot', mascot: { color: 'blue', props: ['bow'], weather: null } })).status, 200)
  assert.deepEqual(await shown(id).then((p) => [p.avatarKind, p.portraitUrl, p.mascot]), ['mascot', avatarUrl, { color: 'blue', props: ['bow'], weather: null }])
  assert.equal((await send('PUT', `/agents/${id}`, { avatarKind: 'portrait' })).status, 200)
  assert.deepEqual(await shown(id).then((p) => [p.avatarKind, p.avatarUrl, p.mascot?.color]), ['portrait', avatarUrl, 'blue'])
})

test('[integration] the apps hear of an avatar as soon as it is saved, and not of another edit', async (t) => {
  images(t)
  const id = await hire('Lou')
  const mascot: Mascot = { color: 'blue', props: ['bow'], weather: null }
  for (const body of [{ name: 'Louise' }, { mascot }, { avatarKind: 'portrait' }]) assert.equal((await send('PUT', `/agents/${id}`, body)).status, 200)
  const { rows } = await pool.query(`SELECT payload FROM realtime_outbox WHERE payload->>'type' = 'participants.avatar' ORDER BY created_at`)
  assert.deepEqual(rows.map(({ payload: { participantId, companyId, avatarUrl, avatarKind, ...rest } }) => [participantId, companyId, avatarUrl, avatarKind, rest.mascot]),
    [[id, COMPANY, null, 'mascot', mascot], [id, COMPANY, null, 'portrait', mascot]])
})

test('[integration] the apps hear of the avatar that a repeated hire brings, and of none from a hire that brings none', async (t) => {
  images(t)
  const [red, blue]: Mascot[] = [{ color: 'red', props: [], weather: null }, { color: 'blue', props: ['tie'], weather: null }]
  const id = await hire('Rae', { avatarKind: 'mascot', mascot: red })
  assert.equal(await hire('Rae'), id)
  assert.equal(await hire('Rae', { avatarKind: 'mascot', mascot: blue }), id)
  const { rows } = await pool.query(`SELECT payload FROM realtime_outbox WHERE payload->>'type' = 'participants.avatar' ORDER BY created_at`)
  assert.deepEqual(rows.map(({ payload }) => [payload.participantId, payload.companyId, payload.avatarKind, payload.mascot]), [[id, COMPANY, 'mascot', blue]])
})

test('[integration] a new portrait shows when somebody asked for it, never by itself', async (t) => {
  images(t)
  const id = await hire('Hal')
  // The one a hire draws can be ready after people picked a mascot.
  await generateAndPersistAvatar({ agentId: id, tenant: COMPANY })
  const before = await shown(id)
  assert.ok(before.portraitUrl)
  assert.equal(before.avatarKind, 'mascot')
  assert.deepEqual(await inprocClient.loadFaces(COMPANY, [id]), [], 'its teammates are not shown a face it does not wear')

  // The agent editor has one drawn, and shows it only once it is saved.
  assert.equal((await send('POST', `/agents/${id}/avatar/generate`, { show: false })).status, 200)
  const drawn = await shown(id)
  assert.equal(drawn.avatarKind, 'mascot')
  assert.notEqual(drawn.portraitUrl, before.portraitUrl)

  assert.equal((await send('POST', `/agents/${id}/avatar/generate`)).status, 200)
  const now = await shown(id)
  assert.deepEqual([now.avatarKind, now.mascot], ['portrait', before.mascot])
  assert.notEqual(now.avatarUrl, drawn.portraitUrl)
  assert.equal((await inprocClient.loadFaces(COMPANY, [id])).length, 1)
})

test('[integration] an app is sent no picture to draw for an agent that shows its mascot, and the portrait it keeps apart', async (t) => {
  images(t)
  const id = await hire('Mia')
  await pool.query(`UPDATE participants SET avatar_url = 'https://files.test/jo.webp' WHERE id = $1 AND company_id = $2`, [OWNER, COMPANY])
  assert.equal((await send('POST', `/agents/${id}/avatar/generate`, { show: false })).status, 200)
  const agent = await shown(id)
  const portrait = agent.portraitUrl
  assert.match(portrait ?? '', /avatars\//)
  assert.deepEqual([agent.avatarKind, agent.avatarUrl], ['mascot', null], 'an app from before mascots draws whatever avatarUrl holds')
  assert.equal((await shown(OWNER)).avatarUrl, 'https://files.test/jo.webp', 'a person shows their picture')

  const found = (await (await send('GET', '/search?q=Mia')).json()) as { participants: Shown[] }
  assert.deepEqual(found.participants.filter((p) => p.id === id).map((p) => [p.avatarKind, p.avatarUrl]), [['mascot', null]])

  await pool.query(`INSERT INTO agent_runs (id, agent_id, company_id) VALUES ('run-mia', $1, $2)`, [id, COMPANY])
  const runs = (await (await send('GET', '/agents/observability/runs')).json()) as Array<{ id: string; agentAvatarUrl: string | null }>
  assert.deepEqual(runs.filter((run) => run.id === 'run-mia').map((run) => run.agentAvatarUrl), [null])
  await pool.query(
    `INSERT INTO llm_calls_rollup (bucket_hour, company_id, agent_id, purpose, model, source) VALUES (date_trunc('hour', now()), $2, $1, 'reply', 'm', 'cloud')`,
    [id, COMPANY],
  )
  assert.deepEqual((await getLlmTopAgents({ companyId: COMPANY })).filter((row) => row.agentId === id).map((row) => row.agentAvatarUrl), [null])

  const told = async (type: string) => {
    const { rows: [last] } = await pool.query(
      `SELECT COALESCE(payload->'participant', payload) AS avatar FROM realtime_outbox
        WHERE payload->>'type' = $1 AND $2 IN (payload->>'participantId', payload->'participant'->>'id')
        ORDER BY created_at DESC LIMIT 1`,
      [type, id],
    )
    const { avatarKind, avatarUrl, portraitUrl } = last?.avatar ?? assert.fail(`no ${type}`)
    return [avatarKind, avatarUrl, portraitUrl]
  }
  await announceParticipant({ companyId: COMPANY, participantId: id })
  for (const type of ['participants.avatar', 'participants.added']) assert.deepEqual(await told(type), ['mascot', null, portrait], type)

  const listed = JSON.parse((await runCli(['--as', id, 'participants', '--json'])).text) as Array<{ id: string; avatar_url: string | null }>
  assert.deepEqual([id, OWNER].map((who) => listed.find((row) => row.id === who)?.avatar_url), [null, 'https://files.test/jo.webp'])

  assert.equal((await send('PUT', `/agents/${id}`, { avatarKind: 'portrait' })).status, 200)
  assert.deepEqual(await shown(id).then((p) => [p.avatarKind, p.avatarUrl, p.portraitUrl]), ['portrait', portrait, portrait])
  assert.deepEqual(await told('participants.avatar'), ['portrait', portrait, portrait])
  assert.equal((await send('PUT', `/agents/${id}`, { avatarKind: 'mascot' })).status, 200)
  assert.deepEqual(await told('participants.avatar'), ['mascot', null, portrait])
})

test('[integration] an avatar that somebody saves while a portrait is drawn stays', async (t) => {
  let id = ''
  let saved: object = {}
  images(t, async () => { assert.equal((await send('PUT', `/agents/${id}`, saved)).status, 200) })
  id = await hire('Kim')
  const draw = async (body: object) => {
    saved = body
    assert.equal((await send('POST', `/agents/${id}/avatar/generate`)).status, 200)
    return (await shown(id)).avatarKind
  }
  assert.equal(await draw({ name: 'Kim' }), 'portrait')
  assert.equal(await draw({ avatarKind: 'mascot' }), 'mascot')
  assert.equal(await draw({ avatarKind: 'mascot', mascot: { color: 'green', props: [], weather: null } }), 'mascot')
  assert.equal(await draw({ systemPrompt: `${STYLE} Always.` }), 'portrait')
})

test('[integration] agents read a mascot in words and a portrait as its URL', async (t) => {
  images(t)
  const [ivy, jon] = [await hire('Ivy', { mascot: { color: 'red', props: ['scarf'], weather: 'snow' } }), await hire('Jon')]
  const read = async (who: string) => (await runCli(['--as', jon, 'avatar', 'show', who])).text
  assert.match(await read(ivy), /avatar: a cloud mascot in red with scarf, snow$/)
  assert.match((await runCli(['--as', jon, 'participants'])).text, /avatar: a cloud mascot in red with scarf, snow$/m)
  assert.match(await read(OWNER), /no avatar set/)
  const rows = JSON.parse((await runCli(['--as', jon, 'participants', '--json'])).text) as Array<{ id: string; avatar_kind: string | null }>
  assert.deepEqual([ivy, OWNER].map((id) => rows.find((row) => row.id === id)?.avatar_kind), ['mascot', null])
  await generateAndPersistAvatar({ agentId: ivy, tenant: COMPANY, show: true })
  assert.match(await read(ivy), /avatar URL: https:\/\/files\.test\/avatars\//)
})

test('[integration] the migration keeps the portrait of every agent that has one', async () => {
  const client = await pool.connect()
  try {
    await client.query('BEGIN')
    await client.query('ALTER TABLE participants DROP COLUMN mascot, DROP COLUMN avatar_kind')
    await client.query(
      `INSERT INTO participants (id, company_id, kind, name, initial, avatar_bg, avatar_url, status)
       VALUES ('drawn', $1, 'agent', 'D', 'D', '#fff', 'https://files.test/a.webp', 'avail'),
              ('blank', $1, 'agent', 'B', 'B', '#fff', '', 'avail'),
              ('bare', $1, 'agent', 'C', 'C', '#fff', NULL, 'avail')`,
      [COMPANY],
    )
    await client.query(AGENT_MASCOT_SQL)
    const { rows } = await client.query(`SELECT id, avatar_kind, mascot FROM participants WHERE company_id = $1 AND kind = 'agent' ORDER BY id`, [COMPANY])
    assert.deepEqual(rows, [
      { id: 'bare', avatar_kind: 'mascot', mascot: null },
      { id: 'blank', avatar_kind: 'mascot', mascot: null },
      { id: 'drawn', avatar_kind: 'portrait', mascot: null },
    ])
  } finally {
    await client.query('ROLLBACK')
    client.release()
  }
})
