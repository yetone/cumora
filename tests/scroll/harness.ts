import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test as base, expect, type Page } from '@playwright/test'
import { sleep, startFakeServer, type FakeServer } from './fake-server'

export { expect }

const DIST = fileURLToPath(new URL('./.out/dist', import.meta.url))
const RECORDER = fs.readFileSync(new URL('./recorder.js', import.meta.url), 'utf8')

export const ROOM = 'room-long'
export const SHORT = 'room-short'

export interface Surface { scroller: string; composer: string; headerPx: number }
export const CHAT: Surface = { scroller: '.nx-transcript__scroller', composer: '.nx-chat__composer', headerPx: 56 }
export const THREAD: Surface = { scroller: '.nx-thread__list', composer: '.nx-thread__composer', headerPx: 0 }

interface Sample {
  t: number; st?: number; sh: number; ch: number; bot: number
  comp?: number; line?: number; nb?: number; nid?: string; rows: number; ids?: Record<string, number>; a: number | null; s: number | null; tl: boolean | null
}
interface Recording { samples: Sample[]; marks: { t: number; label: string }[]; longTasks: { t: number; d: number }[] }

/** Errors a page logs only because the test blocks every host but its own and
 *  answers a route the fake server does not know with 404. */
const NOISE = ['Failed to load resource', 'Load failed', '"interactive-widget" not recognized']

/** How far a finger moves in Chromium before a touch scroll starts, in CSS pixels. */
const TOUCH_SLOP = 15

export const test = base.extend<{ recordOpen: boolean; server: FakeServer; room: Room }>({
  recordOpen: [false, { option: true }],
  // biome-ignore lint/correctness/noEmptyPattern: Playwright reads a fixture's dependencies from this pattern.
  server: async ({}, use) => {
    if (!fs.existsSync(`${DIST}/index.html`)) throw new Error('No app build in tests/scroll/.out/dist: run `npm run test:scroll`.')
    const server = await startFakeServer(DIST)
    server.setRoom(ROOM, 'Launch planning', 1200, 7)
    server.setRoom(SHORT, 'Quick sync', 4, 9)
    await use(server)
    await server.close()
  },
  page: async ({ page, server, recordOpen }, use) => {
    const errors: string[] = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()) })
    await page.context().route('**/*', (route) => {
      const u = new URL(route.request().url())
      return u.origin === server.origin || u.protocol === 'data:' || u.protocol === 'blob:' ? route.continue() : route.abort()
    })
    await page.addInitScript([
      `try { localStorage.setItem('cumora.auth.token', 'fake-token'); localStorage.setItem('cumora.auth.company', 'co-test') } catch {}`,
      recordOpen ? `window.__scrollOnLoad = ${JSON.stringify(CHAT)};` : '',
      RECORDER,
    ].join('\n'))
    await use(page)
    if (server.unknown.size) test.info().annotations.push({ type: 'unknown requests', description: [...server.unknown.keys()].join(', ') })
    expect(errors.filter((e) => !NOISE.some((n) => e.includes(n))), 'errors the app logged').toEqual([])
  },
  room: async ({ page, server, browserName, isMobile }, use) => {
    await use(new Room(page, server, browserName === 'chromium', isMobile))
  },
})

/** Drives the chat screen and records how its rows move. */
export class Room {
  constructor(readonly page: Page, readonly server: FakeServer, private chromium: boolean, private touch: boolean) {}

  async open(room: string, { query = '', surface = CHAT } = {}) {
    await this.page.goto(`${this.server.origin}/c/${room}${query}`)
    await this.page.waitForSelector(`${surface.scroller} .nx-msg`, { timeout: 20_000 })
    await this.settle(surface)
  }

  /** Waits until the scroller and its rows stop changing. */
  async settle(surface = CHAT, quietMs = 500) {
    await this.page.evaluate(async ({ surface, quietMs }) => {
      const t0 = performance.now()
      let last = ''
      let since = t0
      while (performance.now() - t0 < 10_000) {
        await new Promise((r) => requestAnimationFrame(r))
        const el = document.querySelector(surface.scroller)
        const v = el ? `${Math.round(el.scrollTop)}|${el.scrollHeight}|${el.clientHeight}|${el.querySelectorAll('.nx-msg').length}` : ''
        if (v !== last) { last = v; since = performance.now() } else if (el && performance.now() - since > quietMs) return
      }
    }, { surface, quietMs })
  }

