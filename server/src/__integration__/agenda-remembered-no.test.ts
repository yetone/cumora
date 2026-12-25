/**
 * GET /runtime/agenda asks the support model whether an agent's agenda is worth
 * a wake, and remembers a "no" so that the same agenda is not asked about again.
 *
 * Every test here changes one thing that people and agents change, and fails
 * when the remembered "no" hides that change. The route, Postgres and Redis are
 * real. Only the model is a stand-in, which counts the calls it gets.
 */
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import { after, before, beforeEach, test } from 'node:test'
import { invalidatePersonaCache } from '../agents/personas.js'
import { signAgentToken } from '../agents/runtime/jwt.js'
import { pool } from '../db/pool.js'
import { __setLlmClientOverrideForTesting } from '../llm.js'
import { ensureSchemaOnce, resetAllTables, teardownAll } from './_helpers.js'

let server: Server
let baseUrl = ''
let modelCalls = 0
let answer: () => object

before(async () => {
  await ensureSchemaOnce()
  await resetAllTables()
  const { default: express } = await import('express')
  const { runtimeRouter } = await import('../agents/runtime/server.js')
  const app = express()
  app.use('/runtime', runtimeRouter)
  await new Promise<void>((resolve) => {
    server = createServer(app).listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address && typeof address === 'object') baseUrl = `http://127.0.0.1:${address.port}`
      resolve()
    })
  })
  __setLlmClientOverrideForTesting((async () => ({
    responses: {
      create: async () => {
        modelCalls += 1
        return { output_text: JSON.stringify(answer()) }
      },
    },
  })) as unknown as Parameters<typeof __setLlmClientOverrideForTesting>[0])
})

beforeEach(() => {
  answer = () => ({ actionable: false, focus: '', reason: 'nothing waits' })
})

after(async () => {
  __setLlmClientOverrideForTesting(null)
  await teardownAll(server)
})

const id = (kind: string) => `${kind}-${randomUUID().slice(0, 8)}`

async function addPerson(companyId: string, kind: 'human' | 'agent', name: string): Promise<string> {
  const person = id(kind)
  await pool.query(
    `INSERT INTO participants (id, company_id, kind, name, role, initial, avatar_bg, status, system_prompt)
     VALUES ($1, $2, $3, $4, 'Operator', 'X', '#abcdef', 'avail', 'You move ops work forward.')`,
    [person, companyId, kind, name],
  )
  return person
}

async function say(s: { companyId: string }, room: string, author: string, body: string, minutesAgo: number): Promise<void> {
  await pool.query(
    `INSERT INTO messages (id, conversation_id, author_id, kind, body, sequence, company_id, created_at)
     VALUES ($1, $2, $3, 'text', $4, 1, $5, NOW() - $6 * INTERVAL '1 minute')`,
    [id('m'), room, author, body, s.companyId, minutesAgo],
  )
}

async function addRoom(companyId: string, title: string, members: string[]): Promise<string> {
  const room = id('group')
  await pool.query(
    `INSERT INTO conversations (id, kind, title, members, company_id) VALUES ($1, 'group', $2, $3::jsonb, $4)`,
    [room, title, JSON.stringify(members), companyId],
  )
  return room
}

const join = (s: { companyId: string; room: string }, person: string) => pool.query(
  `INSERT INTO conversation_members (conversation_id, company_id, participant_id, ordinal) VALUES ($1, $2, $3, 9)`,
  [s.room, s.companyId, person],
)

async function addCard(s: { board: string; todo: string; boss: string }, title: string, assignee: string): Promise<string> {
  const card = id('card')
  await pool.query(
    `INSERT INTO board_cards (id, board_id, column_id, title, position, assignee_id, mentions, created_by)
     VALUES ($1, $2, $3, $4, 0, $5, '[]'::jsonb, $6)`,
    [card, s.board, s.todo, title, assignee, s.boss],
  )
  return card
}

