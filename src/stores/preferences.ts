import { create } from 'zustand'
import { api, type ApiAutonomy } from '@/api/client'
import { commitIfContextCurrent, getAuthToken, useAuth } from '@/stores/auth'
import { createPrefsWriter, type Prefs } from '@/lib/prefsWriter'

/** One sign-in's requests. Each carries the token of the moment and a write
 *  sends the whole object, so they fail once the token has changed: neither a
 *  late answer nor a waiting write of one account reaches the next. */
function openSession() {
  const token = getAuthToken()
  const check = () => { if (getAuthToken() !== token) throw new Error('preferences: the session has changed') }
  const own = async <T>(request: () => Promise<T>): Promise<T> => {
    check()
    const answer = await request()
    check()
    return answer
  }
  /** Every preferences write of the session goes through this one writer. */
  const writer = createPrefsWriter({ get: () => own(() => api.getPreferences()), put: (prefs) => own(() => api.putPreferences(prefs)) })
  return { own, writer }
}

let session = openSession()

/** Writes still on their way. The server's copy replaces the local one only
 *  when none is left, so a second quick change never flickers back. */
let pending = 0

interface PrefsState {
  prefs: Prefs
  autonomy: Record<string, ApiAutonomy>
  /** The server's copy was read in this session. Until then nothing is written. */
  loaded: boolean
  load: () => Promise<void>
  /** Read the server's copy again; another device may have changed it. */
  reload: () => Promise<Prefs>
  setPref: (key: string, value: unknown) => Promise<void>
  /** Change one key on a fresh server copy and write it back. A failed write
   *  reloads the server's copy and rejects. */
  updatePref: (key: string, change: (current: unknown) => unknown) => Promise<Prefs>
  setAutonomy: (agentId: string, threshold: number) => Promise<void>
}

export const usePrefs = create<PrefsState>((set, get) => ({
  prefs: {},
  autonomy: {},
  loaded: false,
  async load() {
    // Separate requests: a failed autonomy fetch must not leave preferences read-only.
    await Promise.all([
      get().reload().catch((err) => console.warn('[prefs] load failed', err)),
      commitIfContextCurrent(() => session.own(() => api.getAllAutonomy()), (auto) => {
        const map: Record<string, ApiAutonomy> = {}
        for (const a of auto) map[a.agentId] = a
        set({ autonomy: map })
      }).catch((err) => console.warn('[prefs] autonomy load failed', err)),
    ])
  },
  async reload() {
    const prefs = await session.writer.read()
    set(pending === 0 ? { prefs, loaded: true } : { loaded: true })
    return prefs
  },
  async setPref(key, value) {
    set((s) => ({ prefs: { ...s.prefs, [key]: value } }))
    // updatePref has already logged the failure and put the server's copy back.
    await get().updatePref(key, () => value).catch(() => {})
  },
  async updatePref(key, change) {
    pending++
    try {
      const next = await session.writer.write(key, change)
      pending--
      if (pending === 0) set({ prefs: next })
      return next
    } catch (err) {
      pending--
      console.warn('[prefs] save failed', err)
      void get().reload().catch((e) => console.warn('[prefs] reload after a failed save failed', e))
      throw err
    }
  },
  async setAutonomy(agentId, threshold) {
    set((s) => ({
      autonomy: {
        ...s.autonomy,
        [agentId]: {
          ...(s.autonomy[agentId] ?? { userId: useAuth.getState().user?.id ?? '', agentId, pulled: 0, led: 0, dissolved: 0, threshold: 0.6 }),
          threshold,
        },
      },
    }))
    try {
      await api.putAutonomy(agentId, threshold)
    } catch (err) {
      console.warn('[prefs] autonomy save failed', err)
    }
  },
}))

useAuth.subscribe((now, before) => {
  if (now.token === before.token) return
  session = openSession()
  usePrefs.setState({ prefs: {}, autonomy: {}, loaded: false })
})
