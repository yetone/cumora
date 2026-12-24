// Deterministic people, rooms and messages for the transcript scroll tests.
// Nothing here comes from a real workspace.

export const ME = 'p-me'
export const COMPANY = 'co-test'

export interface FakeMessage {
  id: string
  conversationId: string
  authorId: string
  kind: string
  body: string
  at: string
  createdAt: string
  sequence: number
  reactions: { emoji: string; count: number; users: string[] }[]
  replyCount: number
  quotedMessageId?: string
  quoted?: { id: string; authorId: string; kind: string; body: string; sequence: number }
  [extra: string]: unknown
}

export interface FakeRoom {
  id: string
  title: string
  members: string[]
  messages: FakeMessage[]
}

const grad = (a: string, b: string) => `linear-gradient(135deg, ${a}, ${b})`

const PEOPLE = [
  { id: ME, kind: 'human', name: 'Avery', role: null, initial: 'A', avatarBg: grad('#a7f3d0', '#3b82f6') },
  { id: 'p-jordan', kind: 'human', name: 'Jordan', role: null, initial: 'J', avatarBg: grad('#fde68a', '#f97316') },
  { id: 'a-atlas', kind: 'agent', name: 'Atlas', role: 'engineer', initial: 'A', avatarBg: grad('#c4b5fd', '#6366f1') },
  { id: 'a-nova', kind: 'agent', name: 'Nova', role: 'designer', initial: 'N', avatarBg: grad('#fbcfe8', '#ec4899') },
  { id: 'a-sage', kind: 'agent', name: 'Sage', role: 'researcher', initial: 'S', avatarBg: grad('#bbf7d0', '#16a34a') },
  { id: 'a-orion', kind: 'agent', name: 'Orion', role: 'pm', initial: 'O', avatarBg: grad('#bae6fd', '#0ea5e9') },
]
export const EVERYONE = PEOPLE.map((p) => p.id)
export const AGENTS = PEOPLE.filter((p) => p.kind === 'agent').map((p) => p.id)
const HUMANS = PEOPLE.filter((p) => p.kind === 'human').map((p) => p.id)

export function apiParticipants() {
  const now = new Date().toISOString()
  return PEOPLE.map((p) => ({
    ...p,
    avatarUrl: null,
    status: 'avail',
    statusUpdatedAt: now,
    bio: null,
    tools: null,
    email: null,
    departedAt: null,
    computerId: null,
    engine: p.kind === 'agent' ? 'managed' : null,
    engineInherit: p.kind === 'agent' ? true : null,
  }))
}

