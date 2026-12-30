/**
 * Draws the mascot of one agent: Cumora's cloud (../ui/Mascot.tsx) with an
 * outline, feet and cheeks in the agent's color, its props and its weather, and
 * a face. A new face, prop or weather is a new part, never a new picture.
 *
 * Everything here is text and numbers, without the DOM and without `@/`
 * imports, so a server can draw a mascot too. `mascotSvg` is the still picture;
 * view.ts moves the same markup.
 */
import type { Mascot, MascotColor, MascotProp, MascotWeather } from '../../../shared/mascot'
import { CLOUD, clamp, placeEyes, r2, type Eye, type Eyes, type Gaze } from './motion'

const TAU = Math.PI * 2
const WHITE = '#F8F9F7'
const SHADE = '#D9E5EE'
const SKY = '#72B6E3'
const PEACH_DEEP = '#E7AC8E'
const INK = '#061123'
const BADGE = '#2496E8'

/** Each color's outline and feet, and its cheeks. Neighbouring hues also differ
 *  in lightness, which red-green color blindness leaves visible. */
const PAINTS: Record<MascotColor, { line: string; cheek: string }> = {
  ink: { line: '#424249', cheek: '#797981' },
  brown: { line: '#815534', cheek: '#BF906D' },
  gray: { line: '#7A7770', cheek: '#B7B4AC' },
  amber: { line: '#CE7D00', cheek: '#FCC65A' },
  orange: { line: '#CE6600', cheek: '#F9B27A' },
  red: { line: '#C44038', cheek: '#EF958A' },
  purple: { line: '#7656C8', cheek: '#AE9FEC' },
  blue: { line: '#2E8EEF', cheek: '#96CFFF' },
  green: { line: '#009A57', cheek: '#77D0A1' },
  turquoise: { line: '#00AA83', cheek: '#73E0C4' },
  pink: { line: '#CB56A1', cheek: '#F9A9D8' },
}
/** The app's own mascot, for a color this build does not know. */
const PLAIN = { line: '#A6B2C6', cheek: '#F7C6A8' }
const own = <T,>(record: Record<string, T>, id: string): T | undefined => (Object.hasOwn(record, id) ? record[id] : undefined)
/** The colors of a mascot, also for what it holds and for the color picker. */
export const paintOf = (color: string): { line: string; cheek: string } => own(PAINTS, color) ?? PLAIN

type Mouth = 'smile' | 'grin' | 'o' | 'flat' | 'frown' | 'wavy'
/** An eye drawn as an arc instead of an open one. */
type Arc = 'happy' | 'closed'
/** Stars and the badge sit beside the body; the dots take the place of the whole cloud. */
type Extra = 'stars' | 'dots' | 'badge'

export interface Face extends Eyes {
  arcs: readonly [Arc | null, Arc | null]
  mouth: Mouth | null
  extra: Extra | null
}

const eye = (w = 0.27, h = 0.36, tilt = 0, open = 1): Eye => ({ w, h, tilt, open })
const alike = (...of: Parameters<typeof eye>): [Eye, Eye] => [eye(...of), eye(...of)]
const mirrored = (w: number, h: number, tilt: number): [Eye, Eye] => [eye(w, h, tilt), eye(w, h, -tilt)]
const face = (mouth: Mouth | null, { gaze, ...rest }: Partial<Omit<Face, 'gaze' | 'mouth'>> & { gaze?: Partial<Gaze> } = {}): Face =>
  ({ gaze: { yaw: 0, pitch: -6, roll: 0, ...gaze }, split: 16.5, eyes: alike(), arcs: [null, null], extra: null, mouth, ...rest })

