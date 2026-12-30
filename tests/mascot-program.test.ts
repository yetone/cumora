/**
 * What an agent's mascot plays (src/app/avatar/program.ts) and what runs it
 * (director.ts). The mistakes worth catching: an offline computer still shown as
 * busy, a turn's mark replayed on every mount, work that stops moving once its
 * first cycle ends, an avatar that comes back on screen and replays all it
 * missed, a status that flashes by, a cloud that flickers away for its thinking
 * dots, two avatars of one agent that disagree, a loop that runs on for nobody,
 * avatars that draw while a screen slides or under another screen, and a
 * reader's wish for less motion ignored.
 */
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import type { Computer, Participant } from '../src/types'
import * as acts from '../src/app/avatar/acts'
import * as mascot from '../src/app/avatar/mascot'
import * as motion from '../src/app/avatar/motion'
import * as program from '../src/app/avatar/program'
import type { Scene } from '../src/app/avatar/view'
import * as shared from '../shared/mascot'
import * as toolKind from '../shared/toolKind'
import { compileTestStore } from './fixtures/compile-test-store'

const { advance, modeOf, once, POSTED, programFor, TURN } = program
const { TOOL_KINDS } = toolKind
type Mode = program.Mode
type Playhead = program.Playhead

const agent = (over: Partial<Participant> = {}): Participant =>
  ({ id: 'a', kind: 'agent', name: 'A', initial: 'A', avatarBg: '#000', avatarKind: 'mascot', status: 'avail', ...over })
const host = (over: Partial<Computer>): Computer => ({ id: 'c1', kind: 'local', status: 'online', ...over }) as Computer

test('the mode follows the status, and an offline computer wins over it', () => {
  assert.equal(modeOf(agent({ status: 'thinking' }), host({})), 'thinking')
  assert.equal(modeOf(agent({ status: 'working' }), undefined), 'working')
  assert.equal(modeOf(agent({ status: 'waiting' }), undefined), 'waiting')
  assert.equal(modeOf(agent({ status: 'resting' }), undefined), 'offline')
  assert.equal(modeOf(agent({ status: 'thinking' }), host({ status: 'offline' })), 'offline')
  // Cumora Cloud has no computer of the user's to go offline.
  assert.equal(modeOf(agent({ status: 'thinking' }), host({ kind: 'cloud', status: 'offline' })), 'thinking')
  assert.equal(modeOf(agent({ departedAt: '2026-10-18T00:00:00Z' }), undefined), 'offline')
})

test('the rings mark the start and the end of a turn, only on a live change', () => {
  const marked = (from: Mode | null, to: Mode) => programFor(from, to, null).steps[0] === TURN
  for (const [from, to] of [['idle', 'thinking'], ['offline', 'working'], ['working', 'idle'], ['waiting', 'idle']] as const) assert.ok(marked(from, to), `${from} to ${to}`)
  for (const [from, to] of [['thinking', 'working'], ['working', 'waiting'], ['working', 'offline'], ['offline', 'idle'], [null, 'thinking']] as const) assert.ok(!marked(from, to), `${from} to ${to}`)
})

test('work keeps alternating after its mark, and an avatar back on screen skips the loops it missed', () => {
  const head: Playhead = { program: programFor('idle', 'working', null), index: 0, since: 0 }
  const seen: number[] = []
  for (let now = 0; now < 12; now += 0.05) {
    advance(head, now)
    if (seen.at(-1) !== head.index) seen.push(head.index)
  }
  assert.deepEqual(seen.slice(0, 5), [0, 1, 2, 1, 2])
  advance(head, 3600)
  assert.ok(3600 - head.since < 3, `the step on screen began ${3600 - head.since} s ago`)
  assert.ok(head.index > 0)
})

test('a posted message winks once, and a known tool is acted out instead of the rings', () => {
  const head: Playhead = { program: once(POSTED, 'working', 'read'), index: 0, since: 0 }
  advance(head, POSTED.lasts + 0.1)
  assert.equal(head.program.steps[head.index].tool, 'read')
  advance(head, 3600)
  assert.equal(head.program.steps[head.index].tool, 'read')
  // A tool only matters while working.
  assert.deepEqual(programFor('working', 'thinking', 'read').steps, programFor('working', 'thinking', null).steps)
})

test('without loops the playhead leaves the mark and stays on the first step after it', () => {
  const head: Playhead = { program: programFor('idle', 'working', null), index: 0, since: 0 }
  for (const now of [1, 5, 3600]) advance(head, now, false)
  assert.equal(head.index, 1)
})

interface Svg { scenes: Scene[]; closest: () => object | null }

