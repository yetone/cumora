/**
 * The chat list. Pinned rooms sit on top as tiles, then the person's own
 * categories, then Other; with a View filter on, one flat list instead.
 * Desktop hosts it beside the chat (chat/ChatsLayout.tsx), the phone as its
 * first screen (PhoneShell.tsx). Tiles, headers and rows are items of
 * one virtualized list, so a workspace with hundreds of rooms stays fast.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type ReactNode, type RefObject } from 'react'
import { Virtuoso } from 'react-virtuoso'
import { create } from 'zustand'
import { useShallow } from 'zustand/react/shallow'
import { api, type ApiProject } from '@/api/client'
import { PreviewText } from '@/components/PreviewText'
import { ResizeHandle } from '@/components/ResizeHandle'
import { isMuted } from '@/lib/conversationRow'
import { useLocale, useT, type Locale, type MessageKey } from '@/lib/i18n'
import { isMac } from '@/lib/runtime'
import { PullToRefresh } from '@/mobile/PullToRefresh'
import { SwipeableRow, type SwipeAction } from '@/mobile/SwipeableRow'
import { useApp } from '@/stores/app'
import { getMeId, useAuth, useMe } from '@/stores/auth'
import { useConversations } from '@/stores/conversations'
import { useMessages } from '@/stores/messages'
import { useParticipants } from '@/stores/participants'
import type { Conversation, Participant } from '@/types'
import { dateFormatter, dateTime, listStamp } from '../format'
import { claimHardwareBack } from '../hardwareBack'
import { haptic } from '../haptics'
import { openPalette, useAdmin, useCanManageAgents, useHold, useLastPresent } from '../hooks'
import { getRoute, href, linkClick, navigate, useRoomOpen, useRoute } from '../router'
import { unreadBadge, useDepartedIds, useIsOwner } from '../shellState'
import { useSplitScreen } from '../splitScreen'
import {
  IAgents, IArrowDown, IArrowLeft, IArrowRight, IArrowUp, IBell, IBellOff, IChat, ICheck, IChecks, IChevronDown, IClock, IExit, IEye, IEyeOff,
  IFolder, IListFilter, IMail, IPencil, IPin, IPlus, ISearch, ITrash, IUsers, IWhisper, IX,
} from '../ui/icons'
import { anchorFrom, IconButton, Menu, MOD, Spinner, useCoarse, useMenu, useTooltip, Dialog, type MenuAnchor, type MenuEntry } from '../ui/primitives'
import { MAX_CATEGORY_NAME, OTHER_GROUP, byTileOrder, positionAt } from './layoutModel'
import {
  alertsIn, alertsOf, asksOf, buildSections, inChatList, KIND_SIGN, listedKind, matchesFilter, pickRoom, prunePicks, readPlan, STATIC_FILTERS, unreadOf,
  type ListedKind, type ListFilter, type Picks, type ReadPlan, type RoomGroup, type StaticFilter,
} from './listModel'
import { AgentEditor } from '../sections/agents/Editor'
import { directRoomWith, type LeaveGuard } from '../sections/agents/model'
import { OffboardDialog, refreshRoster } from '../sections/agents/shared'
import { InviteDialog } from '../sections/me/workspace'
import { whispersHref } from '../sections/whispers/link'
import { MeAvatar } from '../MeAvatar'
import { AddMembersDialog, ConfirmDialog, CreateGroupDialog } from './RoomDialogs'
import { RoomGlyph } from './RoomGlyph'
import { useRoomLayout } from './roomLayout'
import { UnreadMark } from './UnreadMark'

const FILTER_LABEL: Record<StaticFilter, MessageKey> = {
  all: 'convo.filterAll',
  unread: 'convo.filterUnread',
  agents: 'convo.filterAgents',
  humans: 'convo.filterHumans',
  groups: 'convo.filterGroups',
  whispers: 'convo.filterWhispers',
}

/** Mute presets. Each computes its end when picked, against the wall clock then. */
const MUTE_FOR: Array<{ key: string; label: MessageKey; until: () => Date | null }> = [
  { key: '15m', label: 'convo.mute15m', until: () => new Date(Date.now() + 15 * 60_000) },
  { key: '1h', label: 'convo.mute1h', until: () => new Date(Date.now() + 60 * 60_000) },
  { key: '8h', label: 'convo.mute8h', until: () => new Date(Date.now() + 8 * 60 * 60_000) },
  { key: '24h', label: 'convo.mute24h', until: () => new Date(Date.now() + 24 * 60 * 60_000) },
  {
    key: 'tomorrow',
    label: 'convo.muteTomorrow',
    until: () => {
      const d = new Date()
      d.setDate(d.getDate() + 1)
      d.setHours(9, 0, 0, 0)
      return d
    },
  },
  {
    // On a Monday "next Monday" is a week away, not a few hours.
    key: 'monday',
    label: 'convo.muteMonday',
    until: () => {
      const d = new Date()
      d.setDate(d.getDate() + (((1 - d.getDay() + 7) % 7) || 7))
      d.setHours(9, 0, 0, 0)
      return d
    },
  },
  { key: 'forever', label: 'convo.muteForever', until: () => null },
]

type Translate = ReturnType<typeof useT>

/** How long a mute still runs, short enough for a menu row. */
function muteHint(t: Translate, locale: Locale, until: string | null | undefined): string {
  if (!until) return t('convo.muteHintForever')
  const d = new Date(until)
  if (Number.isNaN(d.getTime())) return ''
  const today = d.toDateString() === new Date().toDateString()
  return t('convo.muteHintUntil', {
    when: dateFormatter(locale, today ? { hour: '2-digit', minute: '2-digit' } : { month: 'short', day: 'numeric' }).format(d),
  })
}

/** Our own drag payloads, so files or text dragged over the list are ignored,
 *  and a dragged category header never lands where a room would. */
const ROOM_MIME = 'application/x-nx-room'
const CATEGORY_MIME = 'application/x-nx-category'
const carriesRoom = (e: DragEvent) => e.dataTransfer.types.includes(ROOM_MIME)
const carriesCategory = (e: DragEvent) => e.dataTransfer.types.includes(CATEGORY_MIME)

type Side = 'before' | 'after'
/** Where a dragged tile or category header would land, and which group a
 *  dragged room would join. Tiny stores, so only the hovered item re-renders. */
const useTileDrop = create<{ id: string | null; side: Side | null }>(() => ({ id: null, side: null }))
const useCategoryDrop = create<{ key: string | null; side: Side | null }>(() => ({ key: null, side: null }))
const useGroupDrop = create<{ key: string | null }>(() => ({ key: null }))
/** Left or right half of a tile, top or bottom half of a header. Read in a
 *  dragover handler, never in a render or an animation frame. */
const sideOf = (e: DragEvent, axis: 'x' | 'y'): Side => {
  const r = e.currentTarget.getBoundingClientRect()
  return axis === 'x' ? (e.clientX < r.left + r.width / 2 ? 'before' : 'after') : (e.clientY < r.top + r.height / 2 ? 'before' : 'after')
}

const reload = () => useConversations.getState().reload()

const KIND_LABEL: Record<ListedKind, MessageKey> = { group: 'chats.kindGroup', agent: 'chats.kindAgent', human: 'chats.kindHuman' }

/** What a room is, in words: its face's tooltip and name for a screen reader,
 *  and the first line of its menu. */
function kindLabel(t: Translate, c: Conversation, kind: ListedKind): string {
  const n = c.members.length
  return t(KIND_LABEL[kind], { members: t(n === 1 ? 'convo.member' : 'convo.members', { n }) })
}

/** Run a room action; the list reloads either way, so it shows the server's truth. */
function act(fn: () => Promise<unknown>): void {
  void fn().catch((e) => console.warn('[chat] room action failed', e)).finally(() => void reload())
}

/** Clear the unread badge of each room, locally first, like opening each. */
function markRead(ids: string[]): void {
  const s = useConversations.getState()
  for (const id of ids) {
    if (!s.list.find((c) => c.id === id)?.unread) continue
    s.markLocallyRead(id)
    void api.markRead(id).catch((e) => console.warn('[chat] mark read failed', e))
  }
}

/** Mark as read, in a room's menu and a group's (`all`). It keeps its place
 *  when nothing waits there and is off then, so the menu never changes shape.
 *  Over open cards it says that it closes them, counts them, and asks first:
 *  a closed card does not open again. */
export function readEntry(t: Translate, plan: ReadPlan, all: boolean) {
  const cards = plan.dismiss + plan.reject
  return {
    key: 'read',
    label: t(cards > 0 ? (all ? 'chats.markAllReadClose' : 'chats.markReadClose') : all ? 'chats.markAllRead' : 'chats.markRead'),
    icon: <IChecks />,
    detail: cards > 0 ? <span className="nx-mono">{unreadBadge(cards)}</span> : undefined,
    disabled: plan.unread.length === 0 && cards === 0,
    onSelect: () => (cards > 0 ? useListMenu.setState({ dialog: 'closeAsks', reading: plan }) : markRead(plan.unread)),
  }
}

