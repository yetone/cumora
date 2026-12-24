/**
 * How the mascot of an avatar moves, as functions of time: where its eyes are,
 * when they blink, and how the rings turn around it. Nothing here keeps state
 * or touches the DOM, so the same time always gives the same picture.
 *
 * The eyes and the rings are ported from bloub
 * (https://github.com/jeremy-prt/bloub, MIT License, Copyright (c) 2026 Jérémy
 * Perret; the license is in LICENSE.bloub). They lie on a sphere around the
 * body, which is why a head that turns narrows the far eye and why the rings
 * pass behind it. The numbers are bloub's measurements of a video:
 * tests/mascot-motion.test.ts holds them to what bloub drew.
 */
const TAU = Math.PI * 2

export const clamp = (v: number, lo = 0, hi = 1): number => Math.min(hi, Math.max(lo, v))
export const lerp = (a: number, b: number, k: number): number => a + (b - a) * k
/** Two decimals are enough at any size, and keep the attributes short. */
export const r2 = (v: number): number => Math.round(v * 100) / 100
/** The curve of every change of the avatar, from 0 to 1. */
export const easeOut = (k: number): number => 1 - (1 - clamp(k)) ** 5
/** A number from 0 to 1 that looks random and is always the same for `n`. */
const noise = (n: number): number => {
  const v = Math.sin(n * 12.9898 + 78.233) * 43758.5453
  return v - Math.floor(v)
}

/** The sphere's radius in units of the drawing, which is 240 wide. */
const RADIUS = 100

/** The cloud: a pill with three bumps, as circles around the middle [x, y, r].
 *  The pill is the first and the last one with everything between them. */
const CIRCLES = [[-66.7, 27.6, 36.8], [-50.6, -2.3, 34.5], [-1.15, -29.9, 46], [50.6, -6.9, 35.65], [66.7, 27.6, 36.8]] as const
/** Its outline, along the arcs of those circles. */
export const CLOUD = 'M66.7 64.4H-66.7A36.8 36.8 0 0 1 -85 -4.3A34.5 34.5 0 0 1 -46.7 -36.6A46 46 0 0 1 43.3 -41.8A35.65 35.65 0 0 1 86.1 -3.7A36.8 36.8 0 0 1 66.7 64.4Z'

/** How far the outline is from the middle toward the direction (x, y). */
function cloudRadius(x: number, y: number): number {
  const length = Math.hypot(x, y) || 1
  const ux = x / length
  const uy = y / length
  let far = 0
  for (const [cx, cy, r] of CIRCLES) {
    const along = ux * cx + uy * cy
    const reach = r * r - (cx * cx + cy * cy) + along * along
    if (reach >= 0) far = Math.max(far, along + Math.sqrt(reach))
  }
  const [cx, cy, r] = CIRCLES[0]
  const toBottom = (cy + r) / uy
  return uy > 0 && Math.abs(ux * toBottom) <= -cx ? Math.max(far, toBottom) : far
}

/** Where the head points, in degrees: right, up, and tilted clockwise. */
export interface Gaze { yaw: number; pitch: number; roll: number }
/** An eye's width and height in sphere radii, its tilt in degrees, and how far
 *  open it is, from 0 to 1. */
export interface Eye { w: number; h: number; tilt: number; open: number }
/** Eyes as a face has them. `split` is half the angle between the two. */
export interface Eyes { gaze: Gaze; split: number; eyes: readonly [Eye, Eye] }

const blendEye = (a: Eye, b: Eye, k: number): Eye =>
  ({ w: lerp(a.w, b.w, k), h: lerp(a.h, b.h, k), tilt: lerp(a.tilt, b.tilt, k), open: lerp(a.open, b.open, k) })
export const blendGaze = (a: Gaze, b: Gaze, k: number): Gaze =>
  ({ yaw: lerp(a.yaw, b.yaw, k), pitch: lerp(a.pitch, b.pitch, k), roll: lerp(a.roll, b.roll, k) })
/** The eyes on their way from one face to another. */
export const blendEyes = (a: Eyes, b: Eyes, k: number): Eyes => ({
  gaze: blendGaze(a.gaze, b.gaze, k),
  split: lerp(a.split, b.split, k),
  eyes: [blendEye(a.eyes[0], b.eyes[0], k), blendEye(a.eyes[1], b.eyes[1], k)],
})

type Vector = readonly [number, number, number]
/** Turns two axes of a frame in the plane they span. */
function turn(u: Vector, v: Vector, degrees: number): [Vector, Vector] {
  const c = Math.cos((degrees * TAU) / 360)
  const s = Math.sin((degrees * TAU) / 360)
  return [
    [u[0] * c + v[0] * s, u[1] * c + v[1] * s, u[2] * c + v[2] * s],
    [v[0] * c - u[0] * s, v[1] * c - u[1] * s, v[2] * c - u[2] * s],
  ]
}

/** An eye on screen: its middle, its half width and half height before the
 *  sphere turns it, and the transform that puts it in place. */
export interface PlacedEye { x: number; y: number; rx: number; ry: number; transform: string }

/** Places the eyes of a face. `lids` closes them, from 1 down to 0. The drift
 *  moves them a little, in units of the drawing. */