/** The director with real programs and motion, a clock that the test moves, and
 *  avatars that keep the scenes they were asked to draw. */
function setup(t: TestContext, { reduced = false } = {}) {
  let now = 0
  let covered = false
  let frame: (() => void) | null = null
  const heard = new Map<string, () => void>()
  const timers = new Set<{ at: number; run: () => void }>()
  t.mock.method(performance, 'now', () => now * 1000)
  const globals: Record<string, unknown> = {
    matchMedia: () => ({ matches: reduced, addEventListener: () => {} }),
    requestAnimationFrame: (run: () => void) => { frame = run; return 1 },
    window: {
      addEventListener: (type: string, run: () => void) => { heard.set(type, run) },
      setTimeout: (run: () => void, ms: number) => { const timer = { at: now + ms / 1000, run }; timers.add(timer); return timer },
      clearTimeout: (timer: never) => timers.delete(timer),
    },
  }
  for (const [name, value] of Object.entries(globals)) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => { if (before) Object.defineProperty(globalThis, name, before); else Reflect.deleteProperty(globalThis, name) })
  }
  const store = <T,>(byId: Record<string, T>) => {
    let state = { byId }
    const readers: Array<(s: typeof state, prev: typeof state) => void> = []
    return {
      getState: () => state,
      subscribe: (run: (typeof readers)[number]) => { readers.push(run) },
      set(next: Record<string, T>) { const prev = state; state = { byId: next }; for (const run of readers) run(state, prev) },
    }
  }
  const people = store<Participant>({ a: agent() })
  let hear: (e: unknown) => void = () => {}
  const modules: Record<string, unknown> = {
    '@/api/client': { ws: { on: (run: typeof hear) => { hear = run } } },
    '@/stores/computers': { useComputers: store<Computer>({}) },
    '@/stores/participants': { useParticipants: people },
    '../../../shared/mascot': shared,
    '../../../shared/toolKind': toolKind,
    '../chat/model': { TALK_KINDS: new Set(['text']) },
    '../hardwareBack': { HARDWARE_BACK: 'back-key' },
    './acts': acts,
    './mascot': mascot,
    './motion': motion,
    './program': program,
    './view': { createView: ({ scenes }: Svg) => (scene: Scene) => { scenes.push(scene) } },
  }
  const director = {} as {
    attach: (id: string, svg: Svg, look: shared.Mascot) => { dress: (look: shared.Mascot) => void; detach: () => void }
    setMoods: (moods: Record<string, string>) => void
    stage: (id: string, mode: Mode, posted?: boolean) => void
  }
  compileTestStore(new URL('../src/app/avatar/director.ts', import.meta.url))((id: string) => modules[id] ?? assert.fail(`unexpected import ${id}`), director, console)
  return {
    director,
    say: (event: unknown) => hear(event),
    status: (over: Partial<Participant>) => people.set({ a: agent(over) }),
    /** A window event, such as a touch. */
    fire: (type: string) => (heard.get(type) ?? assert.fail(`nobody hears ${type}`))(),
    /** Puts another screen over the avatars, or takes it away. */
    cover: (on: boolean) => { covered = on },
    avatar(id = 'a') {
      const scenes: Scene[] = []
      const svg: Svg = { scenes, closest: () => (covered ? {} : null) }
      return { scenes, ...director.attach(id, svg, shared.mascotOf({ id })), last: () => scenes.at(-1) ?? assert.fail('nothing drawn') }
    },
    /** Runs the timers and the frames of the next `seconds`, one every `tick`. */
    pass(seconds: number, tick = 0.05) {
      let frames = 0
      for (const end = now + seconds; now < end - 1e-9;) {
        now += tick
        for (const timer of [...timers]) if (timer.at <= now) { timers.delete(timer); timer.run() }
        const run = frame
        frame = null
        if (run) { run(); frames++ }
      }
      return frames
    },
  }
}

test('all avatars of an agent show the same moment, and the loop ends with the last of them', (t) => {
  const { avatar, pass } = setup(t)
  const row = avatar(), message = avatar()
  pass(1)
  assert.deepEqual(row.last(), message.last())
  row.detach()
  const drawn = row.scenes.length
  assert.ok(pass(1) > 15)
  assert.equal(row.scenes.length, drawn)
  message.detach()
  assert.ok(pass(1) <= 1, 'nobody is left to draw for')
})

