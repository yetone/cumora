import { ensureDirectConversation } from './agents/private_chat.js'
import { openQuestions, type OpenQuestion } from './asks.js'
import { postDispatchMessage } from './calendar.js'
import { pool } from './db/pool.js'
import { redis } from './redis.js'

const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS
const SWEEP_MS = 60_000
const FIRST_MS = 6 * HOUR_MS
const AGAIN_MS = DAY_MS
const GAP_MS = 3 * HOUR_MS
const RETRY_MS = 10 * 60_000
const STALE_MS = 7 * DAY_MS
const LAST_MS = STALE_MS + AGAIN_MS

const BRIEF =
  `Run \`cumora ask list\` and decide each question over ${FIRST_MS / HOUR_MS} hours old. ` +
  'Close it (`cumora ask close`) if answered in a message, asked again by you or another agent, no longer needed, ' +
  `or over ${STALE_MS / DAY_MS} days old. If what it asks changed, close it and ask anew with \`cumora ask\`. ` +
  'Otherwise, if you have not reminded them in its room yet, remind them there once, briefly (deep in their night, ' +
  'book a one-shot `cumora calendar create` for their morning instead). Write about a question only in its own room. ' +
  'Put a plain-message question of yours that still waits in a card too.'

export interface Waiting { companyId: string; agentId: string; question: OpenQuestion }

interface DueAgent { companyId: string; agentId: string; questions: OpenQuestion[] }

export function dueAgents(waiting: readonly Waiting[], recent: ReadonlySet<string>): DueAgent[] {
  const agents = new Map<string, DueAgent>()
  const due: DueAgent[] = []
  for (const { companyId, agentId, question } of waiting) {
    const key = `${companyId} ${agentId}`
    let agent = agents.get(key)
    if (!agent) agents.set(key, agent = { companyId, agentId, questions: [] })
    agent.questions.push(question)
    if (!recent.has(question.messageId) && !due.includes(agent)) due.push(agent)
  }
  return due
}

const questionKey = (messageId: string) => `cumora:ask-again:q:${messageId}`
const agentKey = (companyId: string, agentId: string) => `cumora:ask-again:a:${companyId}:${agentId}`

async function waitingQuestions(now: Date): Promise<Waiting[]> {
  const first = new Date(now.getTime() - FIRST_MS)
  const last = new Date(now.getTime() - LAST_MS)
  const { rows } = await pool.query<{ companyId: string; agentId: string }>(
    `SELECT DISTINCT a.company_id AS "companyId", a.agent_id AS "agentId"
       FROM message_asks a
       JOIN participants p
         ON p.id = a.agent_id AND p.company_id = a.company_id
        AND p.kind = 'agent' AND p.departed_at IS NULL
      WHERE a.kind = 'choice' AND a.answered_at IS NULL AND a.dismissed_at IS NULL
        AND a.created_at <= $1 AND a.created_at > $2`,
    [first, last],
  )
  const waiting: Waiting[] = []
  for (const { companyId, agentId } of rows) {
    for (const question of await openQuestions(pool, companyId, agentId, null)) {
      if (question.createdAt <= first && question.createdAt > last) waiting.push({ companyId, agentId, question })
    }
  }
  return waiting.sort((x, y) =>
    x.question.createdAt.getTime() - y.question.createdAt.getTime()
    || x.question.messageId.localeCompare(y.question.messageId))
}

async function ownerRoom(companyId: string, agentId: string): Promise<string> {
  const { rows } = await pool.query<{ user_id: string }>(
    `SELECT m.user_id FROM company_members m
       JOIN users u ON u.id = m.user_id AND u.deleted_at IS NULL
       JOIN participants p ON p.id = m.user_id AND p.company_id = m.company_id AND p.departed_at IS NULL
      WHERE m.company_id = $1 AND m.role = 'owner'
      ORDER BY m.user_id LIMIT 1`,
    [companyId],
  )
  if (!rows[0]) throw new Error(`the workspace ${companyId} has no owner`)
  return ensureDirectConversation({ companyId, firstId: rows[0].user_id, secondId: agentId })
}

export function questionsWake(agentId: string, room: string, count: number, now: Date) {
  return {
    kind: 'calendar_event',
    eventKind: 'questions',
    title: `${count} open question${count === 1 ? '' : 's'}`,
    agentPrompt: BRIEF,
    assigneeId: agentId,
    targetConversationId: room,
    scheduledFor: now.toISOString(),
  }
}

export async function bringUpQuestions(now = new Date()): Promise<{ agentId: string; messageId: string } | null> {
  const waiting = await waitingQuestions(now)
  if (waiting.length === 0) return null
  const seen = await redis.mget(...waiting.map(({ question }) => questionKey(question.messageId)))
  const recent = new Set(waiting.filter((_, i) => seen[i] !== null).map(({ question }) => question.messageId))
  for (const { companyId, agentId, questions } of dueAgents(waiting, recent)) {
    const claim = agentKey(companyId, agentId)
    if (await redis.set(claim, '1', 'PX', GAP_MS, 'NX') !== 'OK') continue
    let messageId: string
    try {
      const room = await ownerRoom(companyId, agentId)
      messageId = await postDispatchMessage({
        event: { company_id: companyId, assignee_id: agentId },
        conversationId: room,
        body: JSON.stringify(questionsWake(agentId, room, questions.length, now)),
      })
    } catch (err) {
      await redis.pexpire(claim, RETRY_MS)
      throw err
    }
    const marks = redis.multi()
    for (const q of questions) marks.set(questionKey(q.messageId), '1', 'PX', AGAIN_MS)
    await marks.exec()
    return { agentId, messageId }
  }
  return null
}

let sweepTimer: NodeJS.Timeout | null = null

export function startAskAgainSweeper(): void {
  if (sweepTimer) return
  sweepTimer = setInterval(() => {
    bringUpQuestions()
      .then((woke) => { if (woke) console.log(`[ask-again] woke ${woke.agentId} about its open questions`) })
      .catch((e: unknown) => console.error('[ask-again] sweep failed:', e instanceof Error ? e.message : String(e)))
  }, SWEEP_MS)
  sweepTimer.unref()
}

export function stopAskAgainSweeper(): void {
  if (sweepTimer) { clearInterval(sweepTimer); sweepTimer = null }
}