/** Mark the plan's rooms read and close the open cards it counted, each room
 *  through one request. Rejects with `failed` when one of them stayed open. */
export async function closeCards(plan: ReadPlan, failed: string): Promise<void> {
  markRead(plan.unread)
  const rooms = await Promise.allSettled(plan.asked.map(async ({ id, through }) => {
    const closed = await api.closeAsks(id, through)
    useConversations.getState().setOpenAsks(id, closed.open)
    if (closed.failed > 0) throw new Error(failed)
  }))
  if (rooms.some((r) => r.status === 'rejected')) throw new Error(failed)
}

/** Start loading a room's messages when a pointer heads for it, so the click
 *  lands on a warm cache. Loading is not reading: App.tsx marks a room read
 *  only once it is shown. */
function prefetch(id: string): void {
  const s = useMessages.getState()
  if (!s.loaded.has(id) && !s.loading.has(id)) void s.loadConversation(id)
}

/** Members who have left the workspace: off-boarded agents, removed people. */
/** The chat's rooms (listModel `inChatList`): no email threads, and no 1:1
 *  rooms whose other member has left. The list, the tiles, the palette and
 *  the recent rooms all read rooms through it. */
export function useListedRooms(): Conversation[] {
  const list = useConversations((s) => s.list)
  const gone = useDepartedIds()
  return useMemo(() => list.filter((c) => inChatList(c, gone)), [list, gone])
}

/** The tiles' ids as they are on screen right now. */
function tileIds(): string[] {
  const byId = useParticipants.getState().byId
  const gone = new Set(Object.values(byId).filter((p) => p.departedAt).map((p) => p.id))
  const pinned = useConversations.getState().list.filter((c) => c.pinned && c.kind !== 'whisper' && inChatList(c, gone))
  return byTileOrder(pinned, useRoomLayout.getState().pinOrder).map((c) => c.id)
}

/** A pin is a room column on the server; flip it locally first so a drop
 *  lands at once, then let the reload confirm it. */
function flipPin(id: string, pinned: boolean): void {
  useConversations.setState((s) => ({ list: s.list.map((c) => (c.id === id ? { ...c, pinned } : c)) }))
  act(() => api.togglePin(id, pinned))
}

/** Put a room at `index` among the tiles (counted without it), pinning it first if needed. */
function placeTile(id: string, index: number): void {
  const order = tileIds().filter((x) => x !== id)
  order.splice(index, 0, id)
  useRoomLayout.getState().setPinOrder(order)
  if (!useConversations.getState().list.find((c) => c.id === id)?.pinned) flipPin(id, true)
}

/** A new pin lands at the end of the tiles; an unpinned room leaves the order. */
function setPinned(id: string, pinned: boolean): void {
  const order = tileIds().filter((x) => x !== id)
  if (pinned) {
    placeTile(id, order.length)
    return
  }
  useRoomLayout.getState().setPinOrder(order)
  flipPin(id, false)
}

/** File a room under a category (null for Other), out of the pinned row. */
function fileRoom(id: string, categoryId: string | null): void {
  if (useConversations.getState().list.find((c) => c.id === id)?.pinned) setPinned(id, false)
  useRoomLayout.getState().moveRoom(id, categoryId)
}

/** Move a category to `index` among the visible categories, counted without it. */
function moveCategoryTo(id: string, index: number): void {
  const layout = useRoomLayout.getState()
  layout.moveCategory(id, positionAt(layout.categories, id, index))
}

/* ── The list's one menu and the dialogs it opens ───────────────────── */

type DialogKind = 'newGroup' | 'newCategory' | 'renameCategory' | 'deleteCategory' | 'renameGroup' | 'addMembers' | 'leave' | 'offboard' | 'hireAgent' | 'invite' | 'closeAsks'

/** One host for room and category menus, rendered once in the list rather
 *  than per row, so an action that moves or removes its row (Move to, Pin,
 *  Leave) leaves the menu and its dialog to close on their own. */
interface ListMenuState {
  /** What the menu and its dialogs act on; it outlives the menu. A group
   *  carries what Mark all as read would do to its rooms when it was opened,
   *  and picked DMs the people in them. */
  target: { room: string; pickable?: boolean } | { group: string; reading: ReadPlan } | { peers: string[] } | null
  anchor: MenuAnchor | null
  dialog: DialogKind | null
  /** What the closeAsks dialog asks about, as it stood when the entry was picked. */
  reading: ReadPlan | null
}
export const useListMenu = create<ListMenuState>(() => ({ target: null, anchor: null, dialog: null, reading: null }))
const openListMenu = (target: NonNullable<ListMenuState['target']>, x: number, y: number) => useListMenu.setState({ target, anchor: { x, y }, dialog: null })
const openDialog = (dialog: DialogKind, target: ListMenuState['target'] = useListMenu.getState().target) => useListMenu.setState({ dialog, target })

/** The DMs picked for a new group (listModel `pickRoom`). A row reads only
 *  whether it is picked, so a pick re-renders the rows it changes. */
const usePicks = create<Picks>(() => ({ ids: [], anchor: null }))
const clearPicks = () => usePicks.setState({ ids: [], anchor: null })
/** The pickable DMs in the list's order: RoomList writes it, a Shift click reads it. */
let pickOrder: readonly string[] = []

/** The other member of each picked DM: who the new group starts with. */
function peersOf(ids: string[]): string[] {
  const me = getMeId()
  const list = useConversations.getState().list
  return [...new Set(ids.flatMap((id) => list.find((c) => c.id === id)?.members.filter((m) => m !== me) ?? []))]
}

/** A room's menu, from a right-click, a hold or the keyboard. On a picked DM
 *  it is the picks' menu; on any other room the picks go. `pickable`: a DM of
 *  the list itself, whose menu can start picking on touch. */
function openRoomMenu(id: string, x: number, y: number, pickable: boolean): void {
  const { ids } = usePicks.getState()
  if (pickable && ids.includes(id)) {
    openListMenu({ peers: peersOf(ids) }, x, y)
    return
  }
  clearPicks()
  openListMenu({ room: id, pickable }, x, y)
}

/** How long a group's name may be: the server cuts a longer one
 *  (`POST /conversations/:id/title` in server/src/api/router.ts). */
export const MAX_GROUP_TITLE = 80

/** Asks for a category's or a group's name. `onSubmit` answers false when the
 *  name was not taken, or a promise when the server has to answer first: the
 *  dialog then stays open and busy, and keeps the name on failure. */
function NameDialog({ open, initial = '', title, action, label, failedText, maxLength, onClose, onSubmit }: {
  open: boolean
  initial?: string
  title: string
  action: string
  /** The field's placeholder and accessible name. */
  label: string
  failedText: string
  maxLength: number
  onClose: () => void
  onSubmit: (name: string) => boolean | Promise<boolean>
}) {
  const t = useT()
  const [name, setName] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  // Starts from `initial` only when it opens, so a rename from another device
  // never replaces what is being typed.
  const [wasOpen, setWasOpen] = useState(false)
  if (open !== wasOpen) {
    setWasOpen(open)
    if (open) {
      setName(initial)
      setFailed(false)
    }
  }
  const value = name.trim()
  // Closing mid-request would leave its outcome nowhere to show.
  const close = () => { if (!busy) onClose() }
  return (
    <Dialog open={open} onClose={close} title={title}>
      <form
        className="nx-category-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (!value || busy) return
          const answer = onSubmit(value)
          if (typeof answer === 'boolean') {
            if (answer) onClose()
            else setFailed(true)
            return
          }
          setBusy(true)
          setFailed(false)
          void answer.then((ok) => {
            haptic(ok ? 'success' : 'error')
            setBusy(false)
            if (ok) onClose()
            else setFailed(true)
          })
        }}
      >
        <input
          className="nx-input"
          autoFocus
          value={name}
          maxLength={maxLength}
          placeholder={label}
          aria-label={label}
          onChange={(e) => setName(e.target.value)}
        />
        {failed && <p className="nx-category-form__error" role="alert">{failedText}</p>}
        <div className="nx-category-form__actions">
          <button type="button" className="nx-btn" disabled={busy} onClick={close}>{t('common.cancel')}</button>
          <button type="submit" className="nx-btn nx-btn--primary" disabled={!value || busy} aria-busy={busy || undefined}>
            {busy && <Spinner />}{action}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

/** Menu entries that move a tile one place along the tile row. */
function tileMoves(id: string, t: Translate): MenuEntry[] {
  const order = tileIds()
  const at = order.indexOf(id)
  if (at < 0) return []
  return [
    ...(at > 0 ? [{ key: 'left', label: t('chats.moveLeft'), icon: <IArrowLeft />, onSelect: () => placeTile(id, at - 1) }] : []),
    ...(at < order.length - 1 ? [{ key: 'right', label: t('chats.moveRight'), icon: <IArrowRight />, onSelect: () => placeTile(id, at + 1) }] : []),
  ]
}