const FACES = {
  // The moods of a message.
  calm: face('smile'),
  attentive: face('smile', { gaze: { pitch: 0 }, eyes: alike(0.28, 0.39) }),
  surprised: face('o', { gaze: { pitch: -3 }, split: 18, eyes: alike(0.36, 0.42) }),
  excited: face('grin', { gaze: { pitch: -1 }, split: 18, eyes: alike(0.34, 0.42), extra: 'stars' }),
  happy: face('smile', { gaze: { pitch: -3 }, arcs: ['happy', 'happy'], extra: 'stars' }),
  laughing: face('grin', { gaze: { pitch: -1 }, arcs: ['happy', 'happy'] }),
  angry: face('frown', { eyes: mirrored(0.3, 0.2, 28) }),
  sad: face('frown', { gaze: { pitch: -11 }, eyes: mirrored(0.25, 0.32, -22) }),
  scared: face('wavy', { gaze: { pitch: -9 }, split: 18, eyes: alike(0.36, 0.4) }),
  suspicious: face('flat', { gaze: { yaw: 9 }, eyes: [eye(0.27, 0.32), eye(0.28, 0.14)] }),
  confused: face('wavy', { gaze: { yaw: -8, roll: 8 }, eyes: [eye(0.28, 0.38), eye(0.28, 0.16, 10)] }),
  curious: face('o', { gaze: { yaw: 10, pitch: 0, roll: -10 }, eyes: [eye(0.3, 0.4), eye(0.26, 0.34)] }),
  proud: face('smile', { gaze: { pitch: 4 }, arcs: ['closed', 'closed'] }),
  shy: face('smile', { gaze: { yaw: -13, pitch: -11 }, split: 14, eyes: alike(0.22, 0.28) }),
  unimpressed: face('flat', { gaze: { yaw: -11 }, eyes: alike(0.28, 0.13) }),
  sleepy: face('o', { gaze: { pitch: -9 }, eyes: alike(0.27, 0.34, 0, 0.4) }),
  // What the agent is doing (program.ts).
  think: face(null, { extra: 'dots' }),
  wait: face('smile', { gaze: { pitch: 0 }, eyes: alike(0.28, 0.39), extra: 'badge' }),
  wink: face('smile', { gaze: { roll: 5 }, arcs: [null, 'happy'] }),
  sleep: face('o', { gaze: { pitch: -9 }, arcs: ['closed', 'closed'] }),
} satisfies Record<string, Face>
export type FaceId = keyof typeof FACES
/** The face `id`, or the calm one for an id this build does not know. */
export const faceOf = (id: string): Face => own<Face>(FACES, id) ?? FACES.calm

/** The names of the parts a face wears, of those the markup has. */
export const partsOf = ({ arcs, mouth, extra }: Face): Set<string | null> =>
  new Set([mouth, extra, ...arcs.map((arc, i) => `${arc ?? 'open'}${i}`)])

const MOUTHS: Record<Mouth, string> = {
  smile: 'M-10 0Q0 9 10 0',
  grin: 'M-12 -2Q0 1 12 -2Q9 14 0 14Q-9 14 -12 -2Z',
  o: 'M-5.5 5a5.5 6.5 0 1 0 11 0a5.5 6.5 0 1 0 -11 0Z',
  flat: 'M-8 3H8',
  frown: 'M-10 7Q0 -3 10 7',
  wavy: 'M-11 4Q-6 -2 -1 3T11 2',
}
const ARCS: Record<Arc, string> = { happy: 'M-13 5Q0 -14 13 5', closed: 'M-12 -2Q0 9 12 -2' }
const STAR = 'M0-13C2-2 2-2 13 0C2 2 2 2 0 13C-2 2-2 2-13 0C-2-2-2-2 0-13Z'
const STARS = [{ x: -84, y: -52, size: 1, fill: SKY }, { x: 82, y: -62, size: 1.1, fill: PEACH_DEEP }]

export type Attrs = Record<string, string | number>
/** An open eye of this half width and half height, and the glint in it. */
export const pupilAttrs = (w: number, h: number): Attrs => ({ rx: r2(w), ry: r2(h) })
export const glintAttrs = (w: number, h: number): Attrs => ({ cx: r2(w * 0.35), cy: r2(-h * 0.38), r: r2(Math.min(w, h) * 0.36) })
/** Thinking dot `i` at `t` seconds: a pulse runs through the three from left to right. */
export function dotAttrs(t: number, i: number): Attrs {
  const p = (((t - i * 0.25) / 1.2) % 1 + 1) % 1
  const k = p < 0.5 ? 0.5 - 0.5 * Math.cos(p * 2 * TAU) : 0
  return { cy: r2(6 - 12 * k), r: r2(19 + 4 * k), opacity: r2(0.7 + 0.3 * k) }
}
/** Star `i` at `t` seconds, which twinkles. */
export function starAttrs(t: number, i: number): Attrs {
  const k = 0.5 - 0.5 * Math.cos((t / 1.8 - i / 3) * TAU)
  const { x, y, size } = STARS[i]
  return { transform: `translate(${x} ${y}) rotate(${r2(20 * k)}) scale(${r2(size * (1 - 0.3 * k))})` }
}