async function addEvent(s: { companyId: string; boss: string }, title: string, assignee: string): Promise<string> {
  const event = id('evt')
  await pool.query(
    `INSERT INTO calendar_events (id, company_id, created_by, kind, title, assignee_id, agent_prompt, start_at, status)
     VALUES ($1, $2, $3, 'agent_task', $4, $5, 'Post the numbers', NOW() + INTERVAL '10 minutes', 'active')`,
    [event, s.companyId, s.boss, title, assignee],
  )
  return event
}

/** An agent with one conversation gone quiet, one card and one event, in a workspace of its own. */
async function seed() {
  const companyId = id('c')
  await pool.query(
    `INSERT INTO companies (id, name, slug, owner_user_id) VALUES ($1, $1, $1, 'test-owner')`,
    [companyId],
  )
  const boss = await addPerson(companyId, 'human', 'Boss')
  const agent = await addPerson(companyId, 'agent', 'Atlas')
  const mate = await addPerson(companyId, 'agent', 'Nova')
  const room = await addRoom(companyId, 'Launch', [boss, agent, mate])
  const board = id('b'), todo = id('todo'), doing = id('doing'), done = id('done')
  await pool.query(`INSERT INTO boards (id, company_id, title, created_by) VALUES ($1, $2, 'Ops', $3)`, [board, companyId, boss])
  await pool.query(
    `INSERT INTO board_columns (id, board_id, title, position) VALUES ($1, $4, 'To Do', 0), ($2, $4, 'Doing', 1), ($3, $4, 'Done', 2)`,
    [todo, doing, done, board],
  )
  const s = { companyId, boss, agent, mate, room, board, todo, doing, done }
  await say(s, room, boss, 'The launch went well, thanks all.', 10)
  return { ...s, card: await addCard(s, 'Tidy the notes', agent), event: await addEvent(s, 'Numbers', agent) }
}
type Seeded = Awaited<ReturnType<typeof seed>>

/** One heartbeat check of an agent: the route's answer and the model calls it took. */
async function check(s: Seeded, agent = s.agent): Promise<{ actionable: boolean; asked: number }> {
  const { rows } = await pool.query<{ computer_id: string | null; runtime_assignment_id: string }>(
    `SELECT computer_id, runtime_assignment_id FROM participants WHERE id = $1`, [agent],
  )
  const token = signAgentToken({
    agentId: agent, companyId: s.companyId, computerId: rows[0].computer_id, assignmentId: rows[0].runtime_assignment_id,
  })
  const callsBefore = modelCalls
  const res = await fetch(`${baseUrl}/runtime/agenda`, { headers: { authorization: `Bearer ${token}` } })
  assert.equal(res.status, 200)
  const { actionable } = await res.json() as { actionable: boolean }
  return { actionable, asked: modelCalls - callsBefore }
}

const passMinutes = (s: Seeded, minutes: number) =>
  pool.query(`UPDATE messages SET created_at = created_at - $2 * INTERVAL '1 minute' WHERE company_id = $1`, [s.companyId, minutes])

async function setAgent(s: Seeded, column: 'name' | 'role' | 'system_prompt', value: string): Promise<void> {
  await pool.query(`UPDATE participants SET ${column} = $2 WHERE id = $1`, [s.agent, value])
  invalidatePersonaCache(s.agent)
}

test('[integration] an agenda that does not change is asked about once, while the silence grows', async () => {
  const s = await seed()
  assert.deepEqual(await check(s), { actionable: false, asked: 1 })
  for (let i = 0; i < 5; i += 1) {
    await passMinutes(s, 2)
    assert.deepEqual(await check(s), { actionable: false, asked: 0 })
  }
})

test('[integration] a no given to one agent does not answer for a namesake with the same agenda', async () => {
  const s = await seed()
  const namesake = await addPerson(s.companyId, 'agent', 'Nova')
  await join(s, namesake)
  await check(s, s.mate)
  assert.equal((await check(s, namesake)).asked, 1)
})

test('[integration] a yes is asked about on every check and still wakes the agent', async () => {
  const s = await seed()
  answer = () => ({ actionable: true, focus: 'Tidy the notes', reason: 'a card waits' })
  assert.deepEqual(await check(s), { actionable: true, asked: 1 })
  assert.deepEqual(await check(s), { actionable: true, asked: 1 })
})

