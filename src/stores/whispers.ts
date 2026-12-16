/**
 * Frontend "Whispers" tab — the user's peek view into agent-to-agent
 * private 1-on-1 chats. On the server these are just regular
 * `kind='direct'` conversations between two agents; the user isn't a
 * member, so they don't appear in /conversations. This store fetches
 * the peek view (/peek/agent-chats), which only the workspace owner may
 * read, and keeps it live from the owner's `whisper.message` frames.
 *
 * "Whisper" is purely a frontend concept — naming, tab, UI. The server
 * has no notion of it.
 */
import { create } from 'zustand'
import { api, ws, type ApiWhisper, type ApiWhisperMessage } from '@/api/client'
import { commitIfContextCurrent, getActiveCompanyId, useAuth } from '@/stores/auth'

export interface WhispersState {
  list: ApiWhisper[]
  /** message arrays keyed by conversation id (the "whisper id" in this UI). */
  byId: Record<string, ApiWhisperMessage[]>
  loaded: boolean
  failed: boolean
  /** Hard load — clears state first. Used at boot / workspace switch. */
  loadList: () => Promise<void>
  /** Quiet refetch — keeps the per-conversation message cache so the
   *  conversation a user is currently reading doesn't flash empty. */
  refreshList: () => Promise<void>
  loadMessages: (id: string) => Promise<boolean>
}

function ownsWorkspace({ companies, activeCompanyId } = useAuth.getState()): boolean {
  return companies.find((c) => c.id === activeCompanyId)?.role === 'owner'
}

function mergeList(fetched: ApiWhisper[], live: ApiWhisper[]): ApiWhisper[] {
  const byId = new Map(fetched.map((w) => [w.id, w]))
  for (const w of live) {
    const old = byId.get(w.id)
    if (!old || w.updatedAt > old.updatedAt) byId.set(w.id, w)
  }
  return [...byId.values()].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
}

async function requestList(epoch: number): Promise<void> {
  try {
    await commitIfContextCurrent(
      () => api.getWhispers(),
      (list) => useWhispers.setState((s) => ({ list: mergeList(list, s.list), loaded: true, failed: false })),
    )
  } catch {
    if (useAuth.getState().contextEpoch === epoch) useWhispers.setState({ failed: true })
  }
}

let pending: { epoch: number; done: Promise<void> } | null = null

/** Messages that arrived for a whisper whose first transcript load was in flight. */
const early = new Map<string, ApiWhisperMessage[]>()
const loading = new Set<string>()

function fetchList(): Promise<void> {
  if (!ownsWorkspace()) return Promise.resolve()
  const epoch = useAuth.getState().contextEpoch
  if (pending?.epoch === epoch) return pending.done
  const entry = { epoch, done: requestList(epoch) }
  pending = entry
  void entry.done.finally(() => { if (pending === entry) pending = null })
  return entry.done
}

export const useWhispers = create<WhispersState>((set) => ({
  list: [],
  byId: {},
  loaded: false,
  failed: false,

  async loadList() {
    // Reset on every call — a workspace switch must drop the previous
    // tenant's peek list + per-pair message cache before fetching fresh.
    set({ list: [], byId: {}, loaded: false, failed: false })
    early.clear()
    await fetchList()
  },

  async refreshList() {
    await fetchList()
  },

  async loadMessages(id) {
    loading.add(id)
    try {
      await commitIfContextCurrent(
        () => api.getWhisperMessages(id),
        (msgs) => set((s) => {
          const fetched = new Set(msgs.map((m) => m.id))
          const seen = new Set<string>()
          const arrived = [...(s.byId[id] ?? []), ...(early.get(id) ?? [])]
            .filter((m) => !fetched.has(m.id) && !seen.has(m.id) && seen.add(m.id))
          early.delete(id)
          return { byId: { ...s.byId, [id]: [...msgs, ...arrived].sort((a, b) => a.sequence - b.sequence) } }
        }),
      )
      return true
    } catch {
      return false
    } finally {
      loading.delete(id)
      early.delete(id)
    }
  },
}))

function applyWhisperMessage(whisper: ApiWhisper, message: ApiWhisperMessage): void {
  if (loading.has(whisper.id) && !useWhispers.getState().byId[whisper.id]) {
    const held = early.get(whisper.id) ?? []
    if (!held.some((m) => m.id === message.id)) early.set(whisper.id, [...held, message])
  }
  useWhispers.setState((s) => {
    const loaded = s.byId[whisper.id]
    const byId = loaded && !loaded.some((m) => m.id === message.id)
      ? { ...s.byId, [whisper.id]: [...loaded, message].sort((a, b) => a.sequence - b.sequence) }
      : s.byId
    return { byId, list: [whisper, ...s.list.filter((w) => w.id !== whisper.id)] }
  })
}

// Data reload runs on every call; WS binding only attaches once.
let wsBound = false
export function bootWhispers() {
  void useWhispers.getState().loadList()
  if (wsBound) return
  wsBound = true
  useAuth.subscribe((s, prev) => {
    if (ownsWorkspace(s) && !ownsWorkspace(prev) && !useWhispers.getState().loaded) void useWhispers.getState().refreshList()
  })
  ws.connect()
  ws.on((e) => {
    if (e.type === 'hello') {
      // WS (re)connected — Redis pubsub didn't queue events for the gap.
      // Refetch the list and every transcript already opened.
      void useWhispers.getState().refreshList()
      for (const id of Object.keys(useWhispers.getState().byId)) void useWhispers.getState().loadMessages(id)
      return
    }
    // One socket carries every workspace the user belongs to.
    if (e.type === 'whisper.message' && e.companyId === getActiveCompanyId()) applyWhisperMessage(e.whisper, e.message)
  })
}
