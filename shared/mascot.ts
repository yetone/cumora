/**
 * An agent's avatar: the mascot it wears, or the portrait people chose for it.
 * The client draws the ids below (src/app/avatar/mascot.ts) and people pick
 * from them. An app and its server can come from different releases, so an id
 * that one of them does not know is kept, and not drawn.
 */
export const MASCOT_COLORS = ['ink', 'brown', 'gray', 'amber', 'orange', 'red', 'purple', 'blue', 'green', 'turquoise', 'pink'] as const
export const MASCOT_PROPS = ['sprout', 'headphones', 'tie', 'bow', 'beret', 'scarf', 'ears', 'whiskers'] as const
export const MASCOT_WEATHER = ['sun', 'rain', 'snow', 'lightning', 'rainbow', 'moon'] as const
export type MascotColor = (typeof MASCOT_COLORS)[number]
export type MascotProp = (typeof MASCOT_PROPS)[number]
export type MascotWeather = (typeof MASCOT_WEATHER)[number]

export interface Mascot {
  color: string
  props: string[]
  weather: string | null
}

export type AvatarKind = 'mascot' | 'portrait'
export const isAvatarKind = (value: unknown): value is AvatarKind => value === 'mascot' || value === 'portrait'

const isId = (value: unknown): value is string => typeof value === 'string' && /^[a-z]{1,24}$/.test(value)

/** The mascot a request sent, or null if the value is none. */
export function readMascot(value: unknown): Mascot | null {
  const { color, props, weather = null } = (value ?? {}) as Partial<Record<keyof Mascot, unknown>>
  if (!isId(color) || !Array.isArray(props) || props.length > 16 || !props.every(isId)) return null
  if (weather !== null && !isId(weather)) return null
  return { color, props: [...new Set(props)], weather }
}

export const sameMascot = (a: Mascot, b: Mascot): boolean =>
  a.color === b.color && a.weather === b.weather && a.props.length === b.props.length && a.props.every((id) => b.props.includes(id))

type Extra = Pick<Mascot, 'props' | 'weather'>
/** What a random mascot has beside its color. One thing: two on an avatar of
 *  16px are harder to tell apart than one. */
const EXTRAS: Extra[] = [
  ...MASCOT_PROPS.slice(0, 6).map((id) => ({ props: [id], weather: null })),
  ...MASCOT_WEATHER.map((id) => ({ props: [], weather: id })),
]

/** A random one of the mascots that the fewest of `worn` are like: the same as,
 *  then in the color of, then with the extra of. */
export function randomMascot(worn: readonly Mascot[]): Mascot {
  let left = MASCOT_COLORS.flatMap((color) => EXTRAS.map(({ props, weather }): Mascot => ({ color, props: [...props], weather })))
  const alike: Array<(one: Mascot, other: Mascot) => boolean> = [
    sameMascot,
    (one, other) => one.color === other.color,
    (one, other) => (one.weather ? one.weather === other.weather : other.props.includes(one.props[0])),
  ]
  for (const like of alike) {
    const counts = left.map((one) => worn.filter((other) => like(one, other)).length)
    const fewest = Math.min(...counts)
    left = left.filter((_, i) => counts[i] === fewest)
  }
  return left[Math.floor(Math.random() * left.length)]
}

/** What an agent wears that nobody dressed is read from its id, and every app
 *  and server must read the same. So these stay as they are when the lists
 *  above grow at their ends. */
const UNDRESSED_COLORS = MASCOT_COLORS.slice(0, 11)
const UNDRESSED_EXTRAS = EXTRAS.slice(0, 12)

export function mascotOf(agent: { id: string; mascot?: Mascot | null }): Mascot {
  if (agent.mascot) return agent.mascot
  let hash = 0
  for (let i = 0; i < agent.id.length; i++) hash = (Math.imul(hash, 31) + agent.id.charCodeAt(i)) >>> 0
  const { props, weather } = UNDRESSED_EXTRAS[Math.floor(hash / UNDRESSED_COLORS.length) % UNDRESSED_EXTRAS.length]
  return { color: UNDRESSED_COLORS[hash % UNDRESSED_COLORS.length], props: [...props], weather }
}

/** The picture that a participant shows, or null for an agent that shows its
 *  mascot. An agent has an `avatarKind`. Nobody else has one: a person, an
 *  agent that was deleted, or one on a server from before mascots. */
export const pictureOf = (p: { avatarKind?: AvatarKind | null; avatarUrl?: string | null }): string | null =>
  p.avatarKind === 'mascot' ? null : p.avatarUrl || null

/** A mascot in words, for someone who cannot see it. */
export function describeMascot({ color, props, weather }: Mascot): string {
  const worn = [...props, ...(weather ? [weather] : [])]
  return `a cloud mascot in ${color}${worn.length > 0 ? ` with ${worn.join(', ')}` : ''}`
}