export function roomEntries(c: Conversation, ctx: {
  t: Translate
  locale: Locale
  phone: boolean
  /** Whether the menu offers Select, which starts picking DMs on touch. */
  pick: boolean
  kind: ListedKind | null
  editable: boolean
  categories: Array<{ id: string; name: string; hidden: boolean }>
  current: string | null
  /** The agent this 1:1 room is with, when the viewer may fire it. */
  firable: { name: string } | null
  /** The agent this 1:1 room is with, when the viewer owns the workspace. */
  whisperTarget: { id: string } | null
}): MenuEntry[] {
  const { t } = ctx
  const muted = isMuted(c)
  const mute: MenuEntry = {
    key: 'mute',
    label: muted ? t('convo.muted') : t('convo.mute'),
    icon: <IBellOff />,
    detail: muted ? muteHint(t, ctx.locale, c.mutedUntil) : undefined,
    submenu: [
      ...(muted ? [{ key: 'unmute', label: t('convo.unmute'), icon: <IBell />, onSelect: () => act(() => api.setMute(c.id, false, null)) }] : []),
      ...MUTE_FOR.map((m) => ({
        key: m.key,
        label: t(m.label),
        icon: m.key === 'forever' ? <IBellOff /> : <IClock />,
        onSelect: () => act(() => api.setMute(c.id, true, m.until()?.toISOString() ?? null)),
      })),
    ],
  }
  // A pinned room shows in the tiles, whatever category it was filed under, so
  // every group is somewhere to move it; moving it unpins it (fileRoom).
  const shownIn = c.pinned ? undefined : ctx.current
  const moveTo: MenuEntry[] = ctx.editable && c.kind !== 'whisper'
    ? [{
        key: 'move',
        label: t('chats.moveTo'),
        icon: <IFolder />,
        submenu: [
          ...ctx.categories.filter((k) => k.id !== shownIn).map((k) => ({
            key: `cat-${k.id}`, label: k.name, icon: k.hidden ? <IEyeOff /> : <IFolder />, onSelect: () => fileRoom(c.id, k.id),
          })),
          ...(shownIn !== null ? [{ key: 'cat-other', label: t('chats.other'), icon: <IFolder />, onSelect: () => fileRoom(c.id, null) }] : []),
          { key: 'cat-new', label: t('chats.newCategory'), icon: <IPlus />, onSelect: () => openDialog('newCategory') },
        ],
      }]
    : []
  const leave: MenuEntry = {
    key: 'leave',
    label: c.kind === 'group' ? t('convo.leaveGroup') : t('chats.leave'),
    icon: <IExit />,
    danger: true,
    onSelect: () => openDialog('leave'),
  }
  const whisperTarget = ctx.whisperTarget
  const dm: MenuEntry[] = c.kind === 'direct'
    ? [
        // Touch has no Cmd or Shift click, so picking DMs for a group starts here.
        ...(ctx.pick
          ? [{ key: 'pick', label: t('chats.pick'), icon: <ICheck />, onSelect: () => usePicks.setState({ ids: [c.id], anchor: c.id }) }]
          : []),
        ...(whisperTarget
          ? [{ key: 'whisper', label: t('agents.whisper'), icon: <IWhisper />, onSelect: () => navigate(whispersHref([whisperTarget.id])) }]
          : []),
        ...(ctx.firable
          ? [{ key: 'offboard', label: t('agents.offboard', { name: ctx.firable.name }), icon: <IExit />, danger: true, onSelect: () => openDialog('offboard') }]
          : []),
      ]
    : []
  return [
    // Touch shows no tooltip, so the menu says what the room is.
    ...(ctx.kind ? [{ label: kindLabel(t, c, ctx.kind) }] : []),
    ...(ctx.phone ? [{ key: 'open', label: t('common.open'), icon: <IChat />, onSelect: () => navigate(href({ section: 'chats', id: c.id })) }] : []),
    { key: 'pin', label: c.pinned ? t('convo.unpin') : t('convo.pin'), icon: <IPin />, onSelect: () => setPinned(c.id, !c.pinned) },
    // Touch has no tile drag, so a tile moves from its menu.
    ...(c.pinned && ctx.editable ? tileMoves(c.id, t) : []),
    mute,
    readEntry(t, readPlan([c]), false),
    ...moveTo,
    ...(c.kind === 'group'
      ? ['sep' as const,
          // Only a group has a name of its own: a 1:1 shows the peer's.
          { key: 'rename', label: t('chats.renameGroup'), icon: <IPencil />, onSelect: () => openDialog('renameGroup') },
          { key: 'add', label: t('convo.addMembers'), icon: <IUsers />, onSelect: () => openDialog('addMembers') },
          leave]
      : []),
    ...(dm.length > 0 ? ['sep' as const, ...dm] : []),
  ]
}

function HireAgentDialog({ open, onClose, onSaved }: {
  open: boolean
  onClose: () => void
  onSaved: (id: string) => Promise<void>
}) {
  const t = useT()
  const guard = useRef<LeaveGuard | null>(null)
  const tryClose = useCallback(() => {
    if (guard.current) guard.current(onClose)
    else onClose()
  }, [onClose])
  return (
    <Dialog open={open} onClose={tryClose} title={t('agent.newAgent')}>
      {open && <AgentEditor key="new" agent={null} onCancel={onClose} onSaved={onSaved} guard={guard} />}
    </Dialog>
  )
}