  /** `n` screens up, in pixels. */
  screens(n: number) {
    return -Math.round((this.page.viewportSize()?.height ?? 800) * n)
  }

  /**
   * Scrolls the way a person would: the wheel on a desktop, a touch drag on a
   * touch screen. Playwright has no touch drag in WebKit, so there the finger
   * is played back as touch events around stepped scroll changes.
   */
  async userScroll(dy: number, surface = CHAT) {
    const box = await this.page.locator(surface.scroller).boundingBox()
    if (!box) throw new Error(`no ${surface.scroller}`)
    const x = box.x + box.width / 2
    const y = box.y + box.height / 2
    if (this.touch && this.chromium) {
      // CDP's synthesized scroll gesture does not scroll in Chromium on Linux,
      // so the finger goes through CDP as touch events, in strokes that stay
      // between the header and the composer. Chromium starts a touch scroll
      // only past TOUCH_SLOP, and the finger rests before it lifts, so no
      // fling carries the list past `dy`.
      const cdp = await this.page.context().newCDPSession(this.page)
      const fingerDown = dy < 0
      const from = box.y + box.height * (fingerDown ? 0.25 : 0.7)
      const reach = box.height * 0.45
      for (let left = Math.abs(dy); left > 0;) {
        const travel = Math.min(left, reach - TOUCH_SLOP) + TOUCH_SLOP
        const steps = Math.ceil(travel / 20)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y: from }] })
        for (let i = 1; i <= steps; i++) {
          await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y: from + (fingerDown ? 1 : -1) * (travel * i) / steps }] })
          await sleep(16)
        }
        await sleep(200)
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        left -= travel - TOUCH_SLOP
      }
      await cdp.detach()
    } else if (this.touch) {
      await this.page.evaluate(async ({ selector, dy }) => {
        const el = document.querySelector(selector) as HTMLElement
        const r = el.getBoundingClientRect()
        const x = r.left + r.width / 2
        const y0 = r.top + r.height / 2
        // WebKit has no Touch constructor; the app reads only these fields.
        const fire = (type: string, y: number) => {
          const t = { identifier: 1, target: el, clientX: x, clientY: y, pageX: x, pageY: y, screenX: x, screenY: y }
          const ev = new Event(type, { bubbles: true, cancelable: true })
          const down = type === 'touchend' ? [] : [t]
          Object.defineProperties(ev, { touches: { value: down }, targetTouches: { value: down }, changedTouches: { value: [t] } })
          el.dispatchEvent(ev)
        }
        const steps = Math.max(1, Math.ceil(Math.abs(dy) / 60))
        fire('touchstart', y0)
        for (let i = 1; i <= steps; i++) {
          el.scrollTop += dy / steps
          fire('touchmove', y0 - (dy / steps) * i)
          await new Promise((res) => requestAnimationFrame(res))
        }
        fire('touchend', y0 - dy)
      }, { selector: surface.scroller, dy })
    } else {
      await this.page.mouse.move(x, y)
      for (let left = dy; Math.abs(left) > 0.5;) {
        const d = Math.abs(left) < 100 ? left : Math.sign(left) * 100
        await this.page.mouse.wheel(0, d)
        left -= d
        await sleep(16)
      }
    }
    await this.settle(surface)
  }

  async record(surface: Surface, track: { anchor?: string | null; newest?: boolean }, act: () => Promise<unknown>, afterMs = 1200) {
    await this.page.evaluate((cfg) => window.__scroll.start(cfg), { ...surface, ...track })
    await sleep(150)
    await this.page.evaluate(() => window.__scroll.mark('start'))
    await act()
    await sleep(afterMs)
    await this.page.evaluate(() => window.__scroll.mark('end'))
    return this.page.evaluate(() => window.__scroll.stop()) as Promise<Recording>
  }

  /** Runs `act` at the newest message and measures how far the view moved by itself. */
  async pinned(act: () => Promise<unknown>, surface = CHAT) {
    return pinnedMetrics(await this.record(surface, { newest: true }, act))
  }

  /** Runs `act` while the person reads, after scrolling by `scrollBy`, and measures how far the row they read
   *  moved: `anchor` (a row's id), or the first row wholly in view. */
  async reading(act: () => Promise<unknown>, { scrollBy = 0, surface = CHAT, anchor }: { scrollBy?: number; surface?: Surface; anchor?: string } = {}) {
    if (scrollBy) await this.userScroll(scrollBy, surface)
    const read = anchor ?? await this.page.evaluate((s) => window.__scroll.pickAnchor(s), surface)
    expect(read, 'a row in view to read').not.toBeNull()
    return readingMetrics(await this.record(surface, { anchor: read }, act))
  }

  /** Measures a jump the person started. */
  async jump(act: () => Promise<unknown>, afterMs = 1500) {
    return jumpMetrics(await this.record(CHAT, {}, act, afterMs))
  }

  /** The recording started before the page loaded. */
  async opened() {
    return openMetrics(await this.page.evaluate(() => window.__scroll.stop()) as Recording)
  }
}

