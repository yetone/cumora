/**
 * Read-modify-write for the per-user preferences blob (`GET/PUT /me/preferences`).
 *
 * The server replaces the whole object on PUT, so a write built from an old
 * copy would wipe what another device or another key saved since. Every write
 * therefore fetches a fresh copy, changes only its own key, keeps every other
 * key (including keys this client does not know) and sends the whole object
 * back. Reads and writes run one at a time, in the order they were asked for.
 * Nothing is written until a read has succeeded in this session: a client
 * that never saw the server's copy is read-only.
 */
export type Prefs = Record<string, unknown>

export interface PrefsIo {
  get: () => Promise<unknown>
  put: (prefs: Prefs) => Promise<unknown>
}

export interface PrefsWriter {
  /** The server's copy. The first success unlocks writes. */
  read: () => Promise<Prefs>
  /** Replace `key` with `change(its current server value)`; resolves with the object written. */
  write: (key: string, change: (current: unknown) => unknown) => Promise<Prefs>
}

const isPrefs = (v: unknown): v is Prefs => typeof v === 'object' && v !== null && !Array.isArray(v)

export function createPrefsWriter(io: PrefsIo): PrefsWriter {
  let tail: Promise<unknown> = Promise.resolve()
  let readOnce = false
  const enqueue = <T>(job: () => Promise<T>): Promise<T> => {
    const run = tail.then(job)
    tail = run.catch(() => {})
    return run
  }
  const fetchPrefs = async (): Promise<Prefs> => {
    const prefs = await io.get()
    if (!isPrefs(prefs)) throw new Error('preferences: the server sent something that is not an object')
    return prefs
  }
  return {
    read: () => enqueue(async () => {
      const prefs = await fetchPrefs()
      readOnce = true
      return prefs
    }),
    write: (key, change) => enqueue(async () => {
      if (!readOnce) throw new Error('preferences: no successful read in this session')
      const fresh = await fetchPrefs()
      const next = { ...fresh, [key]: change(fresh[key]) }
      await io.put(next)
      return next
    }),
  }
}
