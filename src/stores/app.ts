import { create } from 'zustand'
import { applyDraftUpdate, type ComposerDraft } from './composerDrafts'
import { loadComposerDrafts, saveComposerDrafts } from './composerDraftsStorage'

export type { ComposerDraft }

interface AppState {
  /**
   * Composer state — currently-quoted message id, keyed by conversation.
   * `{ convoId: messageId }` so switching rooms doesn't drop another room's
   * reply draft. Cleared on send / explicit dismiss.
   */
  replyingTo: Record<string, string>
  setReplyingTo: (convoId: string, messageId: string | null) => void

  /**
   * Centralized "scroll to a message" — set this and the open conversation
   * pages back until the message loads, has the list scroll to its row (which MOUNTS
   * off-screen rows reliably, unlike getElementById), flashes the row, then
   * clears the field. Quote-jumps and `#N` chips both go through here so
   * neither silently no-ops when the target isn't currently mounted.
   */
  pendingJumpMessageId: string | null
  jumpToMessage: (messageId: string) => void
  clearPendingJump: () => void

  /**
   * Composer drafts, keyed by composer SCOPE (a conversation id, or
   * `<id>::thread::<rootId>` for a thread in the room panel).
   *
   * The composer is remounted on every room switch and unmounted whenever the
   * conversation leaves the screen, so component state cannot hold a
   * half-typed message.
   * The store is also mirrored to localStorage (see
   * ./composerDraftsStorage), so a
   * reload or an app restart doesn't lose it either. Cleared on send, and on
   * sign-out so drafts don't cross accounts on a shared device.
   */
  composerDrafts: Record<string, ComposerDraft>
  /** Read-modify-write: the updater sees the current draft and returns the next. */
  updateComposerDraft: (scope: string, updater: (current: ComposerDraft) => ComposerDraft) => void
  clearComposerDrafts: () => void

  /** Email composer state: set while the composer is open over the app. */
  composeEmail: { mode: 'new' } | null
  openComposeNew: () => void
  closeCompose: () => void
}

export const useApp = create<AppState>((set) => ({
  replyingTo: {},
  setReplyingTo: (convoId, messageId) => set((s) => {
    const next = { ...s.replyingTo }
    if (messageId) next[convoId] = messageId
    else delete next[convoId]
    return { replyingTo: next }
  }),

  pendingJumpMessageId: null,
  // The message list clears this after consuming it (scrollToIndex + flash),
  // so repeated jumps to the same id transition null→id each time and re-fire.
  jumpToMessage: (messageId) => set({ pendingJumpMessageId: messageId }),
  clearPendingJump: () => set({ pendingJumpMessageId: null }),

  composerDrafts: loadComposerDrafts(),
  updateComposerDraft: (scope, updater) => set((s) => {
    const next = applyDraftUpdate(s.composerDrafts, scope, updater)
    // applyDraftUpdate returns the same reference when nothing changed, which
    // keeps this a no-op render AND avoids a pointless localStorage write.
    if (next === s.composerDrafts) return s
    saveComposerDrafts(next)
    return { composerDrafts: next }
  }),
  clearComposerDrafts: () => set(() => {
    saveComposerDrafts({})
    return { composerDrafts: {} }
  }),

  composeEmail: null,
  openComposeNew: () => set({ composeEmail: { mode: 'new' } }),
  closeCompose: () => set({ composeEmail: null }),
}))
