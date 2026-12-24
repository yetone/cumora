// Page init script: records, once per painted frame, where the transcript's
// rows are, as the frame paints them: after its animation callbacks and every
// pass of the app's ResizeObserver callbacks.
;(() => {
  const ROWS = '.nx-msg, .nx-line, .nx-run'
  const S = { on: false, cfg: null, samples: [], marks: [], longTasks: [], anchor: null, newest: null }
  // A frame's ResizeObserver passes each deliver only the observations deeper
  // than the shallowest one the pass before delivered. Sentinels nested deeper
  // than any of the page's elements leave that as it is without them, and an
  // observer created after the app's runs after theirs in a pass. A frame
  // samples in its first pass and, while the sample changes, again in the next
  // pass through a deeper sentinel, after whatever the app's observers do there.
  const DEPTH = 64
  const PASSES = 6
  const sentinelRoot = document.createElement('div')
  sentinelRoot.setAttribute('aria-hidden', 'true')
  sentinelRoot.style.cssText = 'position:fixed;left:0;top:0;width:1px;height:1px;visibility:hidden;pointer-events:none;contain:strict'
  const sentinels = []
  for (let el = sentinelRoot, depth = 2; sentinels.length < PASSES; depth++) {
    const child = document.createElement('div')
    child.style.cssText = 'width:1px;height:1px'
    el.appendChild(child)
    el = child
    if (depth >= DEPTH) sentinels.push(child)
  }
  /** How many elements deep the page goes below <html>. */
  const depthOf = (el, d = 0) => Math.max(d, ...[...el.children].map((c) => depthOf(c, d + 1)))

  try {
    new PerformanceObserver((list) => {
      if (S.on) for (const e of list.getEntries()) S.longTasks.push({ t: e.startTime, d: e.duration })
    }).observe({ type: 'longtask', buffered: false })
  } catch {}

  const q = (sel) => (sel ? document.querySelector(sel) : null)
  /** A row by id, or the element itself while it is still on the page: thread rows have no ids. */
  const find = (ref) => (typeof ref === 'string' ? document.getElementById(ref) : ref?.isConnected ? ref : null)
  const rowsOf = (sc) => [...sc.querySelectorAll(ROWS)].filter((el) => !el.parentElement?.closest(ROWS) && el.getBoundingClientRect().height > 0)

  function sample() {
    const cfg = S.cfg
    const sc = q(cfg.scroller)
    const s = { t: performance.now() }
    if (!sc) return s
    const sr = sc.getBoundingClientRect()
    s.st = sc.scrollTop
    s.sh = sc.scrollHeight
    s.ch = sc.clientHeight
    s.bot = sr.bottom
    const comp = q(cfg.composer)
    if (comp) s.comp = comp.getBoundingClientRect().top
    // Where the list ends its rows, the inset above its bottom (ChatScroller's end).
    const line = sc.querySelector('.nx-chat-scroller__end')
    if (line) s.line = line.getBoundingClientRect().bottom
    const rows = rowsOf(sc)
    s.rows = rows.length
    s.ids = {}
    for (const el of rows) {
      const r = el.getBoundingClientRect()
      if (el.id) s.ids[el.id] = r.top
      if (s.nb === undefined || r.bottom > s.nb) { s.nb = r.bottom; s.nid = el.id || el.className }
    }
    s.a = find(S.anchor)?.getBoundingClientRect().top ?? null
    s.s = find(S.newest)?.getBoundingClientRect().top ?? null
    s.tl = q('.nx-to-latest')?.hasAttribute('data-show') ?? null
    return s
  }

  function frame() {
    if (!S.on) return
    if (!sentinelRoot.isConnected) document.documentElement.appendChild(sentinelRoot)
    let at = -1
    let seen = ''
    const pass = (n) => {
      const ro = new ResizeObserver(() => {
        ro.disconnect()
        const s = sample()
        if (at < 0) at = S.samples.push(s) - 1
        else S.samples[at] = s
        const now = JSON.stringify({ ...s, t: 0 })
        if (now !== seen && n + 1 < PASSES) { seen = now; pass(n + 1) }
      })
      ro.observe(sentinels[n])
    }
    pass(0)
    requestAnimationFrame(frame)
  }

  /** The lowest row, by id when it has one. */
  function newestRow(cfg) {
    const sc = q(cfg.scroller)
    let best = null
    for (const el of sc ? rowsOf(sc) : []) if (!best || el.getBoundingClientRect().bottom > best.getBoundingClientRect().bottom) best = el
    return best ? best.id || best : null
  }

  window.__scroll = {
    /** cfg: the surface's selectors, plus `anchor` (a row id to follow) or `newest` (follow the lowest row). */
    start(cfg) {
      Object.assign(S, { cfg, samples: [], marks: [], longTasks: [], anchor: cfg.anchor ?? null, newest: cfg.newest ? newestRow(cfg) : null })
      if (!S.on) { S.on = true; requestAnimationFrame(frame) }
    },
    mark(label) { S.marks.push({ t: performance.now(), label }) },
    stop() {
      S.on = false
      sentinelRoot.remove()
      const depth = depthOf(document.documentElement)
      if (depth >= DEPTH) throw new Error(`The page is ${depth} elements deep, as deep as the recorder's sentinels: put them deeper.`)
      return { samples: S.samples, marks: S.marks, longTasks: S.longTasks }
    },
    /** The id of the first row wholly between the header and the composer. */
    pickAnchor(cfg) {
      const sc = q(cfg.scroller)
      if (!sc) return null
      const sr = sc.getBoundingClientRect()
      const minTop = sr.top + cfg.headerPx + 4
      const maxBot = (q(cfg.composer)?.getBoundingClientRect().top ?? sr.bottom) - 4
      for (const el of rowsOf(sc)) {
        const r = el.getBoundingClientRect()
        if (el.id && r.top >= minTop && r.bottom <= maxBot) return el.id
      }
      return null
    },
  }
  if (window.__scrollOnLoad) window.__scroll.start(window.__scrollOnLoad)
})()
