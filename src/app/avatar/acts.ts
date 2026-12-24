/**
 * What a working mascot acts out for the kind of tool its agent runs. It moves
 * up and aside and holds a thing at the lower right, big enough to read on a
 * 28px avatar, and looks at it: a page it reads line by line, a pen that
 * writes on that page, a terminal, a magnifier, a globe.
 *
 * Per frame only transforms, opacity, a dash offset and short paths change.
 */
import type { ToolKind } from '../../../shared/toolKind'
import type { FaceId } from './mascot'
import { clamp } from './motion'
import { writer, type Write } from './writer'

const TAU = Math.PI * 2

/** Where the body goes while it holds something: up, so its face stays free. */
export const LEAN = { x: -28, y: -42, scale: 0.72 }

/** The gaze, in degrees, of the leaning body toward a point of the drawing.
 *  Its face lies flat on the cloud, so a wider turn would carry the eyes off it. */
interface Aim { yaw: number; pitch: number }
const aim = (x: number, y: number): Aim => ({
  yaw: clamp(((x - LEAN.x) / LEAN.scale) * 0.112, -18, 18),
  pitch: clamp(-((y - LEAN.y) / LEAN.scale) * 0.112, -18, 18),
})

// The page and the terminal screen, tilted a little.
const PAGE = { x: 48, y: 52, tilt: -6 }
const tiltCos = Math.cos((PAGE.tilt * Math.PI) / 180)
const tiltSin = Math.sin((PAGE.tilt * Math.PI) / 180)
const onPage = (x: number, y: number) => ({ x: PAGE.x + x * tiltCos - y * tiltSin, y: PAGE.y + x * tiltSin + y * tiltCos })
const LINE_Y = [-30, -12, 6, 24]
const LINE_LENGTH = [60, 48, 60, 36]
const LINE_X = -30

// One line is read per 1.2 s. A page of four is written in 4 s, held, then cleared.
const READ_LINE = 1.2
const WRITE_LINE = 1
const WRITE_PAGE = 4.6

function lensAt(t: number) {
  const w = TAU / 2.6
  return { x: 44 + 26 * Math.sin(w * t), y: 48 + 12 * Math.sin(2 * w * t) }
}

const GLOBE = { x: 50, y: 54, r: 34 }

function penTip(t: number) {
  const c = t % WRITE_PAGE
  const i = Math.min(3, Math.floor(c / WRITE_LINE))
  const p = c >= 4 ? 1 : clamp(c / WRITE_LINE - i)
  // A fast small wiggle is the handwriting. After the page the pen lifts.
  const lift = c >= 4 ? 8 : 0
  return onPage(LINE_X + LINE_LENGTH[i] * p, LINE_Y[i] - 4 + 2.6 * Math.sin(c * TAU * 6) - lift)
}

/** Each kind's face, and where it looks at time t. */
export const ACTS: Record<ToolKind, { face: FaceId; look: (t: number) => Aim }> = {
  read: {
    face: 'attentive',
    look: (t) => {
      const i = Math.floor(t / READ_LINE) % 4
      const at = onPage(LINE_X + LINE_LENGTH[i] * ((t % READ_LINE) / READ_LINE), LINE_Y[i])
      return aim(at.x, at.y)
    },
  },
  write: { face: 'attentive', look: (t) => { const tip = penTip(t); return aim(tip.x, tip.y) } },
  terminal: { face: 'suspicious', look: (t) => aim(PAGE.x - 10 + 12 * Math.sin(t * 1.3), PAGE.y) },
  search: { face: 'curious', look: (t) => { const at = lensAt(t); return aim(at.x, at.y) } },
  web: { face: 'surprised', look: (t) => aim(GLOBE.x + 6 * Math.sin(t * 1.1), GLOBE.y - 4) },
}

const NS = 'http://www.w3.org/2000/svg'
function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const node = document.createElementNS(NS, tag)
  for (const k in attrs) node.setAttribute(k, String(attrs[k]))
  return node
}

/** Draws a thing at `t` seconds since its act began. */
type Draw = (t: number) => void

const pageTransform = (dy = 0) => `translate(${PAGE.x} ${PAGE.y + dy}) rotate(${PAGE.tilt})`

function pageGroup(): { group: SVGGElement; lines: SVGPathElement[] } {
  const group = el('g', { transform: pageTransform() })
  group.append(el('rect', { x: -46, y: -56, width: 92, height: 112, rx: 11, fill: '#fff', stroke: 'currentColor', 'stroke-width': 8 }))
  const lines = LINE_Y.map((y, i) => el('path', {
    d: `M${LINE_X} ${y}h${LINE_LENGTH[i]}`, stroke: '#0a0a0c', 'stroke-width': 8, 'stroke-linecap': 'round', fill: 'none',
  }))
  group.append(...lines)
  return { group, lines }
}

