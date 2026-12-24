/**
 * How an agent's mascot moves (src/app/avatar/motion.ts), held to what bloub
 * drew: its eyes and rings are ported from there, and a wrong sign or a swapped
 * axis would only look a little off. The fixture holds bloub's own frames: each
 * eye as the four numbers that turn it, its middle and its half width and half
 * height, and each ring as its two paths and its opacity.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { faceOf } from '../src/app/avatar/mascot'
import {
  blendEyes, easeOut, eyeDrift, gazeDrift, lidsAt, lidsInBlink, placeEyes, ringAt, type Eyes, type PlacedEye,
} from '../src/app/avatar/motion'

type Frame = [number, number, number, number, number, number, number, number]
const bloub = JSON.parse(readFileSync(new URL('./fixtures/mascot-motion.json', import.meta.url), 'utf8')) as {
  rest: Array<[string, number, Frame, Frame]>
  morph: Array<[number, Frame, Frame]>
  blink: Array<[number, Frame, Frame]>
  rings: Array<[number, Array<{ front: string; back: string; opacity: number }>]>
}

function eyesAt(eyes: Eyes, t: number, lids = 1): [PlacedEye, PlacedEye] {
  const drift = gazeDrift(t)
  const gaze = { yaw: eyes.gaze.yaw + drift.yaw, pitch: eyes.gaze.pitch + drift.pitch, roll: eyes.gaze.roll + drift.roll }
  return placeEyes({ ...eyes, gaze }, lids, eyeDrift(t))
}
function sameEyes(drawn: Frame[], got: PlacedEye[], label: string) {
  for (const [i, [a, b, c, d, x, y, rx, ry]] of drawn.entries()) {
    const eye = got[i]
    const turned = eye.transform.slice('matrix('.length, -1).split(' ').map(Number)
    assert.ok(Math.hypot(x - eye.x, y - eye.y) < 1, `${label}: eye ${i} is at ${eye.x} ${eye.y}, not ${x} ${y}`)
    for (const [k, v] of [a, b, c, d].entries()) assert.ok(Math.abs(v - turned[k]) < 0.03, `${label}: eye ${i} is turned by ${turned}`)
    assert.ok(Math.abs(rx - eye.rx) < 0.1 && Math.abs(ry - eye.ry) < 0.1, `${label}: eye ${i} is ${eye.rx} by ${eye.ry}`)
  }
}

test('the eyes sit where bloub drew them, at rest, between two faces and in a blink', () => {
  for (const [face, t, ...eyes] of bloub.rest) sameEyes(eyes, eyesAt(faceOf(face), t), `${face} at ${t}`)
  for (const [t, ...eyes] of bloub.morph) {
    sameEyes(eyes, eyesAt(blendEyes(faceOf('calm'), faceOf('angry'), easeOut((t - 5) / 0.45)), t), `calm to angry at ${t}`)
  }
  for (const [t, ...eyes] of bloub.blink) sameEyes(eyes, eyesAt(faceOf('calm'), t, lidsInBlink(t - 1.4)), `a blink at ${t}`)
})

test('the rings turn as bloub turned them, in front of the body and behind it', () => {
  const points = (d: string) => [...d.matchAll(/[ML](-?[\d.]+) (-?[\d.]+)/g)].map(([, x, y]) => [Number(x), Number(y)])
  for (const [t, rings] of bloub.rings) {
    for (const [i, ring] of rings.entries()) {
      const got = ringAt(i, t)
      assert.ok(Math.abs(ring.opacity - got.opacity) < 0.02, `ring ${i} at ${t} s has opacity ${got.opacity}`)
      for (const side of ['front', 'back'] as const) {
        const [drawn, now] = [points(ring[side]), points(got[side])]
        assert.equal(now.length, drawn.length, `ring ${i} at ${t} s: ${side}`)
        for (const [k, [x, y]] of drawn.entries()) assert.ok(Math.hypot(x - now[k][0], y - now[k][1]) < 0.2, `ring ${i} at ${t} s: ${side} point ${k}`)
      }
    }
  }
})

test('a mascot blinks every 1.7 to 4.6 s, and some blinks are double', () => {
  const starts: number[] = []
  let shut = false
  for (let i = 0; i < 360_000; i++) {
    const blinks = lidsAt(i / 100) < 1
    if (blinks && !shut) starts.push(i / 100)
    shut = blinks
  }
  const gaps = starts.slice(1).map((at, i) => at - starts[i])
  const doubles = gaps.filter((gap) => gap < 0.5).length
  assert.ok(doubles > starts.length * 0.1 && doubles < starts.length * 0.25, `${doubles} of ${starts.length} are double`)
  for (const gap of gaps) assert.ok(gap < 0.5 || (gap > 1.7 && gap < 4.6), `${gap.toFixed(2)} s between two blinks`)
})