test('[integration] a failed call is asked again on the next check', async () => {
  const s = await seed()
  answer = () => { throw new Error('model is down') }
  assert.deepEqual(await check(s), { actionable: false, asked: 1 })
  assert.deepEqual(await check(s), { actionable: false, asked: 1 })
})

const CHANGES: Array<[string, (s: Seeded) => Promise<unknown>]> = [
  ['a new message in a listed conversation', (s) => say(s, s.room, s.boss, 'One more thing: who sends the invoice?', 6)],
  ['the same words said once more in a listed conversation', async (s) => {
    for (let i = 0; i < 6; i += 1) await say(s, s.room, s.boss, 'Ping', 9)
    await check(s)
    await say(s, s.room, s.boss, 'Ping', 6)
  }],
  ['an edit of a listed message', (s) => pool.query(`UPDATE messages SET body = 'Who sends the invoice?' WHERE conversation_id = $1`, [s.room])],
  ['another conversation that goes quiet', async (s) => say(s, await addRoom(s.companyId, 'Billing', [s.boss, s.agent]), s.boss, 'Can you send the invoice?', 7)],
  ['a listed conversation that becomes active again', (s) => say(s, s.room, s.mate, 'I am on it.', 0)],
  ['a new name for a listed conversation', (s) => pool.query(`UPDATE conversations SET title = 'Urgent: launch' WHERE id = $1`, [s.room])],
  ['someone joining a listed conversation', async (s) => join(s, await addPerson(s.companyId, 'human', 'Client'))],
  ['someone leaving a listed conversation', (s) => pool.query(
    `DELETE FROM conversation_members WHERE conversation_id = $1 AND participant_id = $2`, [s.room, s.mate],
  )],
  ['a new name for someone who spoke', (s) => pool.query(`UPDATE participants SET name = 'The Client' WHERE id = $1`, [s.boss])],
  ['a new card', (s) => addCard(s, 'Send the invoice', s.agent)],
  ['an edit of a card', (s) => pool.query(`UPDATE board_cards SET description = 'Due today', updated_at = NOW() WHERE id = $1`, [s.card])],
  ['a card moved to another column', (s) => pool.query(`UPDATE board_cards SET column_id = $2 WHERE id = $1`, [s.card, s.doing])],
  ['a finished card', (s) => pool.query(`UPDATE board_cards SET column_id = $2 WHERE id = $1`, [s.card, s.done])],
  ['a new event', (s) => addEvent(s, 'Client call', s.agent)],
  ['an event moved to another time', (s) => pool.query(`UPDATE calendar_events SET start_at = start_at + INTERVAL '5 minutes' WHERE id = $1`, [s.event])],
  ['new instructions for an event', (s) => pool.query(`UPDATE calendar_events SET agent_prompt = 'Send the invoice' WHERE id = $1`, [s.event])],
  ['a cancelled event', (s) => pool.query(`UPDATE calendar_events SET status = 'cancelled' WHERE id = $1`, [s.event])],
  ['a new name for the agent', (s) => setAgent(s, 'name', 'Ledger')],
  ['a new role for the agent', (s) => setAgent(s, 'role', 'Accountant')],
  ['new rules for the agent', (s) => setAgent(s, 'system_prompt', 'You send every invoice yourself.')],
  ['a new rule at the end of long ones', async (s) => {
    await setAgent(s, 'system_prompt', 'Be brief. '.repeat(100))
    await check(s)
    await setAgent(s, 'system_prompt', `${'Be brief. '.repeat(100)}Send every invoice yourself.`)
  }],
]

for (const [what, change] of CHANGES) {
  test(`[integration] a remembered no is asked again after ${what}`, async () => {
    const s = await seed()
    await check(s)
    assert.equal((await check(s)).asked, 0, 'nothing changed yet')
    await change(s)
    assert.equal((await check(s)).asked, 1)
  })
}
