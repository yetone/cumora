/**
 * An agent's mascot (shared/mascot.ts) and its picture
 * (src/app/avatar/mascot.ts). The mistakes worth catching: two apps that read a
 * different mascot from the same agent, a random one that a teammate wears
 * already, two looks that are the same picture, an id from a newer app that
 * breaks the drawing, a moving part that gets its neighbour's motion, and an
 * avatar that stays behind when the app's own mascot is redrawn.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import {
  describeMascot, MASCOT_COLORS, MASCOT_PROPS, MASCOT_WEATHER, mascotOf, pictureOf, randomMascot, readMascot, sameMascot, type Mascot,
} from '../shared/mascot'
import { faceOf, mascotMarkup, mascotSvg, movesOf } from '../src/app/avatar/mascot'
import { CLOUD } from '../src/app/avatar/motion'

const plain: Mascot = { color: 'blue', props: [], weather: null }
const looks: Mascot[] = [
  ...MASCOT_COLORS.map((color) => ({ ...plain, color })),
  ...MASCOT_PROPS.map((id) => ({ ...plain, props: [id] })),
  ...MASCOT_WEATHER.map((weather) => ({ ...plain, weather })),
]

test('an agent that nobody dressed looks the same in every app and release', () => {
  const read = Object.fromEntries(['atlas', 'iris', 'release-notes', '새싹', 'a'].map((id) => [id, describeMascot(mascotOf({ id }))]))
  assert.deepEqual(read, {
    atlas: 'a cloud mascot in turquoise with rainbow',
    iris: 'a cloud mascot in red with rainbow',
    'release-notes': 'a cloud mascot in ink with scarf',
    새싹: 'a cloud mascot in red with beret',
    a: 'a cloud mascot in turquoise with snow',
  })
  assert.equal(mascotOf({ id: 'atlas', mascot: plain }), plain)
})

test('a random mascot is one that no teammate wears, and its color and extra are the ones the team has least of', () => {
  const team: Mascot[] = []
  const most = (of: (one: Mascot) => string) => Math.max(...Object.values(Object.groupBy(team, of)).map((group) => group!.length))
  // As many as there are: 11 colors with 12 extras.
  for (let i = 1; i <= 132; i++) {
    const next = randomMascot(team)
    assert.equal(next.props.length + (next.weather ? 1 : 0), 1, 'one extra is easier to tell apart at 16px than two')
    assert.ok(!team.some((one) => sameMascot(one, next)), `agent ${i} looks like another: ${describeMascot(next)}`)
    team.push(next)
    assert.equal(most((one) => one.color), Math.ceil(i / 11))
    if (i <= 11) assert.equal(most((one) => one.weather ?? one.props[0]), 1)
  }
  assert.ok(randomMascot(team))
})

test('a request is read as a mascot only if it is one', () => {
  assert.deepEqual(readMascot({ color: 'pink', props: ['tie', 'tie'] }), { color: 'pink', props: ['tie'], weather: null })
  // An app can be newer than its server, and the other way round.
  assert.deepEqual(readMascot({ color: 'gold', props: ['crown'], weather: 'fog' }), { color: 'gold', props: ['crown'], weather: 'fog' })
  for (const bad of [null, 'pink', {}, { color: 'pink' }, { color: 'pink', props: 'tie' }, { color: 'Pink', props: [] },
    { color: 'pink', props: ['"/><script>'] }, { color: 'pink', props: [], weather: 3 }, { color: 'pink', props: Array(17).fill('tie') }]) {
    assert.equal(readMascot(bad), null, JSON.stringify(bad))
  }
})

test('the picks count, not their order', () => {
  const worn = { ...plain, props: ['tie', 'beret'] }
  assert.equal(sameMascot(worn, { ...plain, props: ['beret', 'tie'] }), true)
  assert.equal(mascotMarkup(worn, 'calm', 'c'), mascotMarkup({ ...plain, props: ['beret', 'tie'] }, 'calm', 'c'))
  for (const other of [{ ...worn, color: 'red' }, { ...worn, weather: 'sun' }, { ...worn, props: ['tie'] }, { ...worn, props: ['tie', 'scarf'] }]) {
    assert.equal(sameMascot(worn, other), false, describeMascot(other))
  }
})

test('a portrait shows only where it is chosen, and only an agent has a mascot', () => {
  assert.equal(pictureOf({ avatarKind: 'mascot', avatarUrl: 'u' }), null)
  assert.equal(pictureOf({ avatarKind: 'portrait', avatarUrl: 'u' }), 'u')
  assert.equal(pictureOf({ avatarKind: 'portrait', avatarUrl: '' }), null)
  assert.equal(pictureOf({ avatarUrl: 'u' }), 'u')
})

test('every look and every face is a picture of its own', () => {
  const drawn = looks.map((look) => mascotSvg(look))
  assert.equal(new Set(drawn).size, looks.length)
  const faces = ['calm', 'attentive', 'surprised', 'excited', 'happy', 'laughing', 'angry', 'sad', 'scared', 'suspicious', 'confused',
    'curious', 'proud', 'shy', 'unimpressed', 'sleepy', 'think', 'wait', 'wink', 'sleep']
  assert.equal(new Set(faces.map((id) => mascotSvg(plain, id))).size, faces.length)
})

test('an id this build does not know adds nothing, whatever it is', () => {
  for (const id of ['crown', 'constructor']) {
    assert.equal(mascotSvg({ color: 'blue', props: [id], weather: id }), mascotSvg(plain))
    assert.equal(faceOf(id), faceOf('calm'))
    assert.match(mascotSvg({ ...plain, color: id }), /stroke="#A6B2C6"/, 'the app’s own mascot stands in for the color')
  }
})

test('each moving part of the picture has its own motion', () => {
  const all: Mascot = { color: 'blue', props: [...MASCOT_PROPS], weather: null }
  for (const look of [...looks, ...MASCOT_WEATHER.map((weather) => ({ ...all, weather }))]) {
    const parts = mascotMarkup(look, 'calm', 'c').match(/data-moves/g)?.length ?? 0
    assert.equal(movesOf(look).length, parts, describeMascot(look))
  }
  // A part keeps the motion that it has alone, whatever else is worn.
  const moving = (look: Mascot) => mascotMarkup(look, 'calm', 'c').split('<g data-moves="">').slice(1)
    .map((part, i) => [part.slice(0, 40), movesOf(look)[i](1)] as const)
  const alone = new Map(looks.flatMap(moving))
  for (const weather of MASCOT_WEATHER) {
    for (const [part, motion] of moving({ ...all, weather })) assert.deepEqual(motion, alone.get(part), part)
  }
})

test('the avatar is the cloud of the app: its colors and its outline', () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
  const tokens = read('../src/app/styles/tokens.css')
  const picture = mascotSvg({ ...plain, color: 'none' }, 'happy')
  for (const name of ['white', 'line', 'sky', 'peach', 'peach-deep', 'eye']) {
    const color = tokens.match(new RegExp(`--mascot-${name}: (#[0-9A-F]{6});`))?.[1] ?? assert.fail(`no --mascot-${name}`)
    assert.ok(picture.includes(color), `${name} is no longer ${color}`)
  }

  const [, body] = read('../src/app/ui/Mascot.tsx').match(/const BODY = \(([\s\S]*?)\n\)/) ?? assert.fail('no BODY')
  const shapes = (tag: string) => [...body.matchAll(new RegExp(`<${tag} ([^/]*)/>`, 'g'))]
    .map(([, attrs]) => Object.fromEntries([...attrs.matchAll(/(\w+)="([\d.]+)"/g)].map(([, key, value]) => [key, Number(value)])))
  const [pill] = shapes('rect')
  const bumps = shapes('circle').map(({ cx, cy, r }) => ({ x: cx, y: cy, r }))
  assert.equal(bumps.length, 3)
  const end = (x: number) => ({ x, y: pill.y + pill.rx, r: pill.rx })
  const arcs = [...CLOUD.matchAll(/A([\d.]+) [\d.]+ 0 0 1 (-?[\d.]+) (-?[\d.]+)/g)].map(([, r, x, y]) => ({ r: Number(r), x: Number(x), y: Number(y) }))
  const circles = [end(pill.x + pill.rx), ...bumps, end(pill.x + pill.width - pill.rx)]
  assert.equal(arcs.length, circles.length)
  // The pill's straight bottom, which the outline starts with, gives the size and the middle.
  const [, right, bottom, left] = CLOUD.match(/^M([\d.]+) ([\d.]+)H(-[\d.]+)/)?.map(Number) ?? assert.fail('no bottom')
  const unit = (right - left) / (pill.width - 2 * pill.rx)
  const place = ({ x, y, r }: { x: number; y: number; r: number }) =>
    ({ x: (x - pill.x - pill.rx) * unit + left, y: (y - pill.y - pill.height) * unit + bottom, r: r * unit })
  for (const [i, circle] of circles.map(place).entries()) {
    assert.ok(Math.abs(arcs[i].r - circle.r) < 0.1, `arc ${i} has the radius ${arcs[i].r}, not ${circle.r}`)
    for (const point of [arcs[i], ...(i > 0 ? [arcs[i - 1]] : [])]) {
      assert.ok(Math.abs(Math.hypot(point.x - circle.x, point.y - circle.y) - circle.r) < 0.2, `arc ${i} does not reach ${point.x} ${point.y}`)
    }
  }
})
