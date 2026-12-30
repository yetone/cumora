/**
 * Draws one mascot into an <svg>. React renders the empty <svg> once, and from
 * then on only attributes change. Every write costs each avatar on screen a
 * part of every frame, so a part that does not show is not moved, and an
 * attribute that keeps its value is not written.
 */
import type { Mascot } from '../../../shared/mascot'
import { createHeld, LEAN, type Act } from './acts'
import {
  DOTS, dotAttrs, faceAttrs, faceOf, glintAttrs, mascotMarkup, movesOf, paintOf, partsOf, pupilAttrs, starAttrs,
} from './mascot'
import { r2, ringAt, RING_PAINTS, type PlacedEye } from './motion'
import { writer } from './writer'

/** What an agent's avatars show at one moment. */
export interface Scene {
  /** An id of mascot.ts. */
  face: string
  eyes: readonly [PlacedEye, PlacedEye]
  /** The agent's own clock, in seconds. */
  t: number
  /** Seconds since the rings began, or null without rings. */
  rings: number | null
  acts: readonly Act[]
  /** False for a reader who asked for less motion. */
  motion: boolean
}

/** The body floats this far up and down, over this many seconds. */
const FLOAT = { reach: 3, period: 9.5 }
/** A part that comes with a new face fades in over --duration-quick. */
const FADE_MS = 150

let seq = 0

/** The rings, built when an avatar shows them for the first time. */
function createRings(body: Element, id: string): (t: number | null) => void {
  const layers = ['back', 'front'].map((side) => body.querySelector(`[data-part="rings-${side}"]`)!)
  body.querySelector('defs')!.insertAdjacentHTML('beforeend', RING_PAINTS.map(({ colors, from, to }, i) =>
    `<linearGradient id="${id}-ring${i}" gradientUnits="userSpaceOnUse" x1="${from[0]}" y1="${from[1]}" x2="${to[0]}" y2="${to[1]}">`
    + `${colors.map((color, k) => `<stop offset="${k / 2}" stop-color="${color}"/>`).join('')}</linearGradient>`).join(''))
  const [backs, fronts] = layers.map((layer) => {
    layer.innerHTML = RING_PAINTS.map(({ width }, i) => `<path stroke="url(#${id}-ring${i})" stroke-width="${width}"/>`).join('')
    return [...layer.children].map(writer)
  })
  return (t) => {
    for (const i of RING_PAINTS.keys()) {
      const { back, front, opacity } = t === null ? { back: '', front: '', opacity: 0 } : ringAt(i, t)
      backs[i]({ d: back, opacity })
      fronts[i]({ d: front, opacity })
    }
  }
}

/** Fills `svg` with a mascot at rest and returns what draws its next moments. */
export function createView(svg: SVGSVGElement, mascot: Mascot, face: string): (scene: Scene) => void {
  const id = `nx-mascot-avatar-${seq++}`
  svg.innerHTML = `<g data-part="cloud"><g>${mascotMarkup(mascot, face, id, true)}</g><g color="${paintOf(mascot.color).line}"></g></g><g data-part="dots">${DOTS}</g>`
  const [cloud, thought] = svg.children
  const [body, hand] = cloud.children as unknown as [SVGGElement, SVGGElement]
  const writers = (selector: string) => [...body.querySelectorAll(selector)].map(writer)
  const writeBody = writer(body)
  const [writeFace] = writers('[data-part="face"]')
  const eyeParts = [0, 1].map((i) => {
    const [place, pupil, glint] = writers(`[data-part="eye${i}"], [data-part="eye${i}"] > *`)
    const [happy] = writers(`[data-worn="happy${i}"] > g`)
    const [closed] = writers(`[data-worn="closed${i}"] > g`)
    return { place, pupil, glint, happy, closed }
  })
  const dots = [...thought.children].map(writer)
  const stars = writers('[data-worn="stars"] > path')
  const moving = writers('[data-moves]')
  const moves = movesOf(mascot)
  const switched = [...body.querySelectorAll<SVGGElement>('[data-worn]')]
  const drawHeld = createHeld(hand)
  let drawRings: ReturnType<typeof createRings> | null = null
  let worn: string
  let { arcs, extra } = faceOf(face)

  function wear(next: string, fade: boolean) {
    worn = next
    const look = faceOf(next)
    ;({ arcs, extra } = look)
    svg.toggleAttribute('data-thinking', extra === 'dots')
    // The cloud leaves with the face it had.
    if (extra === 'dots') return
    const on = partsOf(look)
    for (const node of switched) {
      const comes = on.has(node.dataset.worn!)
      if (comes && fade && node.style.display === 'none') node.animate({ opacity: [0, 1] }, FADE_MS)
      node.style.display = comes ? '' : 'none'
    }
    body.toggleAttribute('data-asleep', next === 'sleep')
  }
  wear(face, false)

  return ({ face: next, eyes, t, rings, acts, motion }) => {
    if (next !== worn) wear(next, motion)
    if (extra === 'dots') {
      if (motion) dots.forEach((write, i) => { write(dotAttrs(t, i)) })
      return
    }
    const at = faceAttrs(...eyes)
    writeFace(at.face)
    for (const [i, { place, pupil, glint, ...shut }] of eyeParts.entries()) {
      const arc = arcs[i]
      if (arc) shut[arc](at.arcs[i])
      if (arc) continue
      const { rx, ry, transform } = eyes[i]
      place({ transform })
      pupil(pupilAttrs(rx, ry))
      glint(glintAttrs(rx, ry))
    }
    if (motion) {
      if (extra === 'stars') stars.forEach((write, i) => { write(starAttrs(t, i)) })
      moving.forEach((write, i) => { write(moves[i](t)) })
    }
    if (rings !== null) drawRings ??= createRings(body, id)
    drawRings?.(rings)
    drawHeld(acts)
    const lean = Math.max(0, ...acts.map((act) => act.presence))
    const float = motion ? FLOAT.reach * Math.sin((t / FLOAT.period) * Math.PI * 2) : 0
    writeBody({ transform: `translate(${r2(LEAN.x * lean)} ${r2(LEAN.y * lean + float)}) scale(${r2(1 - (1 - LEAN.scale) * lean)})` })
  }
}
