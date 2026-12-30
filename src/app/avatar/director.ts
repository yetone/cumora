/**
 * Runs the mascots on screen. All avatars of one agent (its chat-list row, its
 * messages, the panel) show the same moment, and one loop draws them all. The
 * loop stops when no avatar is visible and starts again when one is.
 *
 * A drawing repaints the list around the avatars, which takes a phone longer
 * than a 120 Hz frame lasts. So the loop runs slower than the display, and it
 * leaves out the avatars that another screen covers, and all of them while a
 * screen may be moving.
 *
 * What a mascot does comes from the stores and the socket, not from React: the
 * agent's status, the kind of tool it runs, its computer, and the messages it
 * posts. What its messages feel like comes from `setMoods`, if anything calls it.
 */
import { ws } from '@/api/client'
import { useComputers } from '@/stores/computers'
import { useParticipants } from '@/stores/participants'
import { sameMascot, type Mascot } from '../../../shared/mascot'
import { isToolKind, type ToolKind } from '../../../shared/toolKind'
import { TALK_KINDS } from '../chat/model'
import { HARDWARE_BACK } from '../hardwareBack'
import { ACTS, type Act } from './acts'
import { faceOf } from './mascot'
import { blendEyes, blendGaze, clamp, easeOut, eyeDrift, gazeDrift, lidsAt, placeEyes, type Eyes, type Gaze } from './motion'
import { advance, modeOf, once, POSTED, programFor, TURN, type Mode, type Playhead, type Step } from './program'
import { createView } from './view'

/** A status that flips for a moment (a 0.2 s tool call) would flash a whole
 *  state in and out. So the first change shows at once, and each one is then
 *  held at least this long, the latest winning. So are the thinking dots and
 *  the cloud, which take each other's place. */
const MIN_HOLD = 1.2
/** Seconds a new face takes to come. */
const FACE_IN = 0.45
/** Seconds the eyes take to turn to what the mascot holds, and back. */
const LOOK_IN = 0.24
/** Seconds the thing it holds takes to rise in, and to sink away. */
const HELD_IN = 0.35
const HELD_OUT = 0.25
/** Seconds the loop waits before it asks for the next display frame: 30
 *  drawings a second at 60 and at 120 Hz. */
const REST = 1 / 40
/** Seconds the avatars hold still after a touch or Back. Screens, sheets and
 *  menus set off then, and the longest slide takes 0.46 s. */
const HOLD = 0.7

interface Doing { mode: Mode; tool: ToolKind | null }
const sameDoing = (a: Doing, b: Doing) => a.mode === b.mode && a.tool === b.tool

interface Avatar { svg: SVGSVGElement; draw: ReturnType<typeof createView>; visible: boolean; drawn: boolean }

/** One agent, as all of its avatars show it. Its times are on its own clock. */
interface Actor {
  /** Seconds this clock is ahead of the shared one, so that agents blink and
   *  look around at their own moments. */
  offset: number
  doing: Doing
  wanted: Doing
  changedAt: number
  timer: number
  head: Playhead
  /** The step on screen and when it began, which is not the playhead's while that one waits. */
  shown: { step: Step; since: number }
  /** When the dots and the cloud last changed places, or the first of them came. */
  swappedAt: number
  face: string
  /** The eyes that the face on screen came from, and when it came. */
  before: Eyes
  facedAt: number
  /** The tool acted out since `since`, and the one it is putting away. */
  act: { kind: ToolKind; since: number } | null
  leaving: { kind: ToolKind; since: number; until: number } | null
  avatars: Set<Avatar>
}

const actors = new Map<string, Actor>()
let moods: Record<string, string> = {}
let scheduled = false
let heldUntil = 0
const reducedMotion = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null
const still = () => reducedMotion?.matches === true

const clock = () => performance.now() / 1000
const timeOf = (actor: Actor) => clock() + actor.offset

function offsetOf(id: string): number {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) | 0
  return (h >>> 0) % 600
}

/** What the stage of the avatar picker plays (../sections/agents/AvatarField.tsx),
 *  by the stage's own id, which no participant has. */
const staged = new Map<string, Mode>()

function doingOf(id: string): Doing {
  const mode = staged.get(id)
  if (mode) return { mode, tool: null }
  const p = useParticipants.getState().byId[id]
  if (!p) return { mode: 'idle', tool: null }
  const now = modeOf(p, p.computerId ? useComputers.getState().byId[p.computerId] : undefined)
  // A newer server can name a kind of tool that this build cannot act out.
  return { mode: now, tool: now === 'working' && isToolKind(p.tool) ? p.tool : null }
}

export const moodOf = (agentId: string): string => moods[agentId] ?? 'calm'