function mulberry32(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
type Rand = ReturnType<typeof mulberry32>

const WORDS = (
  'the plan build test review ship design draft data report chart table release fix bug page room ' +
  'agent model prompt token stream cache index query schema field value queue worker job deploy ' +
  'metric budget label color layout spacing motion frame scroll anchor list row card thread reply ' +
  'quote reaction poll question answer file image upload export import config option default ' +
  'today tomorrow morning later soon after before update change check confirm measure compare'
).split(' ')

const pick = <T>(rand: Rand, list: T[]) => list[Math.floor(rand() * list.length)]

function words(rand: Rand, n: number) {
  return Array.from({ length: n }, () => pick(rand, WORDS))
}

function sentence(rand: Rand, min = 5, max = 16) {
  const w = words(rand, min + Math.floor(rand() * (max - min)))
  w[0] = w[0][0].toUpperCase() + w[0].slice(1)
  return `${w.join(' ')}.`
}

function paragraph(rand: Rand, n: number) {
  return Array.from({ length: n }, () => sentence(rand)).join(' ')
}

function bulletList(rand: Rand) {
  return Array.from({ length: 3 + Math.floor(rand() * 4) }, () => `- ${sentence(rand, 3, 9)}`).join('\n')
}

function codeBlock(rand: Rand) {
  const lines = Array.from({ length: 4 + Math.floor(rand() * 8) }, (_, i) => `  const ${pick(rand, WORDS)}${i} = ${Math.floor(rand() * 1000)} // ${words(rand, 3).join(' ')}`)
  return ['```ts', 'export function sample() {', ...lines, '}', '```'].join('\n')
}

export const MERMAID = ['```mermaid', 'graph TD', '  A[Draft] --> B{Review}', '  B -->|ok| C[Ship]', '  B -->|changes| A', '  C --> D[Measure]', '```'].join('\n')

/** A long agent reply in Markdown, for streaming. */
export function longReply(seed: number) {
  const rand = mulberry32(seed)
  return [
    paragraph(rand, 3), '',
    bulletList(rand), '',
    paragraph(rand, 2), '',
    codeBlock(rand), '',
    `1. ${sentence(rand, 4, 10)}`,
    `2. ${sentence(rand, 4, 10)}`,
    `3. ${sentence(rand, 4, 10)}`, '',
    paragraph(rand, 4),
  ].join('\n')
}

/** Splits text into stream deltas of one to four words, keeping whitespace. */
export function chunks(text: string, seed: number) {
  const rand = mulberry32(seed)
  const parts = text.match(/\S+\s*/g) ?? [text]
  const out: string[] = []
  for (let i = 0; i < parts.length;) {
    const n = 1 + Math.floor(rand() * 4)
    out.push(parts.slice(i, i + n).join(''))
    i += n
  }
  return out
}

let idCounter = 0
/** A new id, never one of a history id `${prefix}-${sequence}`. */
export function nextId(prefix: string) {
  idCounter += 1
  return `${prefix}-new${idCounter}`
}

/** The body of an agent's engine failure, a `system` message. */
export function engineFailure(reason: string) {
  return JSON.stringify({ kind: 'notice', noticeKind: 'byoa_engine_failed', text: `Atlas could not run on local box: failed (exit 1): ${reason}` })
}

export function quoteOf(m: FakeMessage) {
  return { quotedMessageId: m.id, quoted: { id: m.id, authorId: m.authorId, kind: m.kind, body: m.body.slice(0, 240), sequence: m.sequence } }
}

/**
 * A room's history: `count` messages ending a minute ago, oldest first, with
 * every row kind the transcript draws. Gaps vary so day chips and pause lines
 * show.
 */
export function makeHistory(roomId: string, count: number, seed: number, members: string[]) {
  const rand = mulberry32(seed)
  const gaps = Array.from({ length: count }, () => {
    const r = rand()
    return r < 0.02 ? 20 * 3600_000 : r < 0.06 ? 25 * 60_000 : 10_000 + Math.floor(rand() * 170_000)
  })
  let t = Date.now() - 60_000 - gaps.reduce((a, b) => a + b, 0)
  const msgs: FakeMessage[] = []
  const agents = members.filter((id) => AGENTS.includes(id))
  const humans = members.filter((id) => HUMANS.includes(id))
  for (let i = 0; i < count; i++) {
    t += gaps[i]
    const seq = i + 1
    const author = rand() < 0.55 ? pick(rand, agents) : pick(rand, humans)
    const at = new Date(t).toISOString()
    const m: FakeMessage = { id: `m-${roomId}-${seq}`, conversationId: roomId, authorId: author, kind: 'text', body: '', at, createdAt: at, sequence: seq, reactions: [], replyCount: 0 }
    const k = rand()
    if (k < 0.45) m.body = sentence(rand, 3, 12)
    else if (k < 0.65) m.body = paragraph(rand, 2 + Math.floor(rand() * 3))
    else if (k < 0.73) m.body = `${paragraph(rand, 2)}\n\n${bulletList(rand)}\n\n${paragraph(rand, 1)}`
    else if (k < 0.78) m.body = `${sentence(rand)}\n\n${codeBlock(rand)}`
    else if (k < 0.86 && agents.includes(author)) {
      if (rand() < 0.7) {
        m.kind = 'tool'
        m.tool = { name: pick(rand, ['read_file', 'search', 'run_tests', 'edit_file']), arg: `src/${pick(rand, WORDS)}.ts`, status: 'done', detail: sentence(rand, 3, 8) }
      } else {
        m.kind = 'thought'
        m.body = sentence(rand, 6, 14)
      }
    } else if (k < 0.9) {
      m.kind = 'attachment'
      m.body = rand() < 0.5 ? sentence(rand, 3, 8) : ''
      const n = rand() < 0.7 ? 1 : 2 + Math.floor(rand() * 3)
      m.attachments = Array.from({ length: n }, (_, j) => ({ name: `shot-${seq}-${j}.svg`, kind: 'img', url: `/uploads/img-${(seq + j) % 6}.svg`, mime: 'image/svg+xml', size: 2048 }))
      m.attachment = (m.attachments as unknown[])[0]
    } else if (k < 0.94 && msgs.length > 10) {
      const target = msgs[msgs.length - 1 - Math.floor(rand() * 8)]
      m.body = sentence(rand, 3, 10)
      Object.assign(m, quoteOf(target))
      target.replyCount += 1
    } else {
      m.body = sentence(rand, 4, 12)
    }
    if (rand() < 0.08) m.reactions = [{ emoji: pick(rand, ['👍', '🎉', '👀', '❤️']), count: 1 + Math.floor(rand() * 3), users: [humans[0]] }]
    msgs.push(m)
  }
  return msgs
}

export function apiConversation(room: FakeRoom) {
  const last = room.messages.at(-1)
  const now = new Date().toISOString()
  return {
    id: room.id,
    kind: 'group',
    title: room.title,
    subtitle: null,
    topic: null,
    members: room.members,
    pinned: false,
    muted: false,
    mutedUntil: null,
    tag: null,
    pulledBy: null,
    projectId: null,
    projectName: null,
    projectColor: null,
    createdAt: room.messages[0]?.createdAt ?? now,
    updatedAt: last?.createdAt ?? now,
    unreadCount: 0,
    unreadMentions: 0,
    openAsks: 0,
    firstOpenAsk: null,
    lastMessage: last ? { id: last.id, authorId: last.authorId, kind: last.kind, body: last.body, createdAt: last.createdAt } : null,
    lastEmail: null,
  }
}

const IMG_COLORS = ['#fca5a5', '#fdba74', '#fde68a', '#86efac', '#93c5fd', '#c4b5fd']
export function svgImage(i: number) {
  const c = IMG_COLORS[i % IMG_COLORS.length]
  return `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480" viewBox="0 0 640 480"><rect width="640" height="480" fill="${c}"/><circle cx="320" cy="240" r="120" fill="#ffffff88"/><text x="320" y="252" font-size="40" text-anchor="middle" font-family="sans-serif">image ${i}</text></svg>`
}