test('a status shows at once, one that flips for a moment is held, and a tool is acted out', (t) => {
  const { avatar, pass, status } = setup(t)
  const { last } = avatar()
  pass(2)
  status({ status: 'thinking' })
  pass(0.1)
  assert.notEqual(last().rings, null, 'the turn opens with the rings')
  status({ status: 'working', tool: 'read' })
  pass(0.2)
  status({ status: 'working', tool: 'write' })
  assert.deepEqual(last().acts, [], 'the change before it is still held')
  pass(1.2)
  assert.deepEqual(last().acts.map((act) => act.kind), ['write'], 'the latest change wins')
  status({ status: 'avail' })
  pass(3)
  assert.deepEqual([last().acts, last().rings, last().face], [[], null, 'calm'])
})

const dotted = ({ face }: Scene) => face === 'think'
/** Seconds that the dots and the cloud each stayed between two swaps, in turn. */
function staysOf(scenes: Scene[]) {
  const swaps = scenes.filter((scene, i) => i > 0 && dotted(scene) !== dotted(scenes[i - 1]))
  return swaps.slice(1).map(({ t }, i) => t - swaps[i].t)
}

test('a turn that ends just after the dots came keeps them for a moment, then the cloud is back with the whole mark', (t) => {
  const { avatar, pass, status } = setup(t)
  const { last, scenes } = avatar()
  pass(2)
  status({ status: 'thinking' })
  pass(motion.RINGS_LAST + 0.1)
  assert.ok(dotted(last()))
  status({ status: 'avail' })
  pass(5)
  const stays = staysOf(scenes)
  assert.equal(stays.length, 1, 'the dots come once and go once')
  assert.ok(stays[0] >= 1.2 && stays[0] < 1.3, `the dots stayed ${stays[0]} s`)
  assert.ok(scenes.filter(dotted).every(({ rings }) => rings === null), 'no rings around a cloud that is away')
  const { rings } = scenes.slice(scenes.findIndex(dotted)).find((scene) => !dotted(scene))!
  assert.ok(rings !== null && rings < 0.1, `the rings are ${rings} s old when the cloud is back`)
  assert.deepEqual([last().face, last().rings], ['calm', null])
})

test('neither the dots nor the cloud flash by, whatever interrupts them, and a swap long after the last is immediate', (t) => {
  const { avatar, pass, say, status } = setup(t)
  const { last, scenes } = avatar()
  const post = () => say({ type: 'message.new', message: { authorId: 'a', kind: 'text' } })
  pass(2)
  status({ status: 'thinking' })
  pass(motion.RINGS_LAST + 0.1)
  post()
  pass(0.1)
  assert.ok(dotted(last()), 'the wink waits for the dots')
  pass(1.2)
  assert.equal(last().face, 'wink')
  status({ status: 'working' })
  pass(0.1)
  assert.equal(last().face, 'wink', 'the dots wait for the wink')
  pass(6)
  status({ status: 'thinking' })
  pass(10)
  assert.ok(dotted(last()))
  post()
  pass(0.1)
  assert.equal(last().face, 'wink')
  pass(POSTED.lasts + 0.1)
  assert.ok(dotted(last()))
  status({ status: 'working', tool: 'read' })
  pass(0.1)
  assert.deepEqual([dotted(last()), last().acts], [true, []], 'nor does the cloud hold a tool while it is away')
  pass(3)
  assert.deepEqual(last().acts.map((act) => act.kind), ['read'])
  const stays = staysOf(scenes)
  assert.ok(stays.length > 6 && stays.every((stay) => stay >= 1.2), `they stayed ${stays.map((stay) => stay.toFixed(2))} s`)
})

test('an avatar that appears with the dots keeps them for a moment too', (t) => {
  const { avatar, pass, say, status } = setup(t)
  status({ status: 'thinking' })
  const { scenes } = avatar()
  pass(0.3)
  say({ type: 'message.new', message: { authorId: 'a', kind: 'text' } })
  pass(2)
  const back = scenes.find((scene) => !dotted(scene))!
  assert.equal(back.face, 'wink')
  assert.ok(back.t - scenes[0].t >= 1.15, `the dots stayed ${back.t - scenes[0].t} s`)
})

test('a wink that waits for the dots is not lost when the turn ends meanwhile', (t) => {
  const { avatar, pass, say, status } = setup(t)
  const { last, scenes } = avatar()
  pass(2)
  status({ status: 'working' })
  // Into the second round of dots, long after the last change of status.
  pass(2 * motion.RINGS_LAST + 1.2 + 0.2)
  assert.ok(dotted(last()))
  const before = scenes.length
  say({ type: 'message.new', message: { authorId: 'a', kind: 'text' } })
  pass(0.1)
  status({ status: 'avail' })
  pass(5)
  assert.equal(scenes.slice(before).find((scene) => !dotted(scene))?.face, 'wink')
  assert.equal(last().face, 'calm')
})

