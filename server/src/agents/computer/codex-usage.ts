import { createReadStream } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { rolloutsIn } from './codex-session-migration.js'

/** `input` includes the cached tokens and `output` the reasoning ones. */
export interface CodexTokens { input: number; cached: number; output: number }

const FIELDS = ['input', 'cached', 'output'] as const

/** Tokens spent by the last `turns` turns of a saved thread. Throws when the
 *  thread's session log does not say.
 *
 *  `codex exec` cannot be asked: after a resume, the usage it prints counts the
 *  thread's whole life. Its log keeps the same running total after each model
 *  call, so a turn spent what the total grew by. A total may be logged twice, and
 *  drops to zero when Codex runs out of context while compacting. Codex may also
 *  rewrite an old log when it starts, so a turn is found by its start record and
 *  not by how long the log was before the run. */
export async function codexTurnTokens(home: string, threadId: string | null, turns: number): Promise<CodexTokens> {
  const logs = (await rolloutsIn(home)).filter((rollout) => rollout.threadId === threadId)
  if (logs.length !== 1) throw new Error(`found ${logs.length} session logs for thread ${threadId}`)
  const spent: CodexTokens[] = []
  let total: CodexTokens = { input: 0, cached: 0, output: 0 }
  const lines = createInterface({ input: createReadStream(join(home, logs[0].path)), crlfDelay: Infinity })
  for await (const line of lines) {
    // Nearly all of a log is conversation, which can run to hundreds of megabytes.
    if (!line.includes('"task_started"') && !line.includes('"token_count"')) continue
    let record
    try { record = JSON.parse(line) } catch { continue } // cut short by a crash
    if (record?.type !== 'event_msg') continue
    if (record.payload?.type === 'task_started') spent.push({ input: 0, cached: 0, output: 0 })
    const usage = record.payload?.type === 'token_count' && record.payload.info?.total_token_usage
    if (!usage) continue
    const next = { input: usage.input_tokens, cached: usage.cached_input_tokens, output: usage.output_tokens }
    const turn = spent.at(-1)
    if (turn) for (const field of FIELDS) turn[field] += Math.max(0, next[field] - total[field])
    total = next
  }
  if (!turns || spent.length < turns) throw new Error(`found ${spent.length} of ${turns} turns in ${logs[0].path}`)
  const sum: CodexTokens = { input: 0, cached: 0, output: 0 }
  for (const turn of spent.slice(-turns)) for (const field of FIELDS) sum[field] += turn[field]
  if (!(sum.input + sum.cached + sum.output > 0)) throw new Error(`found no token counts for this turn in ${logs[0].path}`)
  return sum
}
