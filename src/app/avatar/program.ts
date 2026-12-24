/**
 * What a mascot plays for what its agent is doing. Pure data and time: the
 * director (director.ts) owns the clock.
 */
import type { Computer, Participant } from '@/types'
import type { ToolKind } from '../../../shared/toolKind'
import type { FaceId } from './mascot'
import { RINGS_LAST } from './motion'

export type Mode = 'idle' | 'thinking' | 'working' | 'waiting' | 'offline'

/** Read like the presence ring (../ui/avatarPresence.ts): an agent whose own
 *  computer is offline is offline, whatever status it last reported. */
export function modeOf(p: Participant, host: Computer | undefined): Mode {
  if (p.departedAt) return 'offline'
  if (host && host.kind !== 'cloud' && host.status !== 'online') return 'offline'
  switch (p.status) {
    case 'thinking': return 'thinking'
    case 'working': return 'working'
    case 'waiting': return 'waiting'
    case 'resting': return 'offline'
    default: return 'idle'
  }
}

/** Something the mascot does for some seconds (Infinity: until its mode
 *  changes): it wears a face instead of the agent's mood, acts out a tool, or
 *  has the rings around it. */
export interface Step { lasts: number; face?: FaceId; tool?: ToolKind; rings?: true }

/** Steps played in order. After the last one, play resumes at `loop`. */
export interface Program { steps: readonly Step[]; loop: number }

const STEPS: Record<Mode, readonly Step[]> = {
  idle: [{ lasts: Infinity }],
  thinking: [{ lasts: Infinity, face: 'think' }],
  // The dots come first: reduced motion draws the first step only, and that
  // one has to read as busy.
  working: [{ lasts: 1.2, face: 'think' }, { lasts: RINGS_LAST, face: 'attentive', rings: true }],
  waiting: [{ lasts: Infinity, face: 'wait' }],
  offline: [{ lasts: Infinity, face: 'sleep' }],
}
const stepsOf = (mode: Mode, tool: ToolKind | null): readonly Step[] =>
  mode === 'working' && tool ? [{ lasts: Infinity, tool }] : STEPS[mode]

/** Marks the start and the end of a turn. */
export const TURN: Step = { lasts: RINGS_LAST, rings: true }
/** The agent posted a message. */
export const POSTED: Step = { lasts: 1.6, face: 'wink' }

const BUSY = new Set<Mode>(['thinking', 'working', 'waiting'])

/** The program for `to`. A live change into a turn or out of one opens with its
 *  mark. `from` is null when there is no change to mark, such as an avatar that
 *  has just appeared. */
export function programFor(from: Mode | null, to: Mode, tool: ToolKind | null): Program {
  const steps = stepsOf(to, tool)
  const marked = from !== null && (BUSY.has(from) ? to === 'idle' : BUSY.has(to))
  return marked ? opening(TURN, steps) : { steps, loop: 0 }
}
/** A step that plays once before the mode's own. */
export const once = (step: Step, mode: Mode, tool: ToolKind | null): Program => opening(step, stepsOf(mode, tool))
const opening = (first: Step, steps: readonly Step[]): Program => ({ steps: [first, ...steps], loop: 1 })

/** Where a program is: the step that plays, and when that step began. */
export interface Playhead { program: Program; index: number; since: number }

/** Moves the playhead past every step that has ended by `now`. Without `loops`
 *  it stays on the first step that would play again. */
export function advance(head: Playhead, now: number, loops = true): void {
  const { steps, loop } = head.program
  const cycle = steps.slice(loop).reduce((sum, step) => sum + step.lasts, 0)
  for (;;) {
    if (!loops && head.index === loop) return
    // An avatar off screen is not advanced, so one that comes back after an
    // hour would step through all of it. Whole loops land on the same step.
    if (head.index >= loop && Number.isFinite(cycle) && now - head.since > cycle) {
      head.since += Math.floor((now - head.since) / cycle) * cycle
    }
    const end = head.since + steps[head.index].lasts
    if (end > now) return
    head.index = head.index + 1 < steps.length ? head.index + 1 : loop
    head.since = end
  }
}