test('a wink that passed while another screen covered the avatar does not take the place of a later turn\'s mark', (t) => {
  const { avatar, cover, pass, say, status } = setup(t)
  const { last } = avatar()
  pass(2)
  cover(true)
  say({ type: 'message.new', message: { authorId: 'a', kind: 'text' } })
  pass(60)
  status({ status: 'thinking' })
  cover(false)
  pass(0.1)
  assert.deepEqual([last().face, last().rings !== null], ['calm', true])
})

test('a message winks, then the face is what the message felt like', (t) => {
  const { avatar, director, pass, say } = setup(t)
  const { last } = avatar()
  pass(1)
  say({ type: 'message.new', message: { authorId: 'a', kind: 'system' } })
  pass(0.1)
  assert.equal(last().face, 'calm', 'a notice is not the agent speaking')
  say({ type: 'message.new', message: { authorId: 'a', kind: 'text' } })
  pass(0.1)
  assert.equal(last().face, 'wink')
  director.setMoods({ a: 'proud' })
  pass(2)
  assert.equal(last().face, 'proud')
  director.setMoods({})
  pass(0.1)
  assert.equal(last().face, 'calm')
})

test('the preview of the editor answers a click at once, a tap too', (t) => {
  const { avatar, director, fire, pass } = setup(t)
  const { last } = avatar('stage:a')
  pass(1)
  director.stage('stage:a', 'thinking')
  pass(motion.RINGS_LAST + 0.1)
  assert.equal(last().face, 'think')
  for (const [mode, face] of [['waiting', 'wait'], ['offline', 'sleep']] as const) {
    fire('touchend')
    director.stage('stage:a', mode)
    pass(0.1)
    assert.equal(last().face, face)
  }
})

test('the preview winks over the mark of a turn, and a real message leaves that mark alone', (t) => {
  const { avatar, director, pass, say, status } = setup(t)
  const preview = avatar('stage:a'), live = avatar()
  pass(2)
  director.stage('stage:a', 'working')
  status({ status: 'thinking' })
  pass(0.1)
  director.stage('stage:a', 'idle', true)
  say({ type: 'message.new', message: { authorId: 'a', kind: 'text' } })
  pass(0.1)
  assert.equal(preview.last().face, 'wink')
  assert.deepEqual([live.last().face, live.last().rings !== null], ['calm', true])
})

test('the avatars hold still after a touch or Back for as long as a screen slides, and no longer than a second', (t) => {
  const { avatar, fire, pass } = setup(t)
  const { scenes } = avatar()
  const drawnIn = (seconds: number) => { const before = scenes.length; pass(seconds); return scenes.length - before }
  assert.ok(drawnIn(0.5) > 5)
  for (const type of ['touchstart', 'touchend', 'popstate', 'back-key']) {
    fire(type)
    assert.equal(drawnIn(0.46), 0, type)
    drawnIn(0.54)
    assert.ok(drawnIn(0.5) > 5, type)
  }
})

test('an avatar rests under another screen, moves again once it shows, and is never blank', (t) => {
  const { avatar, cover, pass } = setup(t)
  const { scenes, dress } = avatar()
  pass(0.5)
  cover(true)
  const before = scenes.length
  pass(0.5)
  assert.equal(scenes.length, before)
  dress({ color: 'red', props: [], weather: null })
  pass(0.5)
  assert.equal(scenes.length, before + 1, 'new clothes are drawn once')
  const late = avatar('b')
  pass(0.5)
  assert.equal(late.scenes.length, 1, 'so is an avatar that appears there')
  cover(false)
  pass(0.5)
  assert.ok(scenes.length > before + 5)
})

test('a kind of tool from a newer server is acted out like a tool without a kind', (t) => {
  const { avatar, pass, status } = setup(t)
  const { last, scenes } = avatar()
  status({ status: 'working', tool: 'database' as never })
  // Past the mark of the turn's start.
  pass(3)
  const before = scenes.length
  pass(1)
  assert.ok(scenes.length > before, 'the drawing goes on')
  assert.deepEqual(last().acts, [])
  avatar()
})

test('for less motion each state is one picture, without rings, winks or a running loop', (t) => {
  const { avatar, cover, fire, pass, say, status } = setup(t, { reduced: true })
  const { last } = avatar()
  // No later drawing brings a state that a slide or another screen kept out.
  cover(true)
  for (const tool of TOOL_KINDS) {
    fire('touchstart')
    status({ status: 'working', tool })
    assert.ok(pass(2) <= 2, 'one frame per change')
    assert.deepEqual(last().acts, [{ kind: tool, t: 1, presence: 1 }])
    assert.deepEqual([last().rings, last().motion], [null, false])
  }
  say({ type: 'message.new', message: { authorId: 'a', kind: 'text' } })
  assert.equal(pass(1), 0)
  status({ status: 'thinking' })
  // A slow frame: the dots come late, and the next change follows them sooner.
  pass(0.5, 0.5)
  assert.equal(last().face, 'think')
  status({ status: 'avail' })
  assert.equal(pass(2), 1)
  assert.equal(last().face, 'calm')
})