const BUILD: Record<ToolKind, (layer: SVGGElement) => Draw> = {
  read(layer) {
    const { group, lines } = pageGroup()
    layer.append(group)
    const writeLines = lines.map(writer)
    const writePage = writer(group)
    return (t) => {
      const current = Math.floor(t / READ_LINE) % 4
      writeLines.forEach((write, i) => { write({ opacity: i === current ? 0.85 : 0.22 }) })
      writePage({ transform: pageTransform(1.8 * Math.sin(t * 2.4)) })
    }
  },

  write(layer) {
    const { group, lines } = pageGroup()
    for (const [i, line] of lines.entries()) line.setAttribute('stroke-dasharray', String(LINE_LENGTH[i]))
    const pen = el('g', {})
    // The white outline keeps the pen apart from the body it crosses.
    pen.append(
      el('rect', { x: -8, y: -86, width: 16, height: 72, rx: 8, fill: 'currentColor', stroke: '#fff', 'stroke-width': 4, 'paint-order': 'stroke' }),
      el('path', { d: 'M-7.5 -16L7.5 -16L0 0Z', fill: '#2496e8', stroke: '#fff', 'stroke-width': 3, 'paint-order': 'stroke', 'stroke-linejoin': 'round' }),
    )
    layer.append(group, pen)
    const writeLines = lines.map(writer)
    const writePen = writer(pen)
    return (t) => {
      const c = t % WRITE_PAGE
      const fade = c >= 4 ? clamp(1 - (c - 4) / 0.6) : 1
      writeLines.forEach((write, i) => {
        write({ 'stroke-dashoffset': LINE_LENGTH[i] * (1 - clamp(c / WRITE_LINE - i)), opacity: 0.85 * fade })
      })
      const tip = penTip(t)
      writePen({ transform: `translate(${tip.x} ${tip.y}) rotate(26)` })
    }
  },

  terminal(layer) {
    const screen = el('g', { transform: pageTransform() })
    screen.append(el('rect', { x: -46, y: -48, width: 92, height: 96, rx: 11, fill: '#15171c', stroke: 'currentColor', 'stroke-width': 8 }))
    const output = [-26, -10].map((y) => el('path', { d: `M-32 ${y}h40`, stroke: '#8b8f98', 'stroke-width': 7, 'stroke-linecap': 'round' }))
    const cursor = el('rect', { x: -12, y: 12, width: 13, height: 18, rx: 2, fill: '#3ecf8e' })
    screen.append(...output, el('path', {
      d: 'M-33 12L-21 21L-33 30', stroke: '#3ecf8e', 'stroke-width': 7, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none',
    }), cursor)
    layer.append(screen)
    const writeCursor = writer(cursor)
    const writeOutput = output.map(writer)
    return (t) => {
      writeCursor({ opacity: t % 1 < 0.55 ? 1 : 0 })
      // New output every 0.7 s: the lines change length.
      const tick = Math.floor(t / 0.7)
      writeOutput.forEach((write, i) => { write({ d: `M-32 ${i ? -10 : -26}h${22 + ((tick * 37 + i * 23) % 38)}` }) })
    }
  },

  search(layer) {
    const glass = el('g', {})
    glass.append(
      el('path', { d: 'M22 22L50 50', stroke: 'currentColor', 'stroke-width': 13, 'stroke-linecap': 'round' }),
      el('circle', { r: 30, fill: 'rgba(255,255,255,0.85)', stroke: 'currentColor', 'stroke-width': 10 }),
    )
    layer.append(glass)
    const writeGlass = writer(glass)
    return (t) => {
      const at = lensAt(t)
      writeGlass({ transform: `translate(${at.x} ${at.y})` })
    }
  },

  web(layer) {
    const globe = el('g', { transform: `translate(${GLOBE.x} ${GLOBE.y})` })
    // Two meridians half a turn apart sweep across the face as it spins.
    const meridians = [0, 1].map(() => el('ellipse', { ry: GLOBE.r, fill: 'none', stroke: '#fff', 'stroke-width': 4, opacity: 0.85 }))
    globe.append(
      el('circle', { r: GLOBE.r, fill: '#3b93f0', stroke: 'currentColor', 'stroke-width': 7 }),
      el('path', { d: `M${-GLOBE.r} 0h${GLOBE.r * 2}`, stroke: '#fff', 'stroke-width': 4, opacity: 0.85 }),
      ...meridians,
    )
    layer.append(globe)
    const writeMeridians = meridians.map(writer)
    const writeGlobe = writer(globe)
    return (t) => {
      writeMeridians.forEach((write, i) => { write({ rx: Math.abs(GLOBE.r * Math.cos(t * 2.2 + i * Math.PI / 2)) }) })
      writeGlobe({ transform: `translate(${GLOBE.x} ${GLOBE.y + 1.8 * Math.sin(t * 2.4)})` })
    }
  },
}

/** An act on screen: `t` seconds in, and how far its thing has come, from 0 to 1. */
export interface Act { kind: ToolKind; t: number; presence: number }

/** Draws what one avatar holds into `layer`: the act that plays, and one that leaves. */
export function createHeld(layer: SVGGElement): (acts: readonly Act[]) => void {
  const built = new Map<ToolKind, { place: Write; draw: Draw }>()
  const shown = new Set<ToolKind>()
  return (acts) => {
    for (const kind of shown) {
      if (acts.some((act) => act.kind === kind)) continue
      built.get(kind)?.place({ display: 'none' })
      shown.delete(kind)
    }
    for (const { kind, t, presence } of acts) {
      let held = built.get(kind)
      if (!held) {
        const group = el('g', {})
        layer.append(group)
        held = { place: writer(group), draw: BUILD[kind](group) }
        built.set(kind, held)
      }
      shown.add(kind)
      // It rises into place as it comes and sinks as it goes.
      held.place({ display: 'inline', opacity: presence, transform: `translate(0 ${(1 - presence) * 14})` })
      held.draw(t)
    }
  }
}