function ListMenu({ phone }: { phone: boolean }) {
  const t = useT()
  const locale = useLocale()
  const coarse = useCoarse()
  const { target, anchor, dialog, reading } = useListMenu()
  const roomId = target && 'room' in target ? target.room : null
  const pick = coarse && target !== null && 'room' in target && target.pickable === true
  const group = target && 'group' in target ? target : null
  const peers = target && 'peers' in target ? target.peers : undefined
  const room = useConversations((s) => (roomId ? s.list.find((c) => c.id === roomId) : undefined))
  const editable = useRoomLayout((s) => s.status === 'ready')
  const categories = useRoomLayout((s) => s.categories)
  const category = group ? categories.find((k) => k.id === group.group) : undefined
  const current = useRoomLayout((s) => (roomId ? s.roomCategory[roomId] ?? null : null))
  const me = useMe()
  const peerId = room?.kind === 'direct' ? room.members.find((m) => m !== me) ?? null : null
  const peer = useParticipants((s) => (peerId ? s.byId[peerId] : undefined))
  const kind = useParticipants((s) => (room ? listedKind(room, s.byId) : null))
  const canManageAgents = useCanManageAgents()
  const owner = useIsOwner()
  const activeAgentPeer = peer?.kind === 'agent' && !peer.departedAt ? peer : null
  const firable = canManageAgents ? activeAgentPeer : null
  const whisperTarget = owner ? activeAgentPeer : null
  const company = useAuth((s) => s.companies.find((c) => c.id === s.activeCompanyId) ?? null)
  const close = useCallback(() => useListMenu.setState({ anchor: null }), [])
  const closeDialog = useCallback(() => useListMenu.setState({ dialog: null }), [])

  let entries: MenuEntry[] = []
  if (room) {
    entries = roomEntries(room, { t, locale, phone, pick, kind, editable, categories, current, firable, whisperTarget })
  } else if (peers) {
    entries = [
      // The picks have done their job once the group's dialog holds them.
      { key: 'group', label: t('chats.createGroup'), icon: <IUsers />, onSelect: () => { clearPicks(); openDialog('newGroup') } },
      { key: 'unpick', label: t('chats.clearPicks'), icon: <IX />, onSelect: clearPicks },
    ]
  } else if (group) {
    const visible = categories.filter((x) => !x.hidden)
    const at = category ? visible.findIndex((x) => x.id === category.id) : -1
    const read: MenuEntry[] = [readEntry(t, group.reading, true)]
    // The new group lands under this header (see the CreateGroupDialog below).
    const newGroup: MenuEntry = { key: 'group', label: t('chats.newGroup'), icon: <IUsers />, onSelect: () => openDialog('newGroup') }
    // Other has no name to change and always sits last.
    entries = category && editable
      ? [
          newGroup,
          { key: 'rename', label: t('chats.renameCategory'), icon: <IPencil />, onSelect: () => openDialog('renameCategory') },
          ...(at > 0 ? [{ key: 'up', label: t('chats.moveUp'), icon: <IArrowUp />, onSelect: () => moveCategoryTo(category.id, at - 1) }] : []),
          ...(at >= 0 && at < visible.length - 1 ? [{ key: 'down', label: t('chats.moveDown'), icon: <IArrowDown />, onSelect: () => moveCategoryTo(category.id, at + 1) }] : []),
          ...read,
          'sep',
          category.hidden
            ? { key: 'show', label: t('chats.showCategory'), icon: <IEye />, onSelect: () => useRoomLayout.getState().setHidden(category.id, false) }
            : { key: 'hide', label: t('chats.hideCategory'), icon: <IEyeOff />, onSelect: () => useRoomLayout.getState().setHidden(category.id, true) },
          'sep',
          { key: 'delete', label: t('chats.deleteCategory'), icon: <ITrash />, danger: true, onSelect: () => openDialog('deleteCategory') },
        ]
      : [newGroup, ...read]
  }

  const leaving = useLastPresent(dialog === 'leave' ? room : null)
  const deleting = useLastPresent(dialog === 'deleteCategory' ? category : null)
  return (
    <>
      <Menu open={anchor !== null} anchor={anchor} onClose={close} entries={entries} />
      <CreateGroupDialog
        open={dialog === 'newGroup'}
        onClose={closeDialog}
        initialPicked={peers}
        // Filed before the list reloads, so the room never shows up under Other first.
        onCreated={category ? (id) => useRoomLayout.getState().moveRoom(id, category.id) : undefined}
      />
      <NameDialog
        open={dialog === 'newCategory' || dialog === 'renameCategory'}
        initial={dialog === 'renameCategory' ? category?.name : ''}
        title={t(dialog === 'renameCategory' ? 'chats.renameCategory' : 'chats.newCategory')}
        action={t(dialog === 'renameCategory' ? 'common.save' : 'chats.create')}
        label={t('chats.categoryName')}
        failedText={t('chats.layoutReadOnly')}
        maxLength={MAX_CATEGORY_NAME}
        onClose={closeDialog}
        onSubmit={(name) => {
          const layout = useRoomLayout.getState()
          if (layout.status !== 'ready') return false
          if (dialog === 'renameCategory') {
            if (category) layout.renameCategory(category.id, name)
            return true
          }
          // A new category files the room it was asked for from, if any.
          const created = layout.createCategory(name)
          if (created && roomId) fileRoom(roomId, created.id)
          return created !== null
        }}
      />
      {/* Its own dialog, so the category dialog's labels never show while it closes. */}
      <NameDialog
        open={dialog === 'renameGroup' && room !== undefined}
        initial={room?.title}
        title={t('chats.renameGroup')}
        action={t('common.save')}
        label={t('chats.groupName')}
        failedText={t('chats.renameGroupFailed')}
        maxLength={MAX_GROUP_TITLE}
        onClose={closeDialog}
        onSubmit={(name) => {
          if (!room || name === room.title) return true
          return api.setTitle(room.id, name).then(() => reload()).then(() => true, (e) => {
            console.warn('[chat] rename group failed', e)
            return false
          })
        }}
      />
      <ConfirmDialog
        open={dialog === 'deleteCategory' && category !== undefined}
        title={t('chats.deleteCategory')}
        body={t('chats.deleteCategoryConfirm', { name: deleting?.name ?? '' })}
        action={t('common.delete')}
        onClose={closeDialog}
        onConfirm={() => { if (category) useRoomLayout.getState().deleteCategory(category.id) }}
      />
      <ConfirmDialog
        open={dialog === 'closeAsks' && reading !== null}
        title={t('chats.closeAsksTitle')}
        body={[
          reading && reading.dismiss > 0 ? t('chats.closeAsksDismiss', { n: reading.dismiss }) : '',
          reading && reading.reject > 0 ? t('chats.closeAsksReject', { n: reading.reject }) : '',
        ].filter(Boolean).join(' ')}
        action={t('chats.closeAsksAction')}
        onClose={closeDialog}
        onConfirm={async () => { if (reading) await closeCards(reading, t('chats.closeAsksFailed')) }}
      />
      <ConfirmDialog
        open={dialog === 'leave' && room !== undefined}
        title={t('convo.leaveTitle', { title: leaving?.title ?? '' })}
        body={leaving?.kind === 'group' ? t('convo.leaveWarning') : t('chats.leaveWarning')}
        action={leaving?.kind === 'group' ? t('convo.leaveGroup') : t('chats.leave')}
        busyLabel={t('convo.leaving')}
        onClose={closeDialog}
        onConfirm={async () => {
          if (!leaving) return
          await api.leaveConversation(leaving.id)
          await reload()
          if (getRoute().id === leaving.id) navigate(href({ section: 'chats' }), { replace: true })
        }}
      />
      <OffboardDialog
        agent={dialog === 'offboard' ? firable : null}
        onClose={closeDialog}
        onDone={refreshRoster}
      />
      <HireAgentDialog
        open={dialog === 'hireAgent' && canManageAgents}
        onClose={closeDialog}
        onSaved={async (id) => {
          await refreshRoster()
          closeDialog()
          const dm = me ? directRoomWith(useConversations.getState().list, me, id) : null
          if (dm) navigate(href({ section: 'chats', id: dm }))
        }}
      />
      <AddMembersDialog group={dialog === 'addMembers' && room?.kind === 'group' ? room : null} onClose={closeDialog} />
      {company && <InviteDialog company={company} open={dialog === 'invite'} onClose={closeDialog} />}
    </>
  )
}

/* ── Drag and drop (mouse only; touch moves rooms from the hold menu) ─ */

/** The frame that marks a drag as started; dragend cancels it if it comes first. */
let dragFrame = 0

/** `swipes`: the row sits in a SwipeableRow, whose horizontal drag a mouse drag would fight. */
function useDragSource(id: string, swipes = false) {
  const coarse = useCoarse()
  const editable = useRoomLayout((s) => s.status === 'ready')
  const dragging = useRoomLayout((s) => s.dragging === id)
  if (coarse || swipes || !editable) return {}
  return {
    draggable: true,
    'data-dragging': dragging || undefined,
    onDragStart: (e: DragEvent) => {
      // Drop the link's own URL payload, or the composer would accept the
      // drop as text; and drag the row itself, not Chrome's URL chip.
      e.dataTransfer.clearData()
      e.dataTransfer.setData(ROOM_MIME, id)
      const r = e.currentTarget.getBoundingClientRect()
      e.dataTransfer.setDragImage(e.currentTarget, e.clientX - r.left, e.clientY - r.top)
      e.dataTransfer.effectAllowed = 'move'
      // The browser takes the drag image right after this handler returns; a
      // commit before that would fade the ghost and grow drop zones under the pointer.
      dragFrame = requestAnimationFrame(() => useRoomLayout.getState().setDragging(id))
    },
    onDragEnd: () => {
      cancelAnimationFrame(dragFrame)
      useTileDrop.setState({ id: null, side: null })
      useGroupDrop.setState({ key: null })
      useRoomLayout.getState().setDragging(null)
    },
  }
}

const endCategoryDrag = () => {
  cancelAnimationFrame(dragFrame)
  useCategoryDrop.setState({ key: null, side: null })
  useRoomLayout.getState().setDraggingCategory(null)
}

function useCategoryDragSource(id: string | null) {
  const coarse = useCoarse()
  const dragging = useRoomLayout((s) => id !== null && s.draggingCategory === id)
  if (coarse || id === null) return {}
  return {
    draggable: true,
    'data-dragging': dragging || undefined,
    onDragStart: (e: DragEvent) => {
      e.dataTransfer.clearData()
      e.dataTransfer.setData(CATEGORY_MIME, id)
      const r = e.currentTarget.getBoundingClientRect()
      e.dataTransfer.setDragImage(e.currentTarget, e.clientX - r.left, e.clientY - r.top)
      e.dataTransfer.effectAllowed = 'move'
      // Every group folds to its header while one moves, so the whole order fits on screen.
      dragFrame = requestAnimationFrame(() => useRoomLayout.getState().setDraggingCategory(id))
    },
    onDragEnd: endCategoryDrag,
  }
}

/** A room dropped anywhere on a group's items files it under that group. */
function groupDropProps(key: string, categoryId: string | null) {
  return {
    onDragOver: (e: DragEvent) => {
      if (!carriesRoom(e)) return
      e.preventDefault()
      e.dataTransfer.dropEffect = 'move'
      if (useGroupDrop.getState().key !== key) useGroupDrop.setState({ key })
    },
    onDrop: (e: DragEvent) => {
      const id = e.dataTransfer.getData(ROOM_MIME)
      if (!id) return
      e.preventDefault()
      useGroupDrop.setState({ key: null })
      // A dropped row often moves and unmounts, so its own dragend never fires.
      useRoomLayout.getState().setDragging(null)
      fileRoom(id, categoryId)
    },
  }
}

