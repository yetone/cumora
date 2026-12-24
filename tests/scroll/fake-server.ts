// A fake Cumora API and WebSocket server for the transcript scroll tests. It
// serves the built app, answers the requests the chat screen makes, and lets
// a test push live events: new messages, streamed replies, reactions.
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { WebSocketServer, type WebSocket } from 'ws'
import { COMPANY, EVERYONE, ME, apiConversation, apiParticipants, chunks, makeHistory, nextId, quoteOf, svgImage, type FakeMessage, type FakeRoom } from './fake-data'

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.webp': 'image/webp', '.ico': 'image/x-icon', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.mp3': 'audio/mpeg',
}

/** Requests the chat screen makes that have a fixed empty answer here. */
const EMPTY: Record<string, unknown> = {
  '/api/computers': [],
  '/api/projects': [],
  '/api/me/preferences': {},
  '/api/peek/agent-chats': [],
  '/api/documents': { documents: [] },
  '/api/boards': [],
  '/api/calendar/events': { events: [] },
  '/api/me/quota': { configured: false, snapshot: null },
  '/api/whispers': [],
  '/api/companies': [{ id: COMPANY, name: 'Test Team', slug: 'test', createdAt: '2026-01-01T00:00:00.000Z', role: 'member' }],
}

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Requests that wait while a test holds them, and how many waited. */
function gate() {
  let open: Promise<void> | null = null
  let release = () => {}
  let held = 0
  return {
    hold() { open = new Promise<void>((r) => { release = r }) },
    release() {
      release()
      open = null
    },
    /** Waits while held; false when it was not. */
    async pass() {
      if (!open) return false
      held += 1
      await open
      return true
    },
    held: () => held,
  }
}

export type FakeServer = Awaited<ReturnType<typeof startFakeServer>>