const stepOf = (actor: Actor): Step => actor.head.program.steps[actor.head.index]
const faceFor = (id: string, { tool, face }: Step): string => (tool ? ACTS[tool].face : face ?? moodOf(id))
const isDots = (face: string) => faceOf(face).extra === 'dots'

/** The eyes of the face on screen, on their way from the one before. */
const eyesOf = (actor: Actor, t: number): Eyes => blendEyes(actor.before, faceOf(actor.face), easeOut((t - actor.facedAt) / FACE_IN))

/** Turns a gaze toward what an act holds, `t` seconds into it. */
function turned(gaze: Gaze, kind: ToolKind, t: number, share: number): Gaze {
  return blendGaze(gaze, { ...ACTS[kind].look(t), roll: gaze.roll }, share)
}

/** Draws the moment an agent is in into some of its avatars. */
function draw(id: string, actor: Actor, avatars: Avatar[], now: number) {
  const motion = !still()
  const t = now + actor.offset
  advance(actor.head, t, motion)
  const next = stepOf(actor)
  const swaps = isDots(faceFor(id, next)) !== isDots(actor.face)
  // A step that waits begins once it shows, or its rings would turn around a cloud that is away.
  if (motion && swaps && t - actor.swappedAt < MIN_HOLD) actor.head.since = t
  else {
    actor.shown = { step: next, since: actor.head.since }
    if (swaps) actor.swappedAt = t
  }
  const { step, since } = actor.shown
  const face = faceFor(id, step)
  if (face !== actor.face) {
    actor.before = eyesOf(actor, t)
    actor.face = face
    actor.facedAt = t
  }
  if (step.tool !== actor.act?.kind) {
    actor.leaving = actor.act && { ...actor.act, until: t }
    actor.act = step.tool ? { kind: step.tool, since } : null
  }
  const { act } = actor
  if (actor.leaving && (!motion || t - actor.leaving.until > HELD_OUT || actor.leaving.kind === act?.kind)) actor.leaving = null
  const { leaving } = actor

  const acts: Act[] = []
  // Less motion shows each state once, settled: a second into what it acts out.
  if (act) acts.push(motion ? { kind: act.kind, t: t - act.since, presence: easeOut((t - act.since) / HELD_IN) } : { kind: act.kind, t: 1, presence: 1 })
  if (leaving) acts.push({ kind: leaving.kind, t: t - leaving.since, presence: 1 - easeOut((t - leaving.until) / HELD_OUT) })

  let eyes = motion ? eyesOf(actor, t) : faceOf(face)
  let lids = 1
  let { gaze } = eyes
  if (leaving) gaze = turned(gaze, leaving.kind, t - leaving.since, 1 - easeOut((t - leaving.until) / LOOK_IN))
  if (act) gaze = turned(gaze, act.kind, motion ? t - act.since : 1, motion ? easeOut((t - act.since) / LOOK_IN) : 1)
  if (motion) {
    // Eyes that follow something hold steadier than eyes at rest.
    const drift = gazeDrift(t)
    const loose = act ? 0.2 : 1
    gaze = { yaw: gaze.yaw + drift.yaw * loose, pitch: gaze.pitch + drift.pitch * loose, roll: gaze.roll + drift.roll * loose }
    lids = lidsAt(t)
    // The rings begin with a blink.
    if (step.rings) lids = Math.min(lids, Math.abs(clamp((t - since) / 0.2) * 2 - 1))
  }
  eyes = { ...eyes, gaze }
  const scene = {
    face, t, acts, motion,
    eyes: placeEyes(eyes, lids, motion ? eyeDrift(t) : undefined),
    rings: motion && step.rings ? t - since : null,
  }
  for (const avatar of avatars) {
    avatar.draw(scene)
    avatar.drawn = true
  }
}

/** Whether an avatar keeps its last drawing for now. A new one is always drawn once. */
const rests = (avatar: Avatar, now: number) =>
  avatar.drawn && !still() && (now < heldUntil || avatar.svg.closest('[inert]') !== null)

function frame() {
  scheduled = false
  const now = clock()
  let visible = false
  for (const [id, actor] of actors) {
    const shown = [...actor.avatars].filter((avatar) => avatar.visible)
    if (shown.length > 0) visible = true
    const due = shown.filter((avatar) => !rests(avatar, now))
    if (due.length > 0) draw(id, actor, due, now)
  }
  if (visible && !still()) schedule(REST)
}

/** The wait is a timer: a requested frame makes the page produce one even when nothing changed. */
function schedule(seconds: number) {
  if (scheduled) return
  scheduled = true
  window.setTimeout(() => requestAnimationFrame(frame), seconds * 1000)
}
const wake = () => schedule(0)