interface Spot { x: number; y: number }
/** What follows the eyes: the face sits midway between them and tilts with
 *  them, and an arc takes the place of its eye. */
export function faceAttrs(left: Spot, right: Spot): { face: Attrs; arcs: [Attrs, Attrs] } {
  const dx = right.x - left.x
  const dy = right.y - left.y
  const gap = r2(Math.hypot(dx, dy) / 2)
  return {
    face: { transform: `translate(${r2((left.x + right.x) / 2)} ${r2((left.y + right.y) / 2)}) rotate(${r2((Math.atan2(dy, dx) / TAU) * 360)})` },
    arcs: [{ transform: `translate(${-gap} 0)` }, { transform: `translate(${gap} 0)` }],
  }
}

/** One part of a prop or a weather. `at` says where it is: behind the body,
 *  painted on it, on the face, or in front. `move` is its motion. */
interface Part { at: 'behind' | 'on' | 'face' | 'front'; svg: string; move?: (t: number) => Attrs }

/** Swings around a point by so many degrees to each side, over so many seconds. */
const swing = (degrees: number, seconds: number, x: number, y: number, phase = 0) => (t: number): Attrs =>
  ({ transform: `rotate(${r2(degrees * Math.sin((t / seconds) * TAU + phase))} ${x} ${y})` })
/** Rises and falls by so much, over so many seconds. */
const bob = (reach: number, seconds: number) => (t: number): Attrs =>
  ({ transform: `translate(0 ${r2(reach * Math.sin((t / seconds) * TAU))})` })
/** 0 to 1 and back within `length` seconds, once every `every` seconds. */
const pulse = (t: number, every: number, length: number): number => {
  const p = (t % every) / length
  return p < 1 ? Math.sin(p * Math.PI) : 0
}

const DROP = 'M0 -17C8 -5 12 1 12 7a12 12 0 0 1 -24 0C-12 1 -8 -5 0 -17Z'
/** A raindrop falls through its place and fades in and out on the way. */
const drop = (x: number, y: number, phase: number): Part => ({
  at: 'front',
  svg: `<path transform="translate(${x} ${y})" d="${DROP}" fill="#2F8FE8"/>`,
  move: (t) => {
    const k = (t / 1.6 + phase) % 1
    return { transform: `translate(0 ${r2(22 * k - 11)})`, opacity: r2(clamp(k * 6) * clamp((1 - k) * 4)) }
  },
})
const earSvg = (side: -1 | 1) => (line: string, cheek: string) =>
  `<g transform="translate(${side * 56} -34) rotate(${side * 14}) scale(${side} 1)"><path d="M-25 14C-22 -18 -4 -48 4 -53Q9 -56 13 -50C24 -32 30 -8 29 16Z" fill="${WHITE}" stroke="${line}" stroke-width="11" stroke-linejoin="round"/>`
  + `<path d="M-10 6C-8 -12 0 -28 5 -33C13 -20 17 -6 17 8Z" fill="${cheek}"/></g>`