/** Drop target that lights while a room hovers it. */
function useDropTarget(onDrop: (e: DragEvent) => void) {
  const [over, setOver] = useState(false)
  return {
    over,
    props: {
      onDragOver: (e: DragEvent) => {
        if (!carriesRoom(e)) return
        e.preventDefault()
        e.stopPropagation()
        e.dataTransfer.dropEffect = 'move'
        if (!over) setOver(true)
        if (useGroupDrop.getState().key !== null) useGroupDrop.setState({ key: null })
      },
      onDragLeave: (e: DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false)
      },
      onDrop: (e: DragEvent) => {
        e.preventDefault()
        e.stopPropagation()
        setOver(false)
        useRoomLayout.getState().setDragging(null)
        onDrop(e)
      },
    },
  }
}

/* ── Tiles ──────────────────────────────────────────────────────────── */

/** A tile is a drop target too: a dragged room or tile lands before or after
 *  it, which pins the room there or moves the tile. */
function useTileTarget(id: string) {
  const coarse = useCoarse()
  const dragging = useRoomLayout((s) => s.dragging !== null)
  const side = useTileDrop((s) => (s.id === id ? s.side : null))
  if (coarse) return { side: null, props: {} }
  return {
    side: dragging ? side : null,
    props: {
      onDragOver: (e: DragEvent) => {
        if (!carriesRoom(e)) return
        e.preventDefault()
        e.stopPropagation()
        e.dataTransfer.dropEffect = 'move'
        const next = useRoomLayout.getState().dragging === id ? null : sideOf(e, 'x')
        if (useGroupDrop.getState().key !== null) useGroupDrop.setState({ key: null })
        const now = useTileDrop.getState()
        if (now.id !== id || now.side !== next) useTileDrop.setState({ id, side: next })
      },
      onDragLeave: (e: DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null) && useTileDrop.getState().id === id) useTileDrop.setState({ id: null, side: null })
      },
      onDrop: (e: DragEvent) => {
        e.preventDefault()
        e.stopPropagation()
        const moved = e.dataTransfer.getData(ROOM_MIME)
        const after = useTileDrop.getState().side === 'after' ? 1 : 0
        useTileDrop.setState({ id: null, side: null })
        useRoomLayout.getState().setDragging(null)
        if (moved && moved !== id) placeTile(moved, tileIds().filter((x) => x !== moved).indexOf(id) + after)
      },
    },
  }
}

/**
 * Picking DMs for a new group, on a room of the list. A Cmd click (Ctrl
 * elsewhere) adds or drops a DM, a Shift click adds the run from the last one,
 * and on touch a tap does it once a hold menu started picking. A plain click
 * opens the room and drops the picks. `menu` opens the room's menu for a
 * right-click or a hold; Shift+F10 or the menu key opens it too.
 */
function usePick(c: Conversation, active: boolean, pickable: boolean) {
  const coarse = useCoarse()
  const dm = pickable && c.kind === 'direct'
  const picked = usePicks((s) => dm && s.ids.includes(c.id))
  const menu = (x: number, y: number) => openRoomMenu(c.id, x, y, dm)
  return {
    picked,
    menu,
    props: {
      'data-picked': picked || undefined,
      onClick: (e: React.MouseEvent<HTMLAnchorElement>) => {
        const p = usePicks.getState()
        if (dm && ((isMac ? e.metaKey : e.ctrlKey) || e.shiftKey || (coarse && p.ids.length > 0))) {
          e.preventDefault()
          usePicks.setState(pickRoom(p, c.id, e.shiftKey, pickOrder))
          return
        }
        clearPicks()
        linkClick(e, { replace: active })
      },
      onKeyDown: (e: React.KeyboardEvent<HTMLAnchorElement>) => {
        if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return
        e.preventDefault()
        const at = anchorFrom(e.currentTarget)
        menu(at.x, at.y)
      },
    },
  }
}

/** A picked DM's face: a check, which a screen reader reads as "Selected". */
function PickedFace({ size }: { size: number }) {
  const t = useT()
  return (
    <span className="nx-room-glyph nx-room-glyph--picked" role="img" aria-label={t('chats.picked')} style={{ width: size, height: size }}>
      <ICheck />
    </span>
  )
}

/** A room's face, which says what the room is to a pointer that rests on it
 *  and to a screen reader. */
function KindFace({ c, kind, size }: { c: Conversation; kind: ListedKind | null; size: number }) {
  const t = useT()
  const label = kind ? kindLabel(t, c, kind) : ''
  const tip = useTooltip(label)
  if (!kind) return <RoomGlyph c={c} size={size} />
  // The empty title keeps a tile's own title from covering the tooltip.
  return <span className="nx-room-face" role="img" aria-label={label} title="" {...tip}><RoomGlyph c={c} size={size} /></span>
}

function KindSign({ c }: { c: Conversation }) {
  const sign = KIND_SIGN[c.kind]
  return sign ? <span className="nx-room-sign" aria-hidden>{sign}</span> : null
}

const RoomTile = memo(function RoomTile({ c, active }: { c: Conversation; active: boolean }) {
  const coarse = useCoarse()
  const pick = usePick(c, active, true)
  const hold = useHold(pick.menu)
  const drag = useDragSource(c.id)
  const target = useTileTarget(c.id)
  const unread = c.unread ?? 0
  const muted = isMuted(c)
  const kind = useParticipants((s) => listedKind(c, s.byId))
  return (
    <a
      href={href({ section: 'chats', id: c.id })}
      {...pick.props}
      className="nx-tile"
      title={c.title}
      data-haptic
      aria-current={active ? 'page' : undefined}
      data-drop-side={target.side ?? undefined}
      {...hold}
      {...drag}
      {...target.props}
      onPointerEnter={() => prefetch(c.id)}
      onTouchStart={(e) => { prefetch(c.id); hold.onTouchStart(e) }}
    >
      <span className="nx-tile__face">
        {pick.picked ? <PickedFace size={coarse ? 44 : 40} /> : <KindFace c={c} kind={kind} size={coarse ? 44 : 40} />}
        <UnreadMark unread={unread} alerts={alertsIn(c)} asks={asksOf([c])} tone={muted ? 'muted' : undefined} className="nx-tile__badge" />
      </span>
      <span className="nx-tile__name"><KindSign c={c} />{c.title}</span>
    </a>
  )
})

/** A room or tile dropped on the tile row itself (not on one tile) goes to the end. */
function dropOnTiles(e: DragEvent): void {
  const id = e.dataTransfer.getData(ROOM_MIME)
  if (id) placeTile(id, tileIds().filter((x) => x !== id).length)
}

/** How many tiles fit on a line, from the grid's computed tracks. Measured
 *  when the row resizes, never during a drag. */
function useGridColumns(ref: RefObject<HTMLElement>): number {
  const [cols, setCols] = useState(4)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const ro = new ResizeObserver(() => setCols(Math.max(1, getComputedStyle(el).gridTemplateColumns.split(' ').length)))
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])
  return cols
}

/** Pinned rooms wrap onto new lines as they grow. While a room is dragged, a
 *  Pin slot shows in the last line's free space; a full line leaves the
 *  floating zone above the list to take the drop instead. */
function TileRow({ rooms, activeId, onSlot }: { rooms: Conversation[]; activeId: string | null; onSlot: (free: boolean) => void }) {
  const t = useT()
  const ref = useRef<HTMLElement>(null)
  const cols = useGridColumns(ref)
  const dragging = useRoomLayout((s) => s.dragging !== null)
  const drop = useDropTarget(dropOnTiles)
  const free = rooms.length % cols !== 0
  useEffect(() => { onSlot(free) }, [free, onSlot])
  return (
    <section ref={ref} className="nx-tiles" aria-label={t('convo.pinned')} data-drop={drop.over || undefined} {...drop.props}>
      {rooms.map((c) => <RoomTile key={c.id} c={c} active={c.id === activeId} />)}
      {dragging && free && (
        <span className="nx-tile nx-tile--slot" aria-hidden="true">
          <span className="nx-tile__face"><IPin /></span>
          <span className="nx-tile__name">{t('chats.pinSlot')}</span>
        </span>
      )}
    </section>
  )
}

/** The pin target that floats over the top of the list while a room is
 *  dragged and no tile slot can take it. It overlays the list, so no row moves. */
function PinDropZone() {
  const t = useT()
  const drop = useDropTarget(dropOnTiles)
  return (
    <div className="nx-pin-drop">
      <div className="nx-pin-drop__zone" data-drop={drop.over || undefined} {...drop.props}>{t('chats.dropToPin')}</div>
    </div>
  )
}

/* ── Rows ───────────────────────────────────────────────────────────── */

function MutedMark({ until }: { until: string | null | undefined }) {
  const t = useT()
  const locale = useLocale()
  const label = until ? t('convo.mutedUntil', { when: dateTime(until, locale) }) : t('convo.muted')
  const tip = useTooltip(label)
  return <span className="nx-room__muted" role="img" aria-label={label} {...tip}><IBellOff /></span>
}

/** Who is typing in the room, as names: never the viewer, unknown ids
 *  dropped, a blank name read as "An agent" or "Someone". */