function change(actor: Actor) {
  actor.timer = 0
  if (sameDoing(actor.doing, actor.wanted)) return
  const t = timeOf(actor)
  const { mode, tool } = actor.wanted
  // A wink that still waits for the dots marks the change itself, but not one that passed off screen.
  const winks = stepOf(actor) === POSTED && actor.shown.step !== POSTED && t - actor.head.since < POSTED.lasts
  // For less motion nothing marks a turn's start or end.
  const program = winks ? once(POSTED, mode, tool) : programFor(still() ? null : actor.doing.mode, mode, tool)
  actor.head = { program, index: 0, since: t }
  actor.doing = actor.wanted
  actor.changedAt = t
  wake()
}

function request(actor: Actor, wanted: Doing) {
  actor.wanted = wanted
  if (actor.timer || sameDoing(actor.doing, wanted)) return
  const wait = actor.changedAt + MIN_HOLD - timeOf(actor)
  if (wait <= 0) change(actor)
  else actor.timer = window.setTimeout(() => change(actor), wait * 1000)
}

function wink(actor: Actor) {
  if (still()) return
  actor.head = { program: once(POSTED, actor.doing.mode, actor.doing.tool), index: 0, since: timeOf(actor) }
  wake()
}

let wired = false
function wire() {
  if (wired) return
  wired = true
  const sync = () => { for (const [id, actor] of actors) request(actor, doingOf(id)) }
  useParticipants.subscribe((s, prev) => { if (s.byId !== prev.byId) sync() })
  useComputers.subscribe((s, prev) => { if (s.byId !== prev.byId) sync() })
  ws.on((e) => {
    if (e.type !== 'message.new' || !TALK_KINDS.has(e.message.kind)) return
    const actor = actors.get(e.message.authorId)
    // A turn's start or end is a mark already, and a wink would cut it short.
    if (actor && stepOf(actor) !== TURN) wink(actor)
  })
  reducedMotion?.addEventListener('change', wake)
  const hold = () => { heldUntil = clock() + HOLD }
  for (const type of ['touchstart', 'touchmove', 'touchend', 'popstate', HARDWARE_BACK]) window.addEventListener(type, hold, { capture: true, passive: true })
}

/** Avatars off screen (a scrolled-away row, a closed panel) are not drawn. */
const observed = new WeakMap<Element, Avatar>()
const watcher = typeof IntersectionObserver === 'function'
  ? new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      const avatar = observed.get(target)
      if (!avatar || avatar.visible === isIntersecting) continue
      avatar.visible = isIntersecting
      if (isIntersecting) wake()
    }
  })
  : null

function join(agentId: string): Actor {
  wire()
  const known = actors.get(agentId)
  if (known) return known
  const offset = offsetOf(agentId)
  const since = clock() + offset
  const doing = doingOf(agentId)
  const program = programFor(null, doing.mode, doing.tool)
  const [step] = program.steps
  const face = faceFor(agentId, step)
  const actor: Actor = {
    offset, doing, wanted: doing, changedAt: since, timer: 0, head: { program, index: 0, since },
    shown: { step, since }, swappedAt: since,
    face, before: faceOf(face), facedAt: since, act: null, leaving: null, avatars: new Set(),
  }
  actors.set(agentId, actor)
  return actor
}

/** Makes `svg` an avatar of `agentId`. `dress` changes what it wears. */
export function attach(agentId: string, svg: SVGSVGElement, mascot: Mascot): { dress: (mascot: Mascot) => void; detach: () => void } {
  const actor = join(agentId)
  let wears = mascot
  const avatar: Avatar = { svg, draw: createView(svg, mascot, actor.face), visible: watcher === null, drawn: false }
  actor.avatars.add(avatar)
  observed.set(svg, avatar)
  watcher?.observe(svg)
  wake()
  return {
    dress(next) {
      if (sameMascot(wears, next)) return
      wears = next
      avatar.draw = createView(svg, next, actor.face)
      avatar.drawn = false
      wake()
    },
    detach() {
      watcher?.unobserve(svg)
      actor.avatars.delete(avatar)
      if (actor.avatars.size > 0) return
      window.clearTimeout(actor.timer)
      if (actors.get(agentId) === actor) actors.delete(agentId)
    },
  }
}

/** The faces that agents wear while they do nothing else, by agent id: what
 *  their latest messages felt like. An agent without one is calm. */
export function setMoods(next: Record<string, string>): void {
  moods = next
  wake()
}

/** Plays `mode` on the picker's stage `id`, and with `posted` the wink of a
 *  message. `unstage` lets the id go. */
export function stage(id: string, mode: Mode, posted = false): void {
  staged.set(id, mode)
  const actor = actors.get(id)
  if (!actor) return
  // A click answers at once: it moves no screen, and it is no status that flickers.
  heldUntil = 0
  window.clearTimeout(actor.timer)
  actor.swappedAt = -Infinity
  actor.wanted = doingOf(id)
  change(actor)
  if (posted) wink(actor)
}

export function unstage(id: string): void {
  staged.delete(id)
}