const PROPS: Record<MascotProp, Part[] | ((line: string, cheek: string) => Part[])> = {
  sprout: [{
    at: 'front',
    svg: '<path d="M-3 -70C-3 -82 -2 -90 1 -98" stroke="#3F8F50" stroke-width="8" stroke-linecap="round" fill="none"/>'
      + '<path d="M0 -94C-8 -116 -32 -122 -50 -112C-42 -92 -18 -84 0 -94Z" fill="#6BC47C"/>'
      + '<path d="M1 -94C8 -120 34 -128 54 -118C46 -96 20 -84 1 -94Z" fill="#4FAE64"/>',
    move: swing(6, 3.2, -3, -68),
  }],
  headphones: [
    { at: 'behind', svg: '<path d="M-97 14C-97 -66 -54 -98 0 -98S97 -66 97 14" stroke="#E5564F" stroke-width="15" fill="none" stroke-linecap="round"/>', move: bob(1.6, 1.1) },
    {
      at: 'front',
      svg: '<g fill="#E5564F"><rect x="-119" y="-14" width="34" height="58" rx="16"/><rect x="85" y="-14" width="34" height="58" rx="16"/></g>'
        + '<g fill="#B83B37"><rect x="-95" y="-6" width="10" height="42" rx="5"/><rect x="85" y="-6" width="10" height="42" rx="5"/></g>',
      move: bob(1.6, 1.1),
    },
  ],
  tie: [{
    at: 'front',
    svg: '<path d="M-11 46H11L7 60L17 96L0 112L-17 96L-7 60Z" fill="#12908A" stroke="#0B6B66" stroke-width="4" stroke-linejoin="round"/>'
      + '<path d="M-13 80L4 69M-12 99L15 82" stroke="#7FD6CF" stroke-width="6"/><path d="M-13 44H13L8 61H-8Z" fill="#0B6B66"/>',
    move: swing(5, 2.7, 0, 50),
  }],
  bow: [{
    at: 'front',
    svg: '<g transform="translate(-52 -50) rotate(-24)"><path d="M0 0C-12 -22 -38 -28 -44 -18C-48 -8 -48 8 -44 18C-38 28 -12 22 0 0Z" fill="#F2719F"/>'
      + '<path d="M0 0C12 -22 38 -28 44 -18C48 -8 48 8 44 18C38 28 12 22 0 0Z" fill="#F2719F"/>'
      + '<path d="M-38 0L-16 -2M38 0L16 -2" stroke="#D14C80" stroke-width="5" stroke-linecap="round"/><circle r="11" fill="#D14C80"/></g>',
    move: swing(5, 2.9, -52, -50),
  }],
  beret: [{
    at: 'front',
    svg: '<g transform="translate(4 -66) rotate(7)"><path d="M6 -36L12 -50" stroke="#3E4BA8" stroke-width="8" stroke-linecap="round"/>'
      + '<path d="M-50 2C-66 -24 -24 -42 10 -40C48 -38 70 -18 52 4C28 14 -26 13 -50 2Z" fill="#5C6BD6"/>'
      + '<path d="M-46 1C-24 12 28 13 50 3L48 11C26 21 -24 20 -45 9Z" fill="#3E4BA8"/></g>',
    move: swing(2.5, 4.1, 4, -62),
  }],
  scarf: [
    { at: 'on', svg: '<path d="M-120 34Q0 64 120 34V90H-120Z" fill="#F0A23A"/><path d="M-70 44L-76 80M-34 51L-38 84M34 51L38 84M70 44L76 80" stroke="#D07F1C" stroke-width="9"/>' },
    {
      at: 'front',
      svg: '<path d="M40 52L70 47L80 98L48 103Z" fill="#F0A23A"/><path d="M45 74L75 69M48 90L78 85" stroke="#D07F1C" stroke-width="8"/>',
      move: swing(6, 2.6, 55, 50),
    },
  ],
  ears: (line, cheek) => ([-1, 1] as const).map((side) => ({
    at: 'behind',
    svg: earSvg(side)(line, cheek),
    // Now and then one ear flicks twice, like a cat's that hears something.
    move: (t) => ({ transform: `rotate(${r2(side * 13 * pulse(t + side * 1.7, 6.4, 0.42) * Math.abs(Math.cos((t + side * 1.7) * 15)))} ${side * 56} -34)` }),
  })),
  whiskers: (line) => [{
    at: 'face',
    svg: `<path d="M-64 6L-100 -2M-65 17H-102M-64 28L-99 36M64 6L100 -2M65 17H102M64 28L99 36" stroke="${line}" stroke-width="5" stroke-linecap="round"/>`,
    move: swing(2, 1.9, 0, 17),
  }],
}
const WEATHER: Record<MascotWeather, Part[]> = {
  sun: [{
    at: 'behind',
    svg: '<g transform="translate(-60 -62)"><circle r="31" fill="#FFC22E"/>'
      + '<path d="M0 -42V-54M-30 -30L-38 -38M-42 0H-54M-30 30L-38 38M30 -30L38 -38M42 0H54M30 30L38 38M0 42V54" stroke="#FFA800" stroke-width="10" stroke-linecap="round"/></g>',
    move: (t) => ({ transform: `rotate(${r2((t * 15) % 360)} -60 -62)` }),
  }],
  rain: [drop(-64, 90, 0), drop(0, 98, 0.62), drop(64, 90, 0.31)],
  snow: [{
    at: 'behind',
    svg: '<g transform="translate(-62 -60) rotate(12)" stroke="#4FA9F0" stroke-width="10" stroke-linecap="round" fill="none"><path d="M0 -42V42M-36.4 -21L36.4 21M-36.4 21L36.4 -21"/>'
      + '<path d="M-11 -37L0 -26L11 -37M-37.5 -9L-22.5 -13L-26.5 -28M-37.5 9L-22.5 13L-26.5 28M26.5 -28L22.5 -13L37.5 -9M26.5 28L22.5 13L37.5 9M-11 37L0 26L11 37" stroke-width="7"/></g>',
    move: swing(24, 7.5, -62, -60),
  }],
  lightning: [{
    at: 'front',
    // Left of the middle, where a tie hangs.
    svg: '<path d="M-34 50L-66 92H-45L-56 124L-12 78H-34L-18 50Z" fill="#FFB300" stroke="#E08A00" stroke-width="5" stroke-linejoin="round"/>',
    move: (t) => {
      // Two flashes in a row, each a moment larger around the bolt's middle.
      const grow = 0.18 * Math.max(pulse(t, 3.4, 0.3), pulse(t + 3.04, 3.4, 0.2))
      return { transform: `translate(${r2(39 * grow)} ${r2(-87 * grow)}) scale(${r2(1 + grow)})` }
    },
  }],
  rainbow: [{
    at: 'behind',
    svg: '<g fill="none" stroke-width="15"><path d="M-114 22A114 114 0 0 1 114 22" stroke="#FF6B6B"/><path d="M-99 22A99 99 0 0 1 99 22" stroke="#FFC93C"/><path d="M-84 22A84 84 0 0 1 84 22" stroke="#4DB6F5"/></g>',
    move: (t) => ({ opacity: r2(0.88 + 0.12 * Math.sin((t / 4.6) * TAU)) }),
  }],
  moon: [
    { at: 'behind', svg: '<path transform="translate(-58 -62)" d="M12 -34A35 35 0 1 0 34 14A29 29 0 0 1 12 -34Z" fill="#8E7BEF"/>', move: swing(7, 5.8, -58, -62) },
    { at: 'behind', svg: `<path transform="translate(-14 -104) scale(.8)" d="${STAR}" fill="#8E7BEF"/>`, move: (t) => ({ opacity: r2(0.65 + 0.35 * Math.sin((t / 2.3) * TAU)) }) },
  ],
}