export async function startFakeServer(distDir: string) {
  const rooms = new Map<string, FakeRoom>()
  const clients = new Set<WebSocket>()
  /** Requests this server does not know, by method and path. */
  const unknown = new Map<string, number>()
  const olderPages = gate()
  const sends = gate()
  let failNextOlder = false
  let failNextSend = false
  /** The last sequence each room handed out, held ones included. */
  const handedOut = new Map<string, number>()

  function setRoom(id: string, title: string, count: number, seed: number) {
    rooms.set(id, { id, title, members: EVERYONE, messages: makeHistory(id, count, seed, EVERYONE) })
  }

  function room(id: string) {
    const r = rooms.get(id)
    if (!r) throw new Error(`no fake room ${id}`)
    return r
  }

  function emit(event: object) {
    const data = JSON.stringify(event)
    for (const c of clients) if (c.readyState === c.OPEN) c.send(data)
  }

  function makeMessage(roomId: string, authorId: string, body: string, extra: Partial<FakeMessage> = {}): FakeMessage {
    const now = new Date().toISOString()
    const sequence = (handedOut.get(roomId) ?? room(roomId).messages.at(-1)?.sequence ?? 0) + 1
    handedOut.set(roomId, sequence)
    return { id: nextId(`m-${roomId}`), conversationId: roomId, authorId, kind: 'text', body, at: now, createdAt: now, sequence, reactions: [], replyCount: 0, ...extra }
  }

  /** Stores a message and broadcasts `message.new`. */
  function addMessage(roomId: string, authorId: string, body: string, extra: Partial<FakeMessage> = {}) {
    const m = makeMessage(roomId, authorId, body, extra)
    room(roomId).messages.push(m)
    emit({ type: 'message.new', conversationId: roomId, message: m })
    return m
  }

  /**
   * Streams an agent reply the way the server does: `typing`, then
   * `message.delta` frames, then a done `message.delta` and `message.new`
   * with the same id. Resolves with the final message. Its sequence is the one
   * it took at the start (server/src/redis.ts), so a message sent meanwhile
   * comes after it. With all its text out, the stream ends once `endAfter`
   * settles, so a test can read the reply while it is still streaming.
   */
  async function stream(roomId: string, authorId: string, text: string, { intervalMs = 40, seed = 1, endAfter = Promise.resolve() as Promise<unknown> } = {}) {
    const m = makeMessage(roomId, authorId, text)
    emit({ type: 'typing', conversationId: roomId, agentId: authorId, done: false })
    await sleep(300)
    for (const delta of chunks(text, seed)) {
      emit({ type: 'message.delta', conversationId: roomId, messageId: m.id, authorId, delta, sequence: m.sequence, done: false })
      await sleep(intervalMs)
    }
    await endAfter
    const msgs = room(roomId).messages
    let at = msgs.length
    while (at > 0 && msgs[at - 1].sequence > m.sequence) at--
    msgs.splice(at, 0, m)
    emit({ type: 'message.delta', conversationId: roomId, messageId: m.id, authorId, delta: '', sequence: m.sequence, done: true })
    emit({ type: 'message.new', conversationId: roomId, message: m })
    return m
  }

  function react(roomId: string, messageId: string, reactions: FakeMessage['reactions']) {
    const m = room(roomId).messages.find((x) => x.id === messageId)
    if (m) m.reactions = reactions
    emit({ type: 'message.reactions', conversationId: roomId, messageId, reactions })
  }

  function json(res: http.ServerResponse, status: number, body: unknown) {
    res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
    res.end(JSON.stringify(body))
  }

  async function readBody(req: http.IncomingMessage) {
    const parts: Buffer[] = []
    for await (const p of req) parts.push(p as Buffer)
    const text = Buffer.concat(parts).toString('utf8')
    try { return text ? JSON.parse(text) : {} } catch { return {} }
  }

  async function api(req: http.IncomingMessage, res: http.ServerResponse, url: URL) {
    const p = url.pathname
    const method = req.method ?? 'GET'
    if (p === '/api/auth/me') {
      return json(res, 200, {
        user: { id: ME, email: 'avery@example.test', name: 'Avery', emailVerified: true, providers: ['google'] },
        companies: [{ id: COMPANY, name: 'Test Team', slug: 'test', role: 'member', tier: 'team' }],
        activeCompanyId: COMPANY,
        serverCapabilities: { invitationEmail: false },
      })
    }
    if (p === '/api/auth/ws-ticket') return json(res, 200, { ticket: 'fake-ticket' })
    if (p === '/api/participants') return json(res, 200, apiParticipants())
    if (p === '/api/conversations' && method === 'GET') return json(res, 200, [...rooms.values()].map(apiConversation))
    let m = p.match(/^\/api\/conversations\/([^/]+)\/messages$/)
    if (m) {
      const r = rooms.get(decodeURIComponent(m[1]))
      if (!r) return json(res, 404, { error: 'not found' })
      if (method === 'POST') {
        const body = await readBody(req)
        await sends.pass()
        if (failNextSend) {
          failNextSend = false
          return json(res, 400, { error: 'refused' })
        }
        const msg = makeMessage(r.id, ME, String(body.body ?? ''), body.clientId ? { clientId: body.clientId } : {})
        const quoted = r.messages.find((x) => x.id === body.quotedMessageId)
        if (quoted) Object.assign(msg, quoteOf(quoted))
        r.messages.push(msg)
        setTimeout(() => emit({ type: 'message.new', conversationId: r.id, message: msg }), 30)
        return json(res, 200, { id: msg.id, sequence: msg.sequence })
      }
      const limit = Number(url.searchParams.get('limit') ?? 80)
      const before = url.searchParams.get('before')
      const older = before == null ? r.messages : r.messages.filter((x) => x.sequence < Number(before))
      if (before != null && failNextOlder) {
        failNextOlder = false
        return json(res, 500, { error: 'the older page failed' })
      }
      if (before != null && !(await olderPages.pass())) await sleep(250)
      return json(res, 200, older.slice(Math.max(0, older.length - limit)))
    }
    m = p.match(/^\/api\/conversations\/([^/]+)\/messages\/([^/]+)\/replies$/)
    if (m) {
      const rootId = decodeURIComponent(m[2])
      return json(res, 200, rooms.get(decodeURIComponent(m[1]))?.messages.filter((x) => x.quotedMessageId === rootId) ?? [])
    }
    if (/^\/api\/conversations\/[^/]+\/(read|typing)$/.test(p)) return json(res, 200, { ok: true })
    if (method === 'GET' && Object.hasOwn(EMPTY, p)) return json(res, 200, EMPTY[p])
    unknown.set(`${method} ${p}`, (unknown.get(`${method} ${p}`) ?? 0) + 1)
    return method === 'GET' ? json(res, 404, { error: 'not found' }) : json(res, 200, { ok: true })
  }

  function serveStatic(res: http.ServerResponse, url: URL) {
    const img = url.pathname.match(/^\/uploads\/img-(\d+)/)
    if (img) {
      res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' })
      return res.end(svgImage(Number(img[1])))
    }
    let file = path.join(distDir, decodeURIComponent(url.pathname))
    if (!file.startsWith(distDir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(distDir, 'index.html')
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-store' })
    fs.createReadStream(file).pipe(res)
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    if (url.pathname.startsWith('/api/')) api(req, res, url).catch((err) => json(res, 500, { error: String(err) }))
    else serveStatic(res, url)
  })
  const wss = new WebSocketServer({ noServer: true })
  server.on('upgrade', (req, socket, head) => {
    if (!req.url?.startsWith('/ws')) return socket.destroy()
    wss.handleUpgrade(req, socket, head, (ws) => {
      clients.add(ws)
      ws.on('close', () => clients.delete(ws))
      ws.send(JSON.stringify({ type: 'hello', instanceId: 'fake-1', ts: Date.now() }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as { port: number }

  return {
    origin: `http://localhost:${port}`,
    unknown,
    setRoom,
    room,
    addMessage,
    stream,
    react,
    /** The next older page answers 500. */
    failNextOlder() { failNextOlder = true },
    /** The next sent message is refused. */
    failNextSend() { failNextSend = true },
    /** Older pages wait until releaseOlder. */
    holdOlder: olderPages.hold,
    releaseOlder: olderPages.release,
    heldOlder: olderPages.held,
    /** Sent messages wait for their answer until releaseSends. */
    holdSends: sends.hold,
    releaseSends: sends.release,
    heldSends: sends.held,
    /** Moves the message before `id` to half a minute before it: on its day, with no pause line between them. */
    sameDayBefore(roomId: string, id: string) {
      const msgs = room(roomId).messages
      const i = msgs.findIndex((x) => x.id === id)
      if (i < 1) throw new Error(`no message before ${id}`)
      const at = new Date(Date.parse(msgs[i].at) - 30_000).toISOString()
      if (msgs[i - 1].at < at) Object.assign(msgs[i - 1], { at, createdAt: at })
    },
    /** Makes messages `from` to `to` (exclusive) one agent's steps, a second apart, with a person's
     *  message on each side: a run the transcript draws as one short row. */
    workRun(roomId: string, from: number, to: number) {
      const msgs = room(roomId).messages
      const start = Date.parse(msgs[from].at)
      const base = (m: FakeMessage, authorId: string, kind: string, at: string): FakeMessage =>
        ({ id: m.id, conversationId: roomId, authorId, kind, body: '', at, createdAt: at, sequence: m.sequence, reactions: [], replyCount: 0 })
      for (let i = from; i < to; i++) {
        const at = new Date(start + (i - from) * 1000).toISOString()
        msgs[i] = { ...base(msgs[i], 'a-orion', 'tool', at), tool: { name: 'read_file', arg: `src/step${i}.ts`, status: 'done', detail: 'Read 120 lines.' } }
      }
      for (const i of [from - 1, to]) msgs[i] = { ...base(msgs[i], 'p-jordan', 'text', msgs[i].at), body: 'A message beside the steps.' }
    },
    close: () => new Promise<void>((resolve) => {
      olderPages.release()
      sends.release()
      for (const c of clients) c.terminate()
      wss.close()
      server.close(() => resolve())
      server.closeAllConnections()
    }),
  }
}