declare global {
  interface Window {
    __scroll: {
      start(cfg: Surface & { anchor?: string | null; newest?: boolean }): void
      mark(label: string): void
      stop(): Recording
      pickAnchor(cfg: Surface): string | null
    }
  }
}

/* ── Metrics ─────────────────────────────────────────────────────────── */

/** The frames from the last one before the act to the end mark. */
function inWindow(rec: Recording) {
  const t0 = rec.marks.find((m) => m.label === 'start')?.t ?? -Infinity
  const t1 = rec.marks.find((m) => m.label === 'end')?.t ?? Infinity
  const from = rec.samples.findIndex((s) => s.t >= t0)
  return rec.samples.slice(Math.max(0, from - 1)).filter((s) => s.t <= t1 && s.st !== undefined)
}

const bottomOf = (s: Sample) => s.comp ?? s.bot
/** Pixels to a tenth: the tests hold the view to 1px, so a whole-pixel rounding would pass 1.4. */
const tenth = (px: number) => Math.round(px * 10) / 10

/**
 * How the room's first frames placed the newest row against where it ended
 * up, and where it ended up: `endGap` is the space between it and the
 * composer, which a list drawn from the top leaves wide in a short room.
 */
function openMetrics(rec: Recording) {
  const w = rec.samples.filter((s) => s.st !== undefined && s.rows > 0 && s.nb !== undefined)
  const last = w.at(-1)
  if (!last) return { frames: 0, framesOff: 0, maxOff: 0, endDist: null, endGap: null }
  const off = w.map((s) => (bottomOf(s) - (s.nb ?? 0)) - (bottomOf(last) - (last.nb ?? 0)))
  return {
    frames: w.length,
    framesOff: off.filter((d) => Math.abs(d) > 1).length,
    maxOff: tenth(Math.max(0, ...off.map(Math.abs))),
    endDist: tenth(last.sh - (last.st ?? 0) - last.ch),
    endGap: tenth(bottomOf(last) - (last.nb ?? 0)),
  }
}

/** A frame drawn this long after the one before is a stall. */
const STALL_MS = 100

/**
 * How far the newest row moved against the composer's top from frame `p` to
 * frame `s`. Where the list draws the line it ends its rows at, the inset
 * above its bottom, as the larger of two links: the composer's top to that
 * line, which the inset follows rounded up to a whole pixel, and the line to
 * the newest row, which the list places by heights measured in whole pixels.
 * Each link rounds by under a pixel, and both change in a frame where the
 * composer and the newest row change height together.
 */
function placeMoved(s: Sample & { nb: number }, p: Sample & { nb: number }) {
  if (s.line === undefined || p.line === undefined) return Math.abs((bottomOf(s) - s.nb) - (bottomOf(p) - p.nb))
  return Math.max(Math.abs((bottomOf(s) - s.line) - (bottomOf(p) - p.line)), Math.abs((s.line - s.nb) - (p.line - p.nb)))
}

/**
 * At the newest message, three things count as the view moving by itself:
 * content hidden below the end (the scroll lags the growth), the newest row
 * shifting against the composer's top (placeMoved), and a row that was
 * already there moving down against that top (something above it shrank).
 * Rows that move with the composer, as the keyboard or a taller window moves
 * it, stay put. After a stall the list may show the stalled frame's growth
 * one frame late: a frame that comes after a stall and holds everything the
 * frame before held is not held to the first two, and the newest row's place
 * is compared with the last frame that was. The last frame always is.
 */