function useTypingNames(roomId: string): string[] {
  const t = useT()
  const me = useMe()
  const ids = useMessages((s) => s.typing[roomId])
  return useParticipants(useShallow((s) => (ids ?? [])
    .filter((id) => id !== me)
    .flatMap((id) => {
      const p = s.byId[id]
      return p ? [nameOf(t, p)] : []
    })))
}

/** A participant's name, a blank one read as "An agent" or "Someone". */
export function nameOf(t: Translate, p: Participant): string {
  return p.name?.trim() || (p.kind === 'agent' ? t('mclist.fallbackAgent') : t('mclist.fallbackSomeone'))
}

export function typingLine(t: Translate, names: string[]): string {
  if (names.length === 1) return t('convo.typingOne', { name: names[0] })
  if (names.length === 2) return t('convo.typingTwo', { a: names[0], b: names[1] })
  return t('convo.typingMore', { a: names[0], n: names.length - 1 })
}

/** `pickable`: a row of the chat list itself, where DMs are picked for a group. */
export const RoomRow = memo(function RoomRow({ c, active, swipes = false, pickable = false }: {
  c: Conversation
  active: boolean
  swipes?: boolean
  pickable?: boolean
}) {
  const t = useT()
  const locale = useLocale()
  const coarse = useCoarse()
  const typing = useTypingNames(c.id)
  // A phone's list passes no `active`, since it lies under the room it opened. A split screen shows both.
  const open = useRoomOpen(c.id)
  const beside = useSplitScreen() && open
  const pulledBy = useParticipants((s) => (c.pulledBy?.agentId ? s.byId[c.pulledBy.agentId]?.name ?? c.pulledBy.agentId : null))
  const pick = usePick(c, active, pickable)
  const hold = useHold(pick.menu)
  const drag = useDragSource(c.id, swipes)
  const muted = isMuted(c)
  const unread = c.unread ?? 0
  const fresh = c.tag === 'fresh-pulled'
  const kind = useParticipants((s) => listedKind(c, s.byId))
  return (
    <a
      href={href({ section: 'chats', id: c.id })}
      {...pick.props}
      className="nx-room"
      aria-current={active || beside ? 'page' : undefined}
      data-haptic
      data-unread={unread > 0 && !muted ? '' : undefined}
      {...hold}
      {...drag}
      onPointerEnter={() => prefetch(c.id)}
      onTouchStart={(e) => { prefetch(c.id); hold.onTouchStart(e) }}
    >
      {pick.picked ? <PickedFace size={coarse ? 44 : 36} /> : <KindFace c={c} kind={kind} size={coarse ? 44 : 36} />}
      <span className="nx-room__main">
        <span className="nx-room__top">
          <span className="nx-room__title"><KindSign c={c} />{c.title}</span>
          {muted && <MutedMark until={c.mutedUntil} />}
          {kind === 'human' && <span className="nx-chip nx-room__tag">{t('convo.teammateTag')}</span>}
          {fresh && <span className="nx-chip nx-room__tag" data-fresh>{pulledBy ? t('chats.freshPulledBy', { name: pulledBy }) : t('chats.fresh')}</span>}
          <span className="nx-room__time nx-mono">{listStamp(c.lastAtIso, locale)}</span>
        </span>
        <span className="nx-room__bottom">
          {typing.length > 0
            ? <span className="nx-room__preview nx-shimmer">{typingLine(t, typing)}</span>
            : <span className="nx-room__preview">{c.preview ? <PreviewText body={c.preview} emojiSize={13} /> : t('chats.noMessages')}</span>}
          <UnreadMark unread={unread} alerts={alertsIn(c)} asks={asksOf([c])} tone={muted ? 'muted' : fresh ? 'fresh' : undefined} />
        </span>
      </span>
    </a>
  )
})

/** iOS Mail-style actions behind a phone row: the few a thumb reaches for most. */
function swipeActions(c: Conversation, t: Translate): SwipeAction[] {
  const muted = isMuted(c)
  return [
    ...((c.unread ?? 0) > 0 ? [{ label: t('mclist.swipeRead'), background: 'var(--primary)', onClick: () => markRead([c.id]) }] : []),
    {
      label: muted ? t('mclist.swipeUnmute') : t('mclist.swipeMute'),
      background: 'var(--muted-foreground)',
      onClick: () => act(() => api.setMute(c.id, !muted, null)),
    },
    { label: c.pinned ? t('mclist.swipeUnpin') : t('mclist.swipePin'), background: 'var(--warn)', color: '#000', onClick: () => setPinned(c.id, !c.pinned) },
    ...(c.kind === 'group'
      ? [{ label: t('mclist.swipeLeave'), background: 'var(--destructive)', onClick: () => openDialog('leave', { room: c.id }) }]
      : []),
  ]
}

const PhoneRow = memo(function PhoneRow({ c }: { c: Conversation }) {
  const t = useT()
  // data-swipes: a swipe to the left that starts here shows these actions, not
  // the recent rooms panel (chat/recent.ts).
  return (
    <div data-swipes>
      <SwipeableRow actions={swipeActions(c, t)}>
        <RoomRow c={c} active={false} swipes pickable />
      </SwipeableRow>
    </div>
  )
})

/* ── Groups ─────────────────────────────────────────────────────────── */

/** A header is where a dragged category lands: before or after it, or, on
 *  Other's header, at the end of the categories (Other always stays last). */
function useCategoryTarget(g: RoomGroup) {
  const side = useCategoryDrop((s) => (s.key === g.key ? s.side : null))
  const accepts = g.category ? !g.category.hidden : g.key === OTHER_GROUP
  if (!accepts) return { side: null, props: {} }
  return {
    side,
    props: {
      onDragOver: (e: DragEvent) => {
        if (!carriesCategory(e)) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        const next = !g.category ? 'before' : useRoomLayout.getState().draggingCategory === g.key ? null : sideOf(e, 'y')
        const now = useCategoryDrop.getState()
        if (now.key !== g.key || now.side !== next) useCategoryDrop.setState({ key: g.key, side: next })
      },
      onDragLeave: (e: DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null) && useCategoryDrop.getState().key === g.key) useCategoryDrop.setState({ key: null, side: null })
      },
      onDrop: (e: DragEvent) => {
        const id = e.dataTransfer.getData(CATEGORY_MIME)
        if (!id) return
        e.preventDefault()
        const after = useCategoryDrop.getState().side === 'after' ? 1 : 0
        endCategoryDrag()
        if (id === g.key) return
        const rest = useRoomLayout.getState().categories.filter((c) => !c.hidden && c.id !== id)
        moveCategoryTo(id, g.category ? rest.findIndex((c) => c.id === g.key) + after : rest.length)
      },
    },
  }
}

function GroupHead({ g, collapsed, unread, alerts }: { g: RoomGroup; collapsed: boolean; unread: number; alerts: number }) {
  const t = useT()
  const hold = useHold((x, y) => openListMenu({ group: g.key, reading: readPlan(g.rooms) }, x, y))
  const drag = useCategoryDragSource(g.category && !g.category.hidden ? g.category.id : null)
  const target = useCategoryTarget(g)
  return (
    <h2 className="nx-group__head" data-drop-side={target.side ?? undefined} {...target.props}>
      <button
        type="button"
        className="nx-group__toggle"
        aria-expanded={!collapsed}
        data-collapsed={collapsed || undefined}
        onClick={() => useRoomLayout.getState().toggleCollapsed(g.key)}
        {...hold}
        {...drag}
      >
        <IChevronDown className="nx-group__chev" />
        <span className="nx-group__label">{g.category?.name ?? t('chats.other')}</span>
        {g.category?.hidden && <IEyeOff className="nx-group__hidden" />}
        {collapsed && <UnreadMark unread={unread} alerts={alerts} asks={asksOf(g.rooms)} />}
      </button>
    </h2>
  )
}

/** Dropping a room here asks for a name and files the room under it. */
function NewCategoryDrop() {
  const t = useT()
  const drop = useDropTarget((e) => {
    const id = e.dataTransfer.getData(ROOM_MIME)
    if (id) openDialog('newCategory', { room: id })
  })
  return (
    <div className="nx-group-new" data-drop={drop.over || undefined} {...drop.props}>
      <IPlus />{t('chats.dropNewCategory')}
    </div>
  )
}

function LoadRetry() {
  const t = useT()
  const [busy, setBusy] = useState(false)
  return (
    <button
      type="button"
      className="nx-group-error"
      disabled={busy}
      aria-busy={busy || undefined}
      onClick={() => {
        setBusy(true)
        void useRoomLayout.getState().load().finally(() => setBusy(false))
      }}
    >
      {busy && <Spinner />}{t('chats.layoutError')}
    </button>
  )
}

/* ── The list ───────────────────────────────────────────────────────── */

