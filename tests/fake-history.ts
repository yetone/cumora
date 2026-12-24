/**
 * A window, a location and a history for the tests of src/app/router.ts. The
 * router binds to them while it loads, so a test imports this file first and
 * the router after it, with `await import`.
 */
export const calls: string[] = []
export const loc = { pathname: '/', search: '' }
export const listeners: Record<string, Array<() => void>> = {}
export const fire = (type: string) => { for (const cb of listeners[type] ?? []) cb() }
/** The window. A test that needs a screen sets `innerWidth` and `screen`, then fires `resize`. */
export const win = {
  innerWidth: 0,
  screen: { width: 0, height: 0 },
  addEventListener(type: string, cb: () => void) { (listeners[type] ??= []).push(cb) },
  removeEventListener(type: string, cb: () => void) { listeners[type] = (listeners[type] ?? []).filter((x) => x !== cb) },
  dispatchEvent() { return true },
}

let entries: Array<{ url: string; state: unknown }> = [{ url: '/', state: null }]
let index = 0
export const setUrl = (url: string) => {
  const [p, q] = url.split('?')
  loc.pathname = p
  loc.search = q ? `?${q}` : ''
}
export const move = (n: number) => {
  index = Math.max(0, Math.min(entries.length - 1, index + n))
  setUrl(entries[index].url)
  fire('popstate')
}
/** A history whose entries are `list` (url and state), standing on the last. */
export const reset = (...list: Array<[string, unknown]>) => {
  entries = list.map(([url, state]) => ({ url, state }))
  index = entries.length - 1
  setUrl(entries[index].url)
  calls.length = 0
}

const g = globalThis as Record<string, unknown>
g.window = win
g.document = { addEventListener() {}, visibilityState: 'visible' }
g.location = loc
g.history = {
  get state() { return entries[index].state },
  pushState(s: unknown, _t: string, url: string) {
    calls.push(`push ${url}`)
    entries = [...entries.slice(0, index + 1), { url, state: s }]
    index += 1
    setUrl(url)
  },
  replaceState(s: unknown, _t: string, url: string) {
    calls.push(`replace ${url}`)
    entries[index] = { url, state: s }
    setUrl(url)
  },
  back() { calls.push('back'); move(-1) },
  go(n: number) { calls.push(`go ${n}`); move(n) },
}
g.Event = class { constructor(public type: string) {} }