function pinnedMetrics(rec: Recording) {
  const w = inWindow(rec)
  let lag = 0
  let shift = 0
  let down = 0
  let framesOff = 0
  let stalled = 0
  let held: Sample | undefined
  for (let i = 0; i < w.length; i++) {
    const s = w[i]
    const p = w[i - 1]
    const stall = p !== undefined && s.t - p.t > STALL_MS && i < w.length - 1 && (s.st ?? 0) + s.ch >= p.sh - 1
    if (stall) stalled++
    const l = stall ? 0 : Math.max(0, s.sh - (s.st ?? 0) - s.ch)
    const sh = !stall && held && s.nid === held.nid && s.nb != null && held.nb != null ? placeMoved({ ...s, nb: s.nb }, { ...held, nb: held.nb }) : 0
    if (!stall) held = s
    const d = p && s.s != null && p.s != null ? Math.max(0, (s.s - bottomOf(s)) - (p.s - bottomOf(p))) : 0
    lag = Math.max(lag, l)
    shift = Math.max(shift, sh)
    down = Math.max(down, d)
    if (l > 1 || sh > 1 || d > 0.5) framesOff++
  }
  return { frames: w.length, framesOff, maxOff: tenth(Math.max(lag, shift, down)), lag: tenth(lag), shift: tenth(shift), down: tenth(down), stalled, longTasks: rec.longTasks.length }
}

/** How far the row being read moved. */
function readingMetrics(rec: Recording) {
  const w = inWindow(rec)
  const a = w.map((s) => s.a)
  const a0 = a.find((v) => v != null)
  const dev = a.filter((v): v is number => v != null).map((v) => v - (a0 ?? 0))
  return {
    frames: w.length,
    framesOff: dev.filter((d) => Math.abs(d) > 1).length,
    maxOff: tenth(Math.max(0, ...dev.map(Math.abs))),
    lostFrames: a.filter((v) => v == null).length,
    toLatestShown: w.some((s) => s.tl),
    longTasks: rec.longTasks.length,
  }
}

/**
 * How a jump the person asked for moved the view: in how many frames, and
 * whether it bounced. A frame moves the view by how far a row it shares with
 * the frame before moved on screen, or, sharing none (a cut to another part
 * of the room), by how far it scrolled. Rows loading above, which the list
 * offsets by scrolling, leave the rows on screen where they are.
 */
function jumpMetrics(rec: Recording) {
  const w = inWindow(rec)
  const shift = w.map((s, i) => {
    const p = w[i - 1]
    if (!p) return 0
    const same = Object.keys(s.ids ?? {}).find((id) => p.ids?.[id] !== undefined)
    return same ? p.ids![same] - s.ids![same] : (s.st ?? 0) - (p.st ?? 0)
  })
  const moving = shift.flatMap((d, i) => (Math.abs(d) > 0.5 ? [i] : []))
  let reversals = 0
  for (let i = 1; i < moving.length; i++) if (Math.sign(shift[moving[i]]) !== Math.sign(shift[moving[i - 1]])) reversals++
  const end = w.at(-1)
  return {
    frames: w.length,
    framesMoving: moving.length === 0 ? 0 : moving[moving.length - 1] - moving[0] + 1,
    reversals,
    // Temporary: every frame of the jump in which something changed, to read a CI failure.
    moves: w.flatMap((s, i) => {
      const p = w[i - 1]
      const row = { i, t: Math.round(s.t - w[0].t), d: tenth(shift[i]), st: tenth(s.st ?? 0), sh: s.sh, comp: tenth(s.comp ?? 0), line: tenth(s.line ?? 0), rows: s.rows, nb: tenth(s.nb ?? 0), nid: s.nid }
      return !p || Math.abs(shift[i]) > 0.05 || s.sh !== p.sh || s.comp !== p.comp || s.line !== p.line || s.rows !== p.rows || s.nid !== p.nid ? [row] : []
    }),
    endDist: end ? tenth(end.sh - (end.st ?? 0) - end.ch) : null,
    longTasks: rec.longTasks.length,
  }
}

/** Records the numbers on the test, for the report and for a failure's message. */
export function note<T extends object>(m: T): T {
  test.info().annotations.push({ type: 'scroll', description: JSON.stringify(m) })
  return m
}