type Item =
  | { kind: 'skel'; key: string }
  | { kind: 'retry'; key: string }
  | { kind: 'tiles'; key: string; rooms: Conversation[] }
  | { kind: 'head'; key: string; group: RoomGroup; collapsed: boolean; unread: number; alerts: number }
  | { kind: 'room'; key: string; c: Conversation; group: RoomGroup | null }
  | { kind: 'groupEmpty'; key: string; group: RoomGroup }
  | { kind: 'newCategory'; key: string }
  | { kind: 'hidden'; key: string; count: number; unread: number; alerts: number; asks: string[] }
  | { kind: 'empty'; key: string; text: MessageKey }

/** One item of the list; a room's group lights while a room is dragged over it. */
function ItemFrame({ group, children }: { group: RoomGroup | null; children: ReactNode }) {
  const over = useGroupDrop((s) => group !== null && s.key === group.key)
  const lit = useRoomLayout((s) => s.dragging !== null) && over
  if (!group) return <div className="nx-item">{children}</div>
  return (
    <div className="nx-item" data-drop={lit || undefined} {...groupDropProps(group.key, group.category?.id ?? null)}>
      {children}
    </div>
  )
}

function HiddenRow({ count, unread, alerts, asks, open, onToggle }: { count: number; unread: number; alerts: number; asks: string[]; open: boolean; onToggle: () => void }) {
  const t = useT()
  return (
    <button type="button" className="nx-hidden-row" aria-expanded={open} onClick={onToggle}>
      <IEyeOff />
      <span className="nx-hidden-row__label">{t('chats.hiddenCount', { n: count })}</span>
      <UnreadMark unread={unread} alerts={alerts} asks={asks} tone="muted" />
      <IChevronDown className="nx-hidden-row__chev" />
    </button>
  )
}

const KIND = { agent: { kind: 'agent' }, human: { kind: 'human' } } as const
const kindOf = (k: 'agent' | 'human') => KIND[k]

function useItems(filter: ListFilter, hiddenOpen: boolean): Item[] {
  const list = useListedRooms()
  const loaded = useConversations((s) => s.loaded)
  // Kinds only: presence changes many times a minute and must not rebuild the list.
  const byId = useParticipants(useShallow((s) => Object.fromEntries(Object.values(s.byId).map((p) => [p.id, kindOf(p.kind)]))))
  const layout = useRoomLayout(useShallow((s) => ({ status: s.status, categories: s.categories, roomCategory: s.roomCategory, collapsed: s.collapsed, pinOrder: s.pinOrder })))
  const dragging = useRoomLayout((s) => s.dragging !== null)
  const draggingCategory = useRoomLayout((s) => s.draggingCategory !== null)
  return useMemo(() => {
    if (!loaded || layout.status === 'idle') return Array.from({ length: 6 }, (_, i) => ({ kind: 'skel' as const, key: `skel-${i}` }))
    if (filter !== 'all') {
      const rooms = list.filter((c) => matchesFilter(c, filter, byId))
      if (rooms.length === 0) return [{ kind: 'empty', key: 'empty', text: 'chats.filterEmpty' }]
      return rooms.map((c) => ({ kind: 'room', key: c.id, c, group: null }))
    }
    const { pinned, groups, hidden } = buildSections(list.filter((c) => matchesFilter(c, 'all', byId)), layout)
    const out: Item[] = []
    if (layout.status === 'error') out.push({ kind: 'retry', key: 'retry' })
    if (pinned.length === 0 && groups.every((g) => g.rooms.length === 0) && layout.categories.length === 0) {
      out.push({ kind: 'empty', key: 'empty', text: 'chats.empty' })
      return out
    }
    if (pinned.length > 0) out.push({ kind: 'tiles', key: 'tiles', rooms: pinned })
    const pushGroup = (g: RoomGroup) => {
      // While a category header is dragged every group folds, so the whole order fits on screen.
      const collapsed = g.headed && (draggingCategory || layout.collapsed.includes(g.key))
      if (g.headed) out.push({ kind: 'head', key: `head-${g.key}`, group: g, collapsed, unread: unreadOf(g.rooms), alerts: alertsOf(g.rooms) })
      if (collapsed) return
      for (const c of g.rooms) out.push({ kind: 'room', key: c.id, c, group: g })
      if (g.rooms.length === 0) out.push({ kind: 'groupEmpty', key: `empty-${g.key}`, group: g })
    }
    // An empty Other only shows up as a drop target while dragging.
    for (const g of groups) if (g.rooms.length > 0 || g.category || (dragging && g.key === OTHER_GROUP)) pushGroup(g)
    if (dragging) out.push({ kind: 'newCategory', key: 'new-category' })
    if (hidden.length > 0) {
      out.push({ kind: 'hidden', key: 'hidden', count: hidden.length, unread: hidden.reduce((n, g) => n + unreadOf(g.rooms), 0), alerts: hidden.reduce((n, g) => n + alertsOf(g.rooms), 0), asks: hidden.flatMap((g) => asksOf(g.rooms)) })
      if (hiddenOpen) for (const g of hidden) pushGroup(g)
    }
    return out
  }, [list, loaded, byId, layout, dragging, draggingCategory, filter, hiddenOpen])
}

/** Keeps the picks to the DMs the list shows, tiles first, in its order, and
 *  drops them when the URL moves (a room, a panel or a section opens), so no
 *  pick outlives the list on screen. While any are picked, Android's Back
 *  drops them first, and so does Escape when focus is in the list or nowhere,
 *  unless a menu, a dialog or the palette is up. */
function usePickLife(items: Item[], picking: boolean): void {
  const route = useRoute()
  useEffect(() => { clearPicks() }, [route])
  const order = useMemo(() => items
    .flatMap((i) => (i.kind === 'tiles' ? i.rooms : i.kind === 'room' ? [i.c] : []))
    .filter((c) => c.kind === 'direct')
    .map((c) => c.id), [items])
  useEffect(() => {
    pickOrder = order
    const now = usePicks.getState()
    const kept = prunePicks(now, order)
    if (kept !== now) usePicks.setState(kept)
  }, [order])
  useEffect(() => {
    if (!picking) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented || document.querySelector('.nx-layer')) return
      const at = document.activeElement
      if (at && at !== document.body && !at.closest('.nx-sidebar')) return
      e.preventDefault()
      clearPicks()
    }
    // Capture, so the room panel's Escape sees it handled and stays open.
    window.addEventListener('keydown', onKey, true)
    const releaseBack = claimHardwareBack(() => {
      clearPicks()
      return true
    })
    return () => {
      window.removeEventListener('keydown', onKey, true)
      releaseBack()
    }
  }, [picking])
}

function RoomList({ filter, phone, top, activeId, onBackgroundMenu }: {
  filter: ListFilter
  phone: boolean
  /** What the phone shows above the rows, scrolling away under the floating header. */
  top?: ReactNode
  activeId: string | null
  onBackgroundMenu?: (x: number, y: number) => void
}) {
  const t = useT()
  const coarse = useCoarse()
  const [hiddenOpen, setHiddenOpen] = useState(false)
  const items = useItems(filter, hiddenOpen)
  const dragging = useRoomLayout((s) => s.dragging !== null)
  const [atTop, setAtTop] = useState(true)
  const [slotFree, setSlotFree] = useState(false)
  const [scroller, setScroller] = useState<HTMLElement | null>(null)
  const hasTiles = items.some((i) => i.kind === 'tiles')
  const picks = usePicks((s) => s.ids.length)
  usePickLife(items, picks > 0)
  const render = (_: number, item: Item) => {
    switch (item.kind) {
      case 'skel':
        return (
          <div className="nx-room nx-room--skel" aria-hidden>
            <span className="nx-skel" style={{ width: 36, height: 36, borderRadius: 999 }} />
            <span className="nx-room__main">
              <span className="nx-skel" style={{ width: '60%', height: 12 }} />
              <span className="nx-skel" style={{ width: '85%', height: 10 }} />
            </span>
          </div>
        )
      case 'retry': return <LoadRetry />
      case 'tiles': return <TileRow rooms={item.rooms} activeId={activeId} onSlot={setSlotFree} />
      case 'head': return <ItemFrame group={item.group}><GroupHead g={item.group} collapsed={item.collapsed} unread={item.unread} alerts={item.alerts} /></ItemFrame>
      case 'room':
        return (
          <ItemFrame group={item.group}>
            {phone ? <PhoneRow c={item.c} /> : <RoomRow c={item.c} active={item.c.id === activeId} pickable />}
          </ItemFrame>
        )
      case 'groupEmpty':
        return <ItemFrame group={item.group}><div className="nx-group__empty">{t(coarse ? 'chats.holdToMove' : 'chats.dragHere')}</div></ItemFrame>
      case 'newCategory': return <NewCategoryDrop />
      case 'hidden': return <HiddenRow count={item.count} unread={item.unread} alerts={item.alerts} asks={item.asks} open={hiddenOpen} onToggle={() => setHiddenOpen((v) => !v)} />
      case 'empty': return <div className="nx-empty">{t(item.text)}</div>
    }
  }
  const busy = items[0]?.kind === 'skel'
  const common = {
    data: items,
    computeItemKey: (_: number, item: Item) => item.key,
    // Virtuoso's viewport is absolutely placed and ignores the scroller's
    // padding, so each item carries the list's side padding itself.
    itemContent: (i: number, item: Item) => <div className="nx-sidebar__item">{render(i, item)}</div>,
    defaultItemHeight: 52,
    increaseViewportBy: { top: 400, bottom: 400 },
    atTopStateChange: setAtTop,
  }
  return (
    <div
      className="nx-sidebar__body"
      aria-busy={busy || undefined}
      onContextMenu={(e) => {
        if (e.defaultPrevented || !onBackgroundMenu) return
        e.preventDefault()
        onBackgroundMenu(e.clientX, e.clientY)
      }}
      // A click a row did not take, on a header or the space between rows, drops the picks.
      onClick={(e) => { if (!e.defaultPrevented) clearPicks() }}
    >
      <span className="nx-sr" role="status">{picks > 0 ? t('chats.pickedCount', { n: picks }) : ''}</span>
      {phone ? (
        <PullToRefresh onRefresh={reload} onScrollerReady={setScroller}>
          {top}
          {scroller &&<Virtuoso {...common} customScrollParent={scroller} components={{ Footer: DockSpace }} />}
        </PullToRefresh>
      ) : (
        <Virtuoso {...common} className="nx-sidebar__scroll nx-scroll" components={{ Footer: ListFoot }} />
      )}
      {dragging && (!hasTiles || !atTop || !slotFree) && <PinDropZone />}
    </div>
  )
}