export function placeEyes({ gaze, split, eyes }: Eyes, lids = 1, drift = { x: 0, y: 0 }): [PlacedEye, PlacedEye] {
  let front: Vector = [0, 0, 1]
  let right: Vector = [1, 0, 0]
  let down: Vector = [0, 1, 0]
  ;[front, right] = turn(front, right, gaze.yaw)
  ;[down, front] = turn(down, front, gaze.pitch)
  ;[right, down] = turn(right, down, gaze.roll)

  const place = (eye: Eye, side: -1 | 1): PlacedEye => {
    const [at, across] = turn(front, right, split * side)
    const [a, c] = turn(across, down, eye.tilt)
    // The sphere is wider than the cloud, so an eye moves in as far as the
    // cloud's edge is from the sphere's in its direction.
    const fit = cloudRadius(at[0], at[1])
    const x = r2(at[0] * fit + drift.x)
    const y = r2(at[1] * fit + drift.y)
    // A lid presses the eye flat on screen, not along its own axis.
    const open = 0.06 + 0.94 * clamp(Math.min(lids, eye.open))
    return {
      x, y, rx: (eye.w * RADIUS) / 2, ry: (eye.h * RADIUS) / 2,
      transform: `matrix(${r2(a[0])} ${r2(a[1] * open)} ${r2(c[0])} ${r2(c[1] * open)} ${x} ${y})`,
    }
  }
  return [place(eyes[0], -1), place(eyes[1], 1)]
}

/** Three sines whose sum comes back after `period` seconds, from -1 to 1. */
function wave(t: number, period: number, seed: number): number {
  const p = (t / period) * TAU
  return 0.55 * Math.sin(p + seed) + 0.3 * Math.sin(2 * p + seed * 1.7 + 1.1) + 0.15 * Math.sin(3 * p + seed * 2.3 + 2.4)
}
/** A resting head never holds quite still. No two periods share a factor, so
 *  the eye finds no loop. */
export const gazeDrift = (t: number): Gaze => ({
  yaw: wave(t, 11.3, 0.4) * 5.5 + wave(t, 3.7, 2.1) * 1.6,
  pitch: wave(t, 9.1, 1.3) * 4.2 + wave(t, 4.3, 0.7) * 1.3,
  roll: wave(t, 13.7, 3.2) * 2.2,
})
export const eyeDrift = (t: number) => ({ x: wave(t, 7.9, 1.9) * 0.6, y: wave(t, 5.3, 0.3) * 0.7 })

const BLINK = 0.18
/** How far open the lids are `since` seconds after a blink began: they close
 *  faster than they open. */
export function lidsInBlink(since: number): number {
  const k = since / BLINK
  if (k < 0 || k > 1) return 1
  return k < 0.45 ? 1 - k / 0.45 : (k - 0.45) / 0.55
}
/** The lids at `t`: a blink every 1.9 to 4.6 s, now and then two in a row. */
export function lidsAt(t: number): number {
  const n = Math.floor(t / 3.25)
  const since = t - n * 3.25 - noise(n) * 1.35
  const second = noise(n + 0.5) < 0.18 ? lidsInBlink(since - 0.24) : 1
  return Math.min(lidsInBlink(since), second)
}

/** The rings circle the body, half of each in front of it, for this long. */
export const RINGS_LAST = 1.3
const RINGS = [
  { a: 137.43, flat: 0.2749, tilt: 0.1116, speed: 3.5313, phase: 3.5216, sweep: 0.7453 },
  { a: 134.78, flat: 0.3169, tilt: 1.0093, speed: 3.4113, phase: 6.1469, sweep: 0.6468 },
  { a: 139.6, flat: 0.4073, tilt: 1.104, speed: 3.6807, phase: 1.0628, sweep: 0.8413 },
] as const
/** What of a ring does not change while it turns: its width, and its colors
 *  along a line across it. */
export const RING_PAINTS = [
  { width: 5.26, colors: ['#d37169', '#d3a969', '#c5d369'], from: [-136.58, -5.31], to: [136.58, 25.31] },
  { width: 6.02, colors: ['#add369', '#72d369', '#69d39b'], from: [-71.76, -104.09], to: [71.76, 124.09] },
  { width: 5.62, colors: ['#69d39e', '#69d2d3', '#699cd3'], from: [-62.83, -114.67], to: [62.83, 134.67] },
] as const

/** Ring `i`, `t` seconds after the rings began: the part of it in front of the
 *  body, the part behind it, and its opacity. */
export function ringAt(i: number, t: number): { front: string; back: string; opacity: number } {
  const { a, flat, tilt, speed, phase, sweep } = RINGS[i]
  const cos = Math.cos(tilt)
  const sin = Math.sin(tilt)
  const paths = { front: '', back: '' }
  let last = ''
  for (let step = 0; step <= 64; step++) {
    const angle = phase + (t * speed + (step / 64) * sweep) * TAU
    const across = Math.cos(angle)
    const along = Math.sin(angle)
    const side = along < 0 ? 'back' : 'front'
    paths[side] += `${side === last ? 'L' : 'M'}${r2(a * (across * cos - along * sin * flat))} ${r2(a * (across * sin + along * cos * flat) + 10)}`
    last = side
  }
  return { ...paths, opacity: r2(clamp((t - i * 0.06) / 0.14) * clamp((1.22 - t) / 0.34)) }
}