/** What the mascot wears, the weather farthest from the eye. */
function wornParts({ color, props, weather }: Mascot): Part[] {
  const { line, cheek } = paintOf(color)
  return [
    ...((weather && own(WEATHER, weather)) || []),
    // In the order above, so that the order people picked them in makes no difference.
    ...Object.entries(PROPS).flatMap(([id, parts]) => (!props.includes(id) ? [] : typeof parts === 'function' ? parts(line, cheek) : parts)),
  ]
}
/** Where a part can be, in the order the markup draws them. */
const LAYERS = ['behind', 'on', 'face', 'front'] as const
/** The motions of what the mascot wears, in the order of the `data-moves` parts of its markup. */
export const movesOf = (mascot: Mascot): Array<(t: number) => Attrs> =>
  LAYERS.flatMap((at) => wornParts(mascot).flatMap((part) => (part.at === at && part.move ? [part.move] : [])))

const attrs = (of: Attrs) => Object.entries(of).map(([k, v]) => ` ${k}="${v}"`).join('')
/** The three dots of a thinking agent, in the color of the text around them. */
export const DOTS = [0, 1, 2].map((i) => `<circle cx="${(i - 1) * 64}" fill="currentColor"${attrs(dotAttrs(0.45, i))}/>`).join('')

/** The mascot at rest with a face, as the inside of an <svg>. `clip` names its
 *  clip path. The parts the face does not wear are left out, or with `all` they
 *  are there too, for view.ts to switch. */