const ListFoot = () => <div className="nx-sidebar__foot" />
/** The phone's last rows scroll clear of the floating tab bar (TabBar.tsx). */
const DockSpace = () => <div className="nx-sidebar__dock" />

/* ── Header ─────────────────────────────────────────────────────────── */

function filterLabel(f: ListFilter, t: Translate, projects: ApiProject[]): string {
  if (f.startsWith('project:')) return projects.find((p) => `project:${p.id}` === f)?.name ?? ''
  return t(FILTER_LABEL[f as StaticFilter])
}

/** Projects with rooms, for the View menu; fetched again when rooms come or go. */
function useProjects(): ApiProject[] {
  const count = useConversations((s) => s.list.length)
  const [projects, setProjects] = useState<ApiProject[]>([])
  useEffect(() => {
    let live = true
    api.listProjects()
      .then((list) => { if (live) setProjects(list.filter((p) => p.status === 'active' && p.conversationCount > 0)) })
      .catch((e) => console.warn('[chat] projects load failed', e))
    return () => { live = false }
  }, [count])
  return projects
}

/** The active View filter, removable in one tap. */
function FilterChip({ filter, setFilter, projects }: { filter: ListFilter; setFilter: (f: ListFilter) => void; projects: ApiProject[] }) {
  const t = useT()
  if (filter === 'all') return null
  const name = filterLabel(filter, t, projects)
  return (
    <div className="nx-sidebar__filter">
      <button type="button" className="nx-filter-chip" aria-label={t('chats.clearFilter', { name })} onClick={() => setFilter('all')}>
        {name}
        <IX />
      </button>
    </div>
  )
}

function Header({ phone, filter, setFilter, projects, add }: {
  phone: boolean
  filter: ListFilter
  setFilter: (f: ListFilter) => void
  projects: ApiProject[]
  /** The + menu, which a right-click on the list's background opens too. */
  add: ReturnType<typeof useMenu>
}) {
  const t = useT()
  const view = useMenu()
  const rooms = useListedRooms()
  const unread = useMemo(() => unreadOf(rooms), [rooms])
  const admin = useAdmin()
  const canManageAgents = useCanManageAgents()
  const viewEntry = (f: ListFilter, label: string, icon?: ReactNode, count?: number): MenuEntry => ({
    key: f,
    label,
    icon,
    detail: (count || filter === f) ? <>{count ? <span className="nx-mono">{unreadBadge(count)}</span> : null}{filter === f && <ICheck />}</> : undefined,
    onSelect: () => setFilter(f),
  })
  return (
    <>
      <header className="nx-sidebar__head">
        {phone && <MeAvatar />}
        <IconButton label={t('chats.view')} tipPlace="below" ring active={filter !== 'all'} aria-haspopup="menu" onClick={(e) => view.toggleFrom(e.currentTarget, 'end')}>
          <IListFilter />
        </IconButton>
        <IconButton label={t('chats.search')} shortcut={phone ? undefined : `${MOD}K`} tipPlace="below" ring onClick={() => openPalette()}>
          <ISearch />
        </IconButton>
        <IconButton label={t('chats.new')} tipPlace="below" ring aria-haspopup="menu" onClick={(e) => add.toggleFrom(e.currentTarget, 'end')}>
          <IPlus />
        </IconButton>
      </header>
      {!phone && <FilterChip filter={filter} setFilter={setFilter} projects={projects} />}
      <Menu
        open={view.open}
        anchor={view.anchor}
        onClose={view.close}
        entries={[
          { label: t('chats.view') },
          ...STATIC_FILTERS.map((f) => viewEntry(f, t(FILTER_LABEL[f]), undefined, f === 'unread' ? unread : undefined)),
          ...(projects.length > 0 ? ['sep' as const, { label: t('chats.projects') }] : []),
          ...projects.map((p) => viewEntry(`project:${p.id}`, p.name, <span className="nx-dot" style={{ background: p.color ?? 'var(--muted-foreground)' }} />)),
        ]}
      />
      <Menu
        open={add.open}
        anchor={add.anchor}
        onClose={add.close}
        entries={[
          { key: 'mail', label: t('chats.newEmail'), icon: <IMail />, onSelect: () => useApp.getState().openComposeNew() },
          ...(canManageAgents ? [
            { key: 'agent', label: t('chats.hireAgent'), icon: <IAgents />, onSelect: () => openDialog('hireAgent', null) },
          ] : []),
          ...(admin ? [
            { key: 'invite', label: t('chats.invite'), icon: <IPlus />, onSelect: () => openDialog('invite', null) },
          ] : []),
        ]}
      />
    </>
  )
}

/** Warm the message cache for the top rooms while the phone is idle, so the
 *  first open slides in over messages already loaded. */
function usePrefetchTop(enabled: boolean): void {
  const count = useConversations((s) => s.list.length)
  useEffect(() => {
    if (!enabled || count === 0) return
    const ids = useConversations.getState().list.slice(0, 12).map((c) => c.id)
    let cancelled = false
    let handle = 0
    const w = window as Window & {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number
      cancelIdleCallback?: (h: number) => void
    }
    // Safari has no requestIdleCallback.
    const schedule = (cb: () => void) => (w.requestIdleCallback ? w.requestIdleCallback(cb, { timeout: 1500 }) : window.setTimeout(cb, 200))
    const step = () => {
      const id = ids.shift()
      if (cancelled || !id) return
      prefetch(id)
      handle = schedule(step)
    }
    handle = schedule(step)
    return () => {
      cancelled = true
      if (w.cancelIdleCallback) w.cancelIdleCallback(handle)
      else window.clearTimeout(handle)
    }
  }, [enabled, count])
}

export function Sidebar({ phone = false, onResizeStart }: { phone?: boolean; onResizeStart?: (e: React.MouseEvent) => void }) {
  const t = useT()
  const route = useRoute()
  const add = useMenu()
  const coarse = useCoarse()
  const epoch = useAuth((s) => s.contextEpoch)
  const projects = useProjects()
  const [filter, setFilter] = useState<ListFilter>('all')
  usePrefetchTop(phone)
  // A project filter means nothing in the next workspace.
  useEffect(() => { setFilter('all') }, [epoch])
  // The layout is per person and edited from every device, so it is fetched
  // again whenever the app comes back to the foreground, and per workspace.
  useEffect(() => {
    const load = () => void useRoomLayout.getState().load()
    load()
    const onVisible = () => { if (document.visibilityState === 'visible') load() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('focus', load)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('focus', load)
    }
  }, [epoch])
  const activeId = route.section === 'chats' ? route.id : null
  return (
    <aside className="nx-sidebar" data-phone={phone || undefined} aria-label={t('nav.chats')}>
      <Header phone={phone} filter={filter} setFilter={setFilter} projects={projects} add={add} />
      <RoomList
        filter={filter}
        phone={phone}
        top={phone && (
          <>
            <div className="nx-sidebar__clear" />
            <FilterChip filter={filter} setFilter={setFilter} projects={projects} />
          </>
        )}
        activeId={activeId}
        // Rows, tiles and headers open their own menus and mark the event handled.
        onBackgroundMenu={coarse ? undefined : (x, y) => add.openAt({ x, y })}
      />
      <ListMenu phone={phone} />
      {onResizeStart && <ResizeHandle onMouseDown={onResizeStart} />}
    </aside>
  )
}
