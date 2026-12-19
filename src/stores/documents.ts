import { create } from 'zustand'
import { api, ws, type ApiDocument } from '@/api/client'
import { pendingCreateRequestId } from '@/lib/create-idempotency'
import { commitIfContextCurrent } from '@/stores/auth'

interface DocumentsState {
  list: ApiDocument[]
  loaded: boolean
  load: () => Promise<void>
  reload: () => Promise<void>
  /** Wipe local state — used when switching company/workspace so the
   *  next view doesn't briefly render the previous tenant's documents
   *  before the API call lands. */
  reset: () => void
  create: (input?: { title?: string; conversationId?: string | null }) => Promise<ApiDocument>
  rename: (id: string, title: string) => Promise<void>
  remove: (id: string) => Promise<void>
}

export const useDocuments = create<DocumentsState>((set, get) => ({
  list: [],
  loaded: false,
  load: async () => {
    if (get().loaded) return
    await commitIfContextCurrent(
      () => api.listDocuments(),
      ({ documents }) => set({ list: documents, loaded: true }),
    )
  },
  reload: async () => {
    await commitIfContextCurrent(
      () => api.listDocuments(),
      ({ documents }) => set({ list: documents, loaded: true }),
    )
  },
  reset: () => set({ list: [], loaded: false }),
  create: async (input) => {
    const normalized = input ?? {}
    const retry = pendingCreateRequestId('document', {
      title: normalized.title ?? 'Untitled',
      conversationId: normalized.conversationId ?? null,
    })
    try {
      const doc = await api.createDocument({ ...normalized, requestId: retry.requestId })
      retry.complete()
      set((s) => ({ list: [doc, ...s.list.filter((d) => d.id !== doc.id)] }))
      return doc
    } catch (err) {
      retry.fail(err)
      throw err
    }
  },
  rename: async (id, title) => {
    await api.renameDocument(id, title)
    set((s) => ({
      list: s.list.map((d) => d.id === id ? { ...d, title, updatedAt: new Date().toISOString() } : d),
    }))
  },
  remove: async (id) => {
    await api.deleteDocument(id)
    set((s) => ({ list: s.list.filter((d) => d.id !== id) }))
  },
}))

ws.on((ev) => {
  if (ev.type !== 'doc.changed') return
  const state = useDocuments.getState()
  if (!state.loaded) return
  void state.reload()
})