/** The roster of a workspace with the one agent, and what it hears from the server. */
async function rosterWith(t: TestContext, one: Participant) {
  t.mock.timers.enable({ apis: ['setInterval'] })
  let hear: (e: unknown) => void = () => {}
  let woken = 0
  const modules: Record<string, unknown> = {
    zustand: await import('zustand'),
    '@/lib/avatarCache': { wakeAvatarImgs: () => { woken++ } },
    '@/lib/tenant-events': {},
    '@/stores/auth': { commitIfContextCurrent: async <T,>(ask: () => Promise<T>, commit: (answer: T) => void) => commit(await ask()) },
    '@/api/client': {
      api: { getParticipants: async () => [one] },
      ws: { connect() {}, on: (run: typeof hear) => { hear = run } },
    },
  }
  const roster = {} as typeof import('../src/stores/participants')
  compileTestStore(new URL('../src/stores/participants.ts', import.meta.url))((name: string) => modules[name], roster, console)
  const settle = () => new Promise((resolve) => setImmediate(resolve))
  roster.bootParticipants()
  await settle()
  return { hear, settle, useParticipants: roster.useParticipants, woken: () => woken }
}

test('an avatar that somebody saves shows at once, and a new portrait keeps the mascot', async (t) => {
  const { hear, useParticipants } = await rosterWith(t, agent({ avatarKind: 'mascot', mascot: null }))
  const shown = () => { const { avatarKind, avatarUrl, mascot } = useParticipants.getState().byId.a; return [avatarKind, avatarUrl, mascot?.color] }
  const avatar = { type: 'participants.avatar', participantId: 'a' }
  hear({ ...avatar, avatarUrl: null, avatarKind: 'mascot', mascot: { color: 'pink', props: [], weather: null } })
  assert.deepEqual(shown(), ['mascot', null, 'pink'])
  hear({ ...avatar, avatarUrl: 'u', avatarKind: 'portrait' })
  assert.deepEqual(shown(), ['portrait', 'u', 'pink'])
})

test('a portrait drawn for an agent that shows its mascot is kept apart from the picture, and goes when the server says it is gone', async (t) => {
  const { hear, useParticipants } = await rosterWith(t, agent({ avatarKind: 'mascot', mascot: null }))
  const kept = () => { const { avatarUrl, portraitUrl } = useParticipants.getState().byId.a; return [avatarUrl, portraitUrl] }
  const avatar = { type: 'participants.avatar', participantId: 'a', avatarKind: 'mascot', avatarUrl: null }
  hear({ ...avatar, portraitUrl: 'p' })
  assert.deepEqual(kept(), [null, 'p'])
  hear({ ...avatar, portraitUrl: null })
  assert.deepEqual(kept(), [null, null])
  hear({ ...avatar, avatarUrl: 'p' })
  assert.deepEqual(kept(), ['p', undefined], 'a server from before portraitUrl sends the portrait as the picture')
})

test('a roster keeps an avatar kind that the server did not send as missing, which tells a server from before mascots', async (t) => {
  const { avatarKind: _, ...old } = agent()
  const { useParticipants } = await rosterWith(t, old)
  assert.equal(useParticipants.getState().byId.a.avatarKind, undefined)
})

test('an agent keeps its tool while its status is renewed and the roster is read again, but not over a gap in the socket', async (t) => {
  const at = new Date().toISOString()
  const { hear, settle, useParticipants, woken } = await rosterWith(t, agent({ status: 'working', statusUpdatedAt: at }))
  const tool = () => useParticipants.getState().byId.a.tool

  const status = { type: 'participants.status', participantId: 'a', status: 'working', statusUpdatedAt: at }
  hear({ ...status, tool: 'read' })
  hear(status)
  await useParticipants.getState().refresh()
  assert.equal(tool(), 'read')
  // Another turn may have begun meanwhile, with another tool.
  hear({ type: 'hello' })
  await settle()
  assert.equal(tool(), null)
  assert.equal(woken(), 1, 'pictures that failed while the server was away are tried again')
  hear({ ...status, tool: 'terminal' })
  assert.equal(tool(), 'terminal')
})