export function mascotMarkup(mascot: Mascot, faceId: string, clip: string, all = false): string {
  const worn = faceOf(faceId)
  if (worn.extra === 'dots' && !all) return DOTS
  const on = partsOf(worn)
  const { line, cheek } = paintOf(mascot.color)
  const extras = wornParts(mascot)
  const layer = (at: Part['at']) => extras.filter((part) => part.at === at).map(({ svg, move }) => (move ? `<g data-moves="">${svg}</g>` : svg)).join('')
  const part = (name: string, inside: string) => (all || on.has(name) ? `<g data-worn="${name}">${inside}</g>` : '')
  const stroke = (d: string, width: number) => `<path d="${d}" fill="none" stroke="${INK}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`
  const names = <K extends string>(of: Record<K, unknown>) => Object.keys(of) as K[]
  const eyes = placeEyes(worn)
  const at = faceAttrs(...eyes)

  return `<defs><clipPath id="${clip}"><path d="${CLOUD}"/></clipPath></defs>`
    + layer('behind')
    + '<g data-part="rings-back" fill="none" stroke-linecap="round"/>'
    + `<g data-part="feet" fill="${line}"><ellipse cx="-30" cy="70" rx="17" ry="12"/><ellipse cx="30" cy="70" rx="17" ry="12"/></g>`
    + `<path d="${CLOUD}" fill="${WHITE}" stroke="${line}" stroke-width="22" stroke-linejoin="round" paint-order="stroke"/>`
    + `<g clip-path="url(#${clip})"><ellipse cy="100" rx="143" ry="50" fill="${SHADE}"/>${layer('on')}</g>`
    + `<g data-part="face"${attrs(at.face)}>`
    + `<g data-part="cheeks" fill="${cheek}" opacity="0.85"><ellipse cx="-50" cy="19" rx="13" ry="8"/><ellipse cx="50" cy="19" rx="13" ry="8"/></g>`
    + layer('face')
    + [0, 1].flatMap((i) => names(ARCS).map((arc) => part(arc + i, `<g${attrs(at.arcs[i])}>${stroke(ARCS[arc], 7)}</g>`))).join('')
    + names(MOUTHS).map((m) => part(m, `<g transform="translate(0 21)">${m === 'grin' || m === 'o' ? `<path d="${MOUTHS[m]}" fill="${INK}"/>` : stroke(MOUTHS[m], 5.5)}</g>`)).join('')
    + '</g>'
    + eyes.map(({ rx, ry, transform }, i) => part(`open${i}`,
      `<g data-part="eye${i}" transform="${transform}"><ellipse fill="${INK}"${attrs(pupilAttrs(rx, ry))}/><circle fill="${WHITE}"${attrs(glintAttrs(rx, ry))}/></g>`)).join('')
    + layer('front')
    + part('stars', STARS.map(({ fill }, i) => `<path d="${STAR}" fill="${fill}"${attrs(starAttrs(0, i))}/>`).join(''))
    + part('badge', `<circle cx="70" cy="-50" r="21" fill="${BADGE}" stroke="${WHITE}" stroke-width="8"/>`)
    + '<g data-part="rings-front" fill="none" stroke-linecap="round"/>'
}

/** Half the side of the drawing. The body is as wide as the avatar, and the
 *  rings draw past it. */
export const VIEW_HALF = 120
export const VIEW_BOX = `${-VIEW_HALF} ${-VIEW_HALF} ${VIEW_HALF * 2} ${VIEW_HALF * 2}`

/** The mascot at rest as a picture of its own, on `background` if there is one. */
export function mascotSvg(mascot: Mascot, faceId = 'calm', background?: string): string {
  const side = VIEW_HALF * 2
  return `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="${VIEW_BOX}">`
    + `${background ? `<rect x="${-VIEW_HALF}" y="${-VIEW_HALF}" width="${side}" height="${side}" fill="${background}"/>` : ''}${mascotMarkup(mascot, faceId, 'body')}</svg>`
}
