/**
 * ⌘K search, from anywhere in the app. Empty, it offers the rooms this device
 * opened last (chat/recentStore.ts), then the rest. Rooms and people the
 * client already has match on every keystroke, so the list never waits on the
 * network; the server's search (people, rooms, groups and message bodies)
 * fills in once the query has rested for 300ms. The phone opens it from the
 * chat list.
 */
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { api, type ApiSearchResults } from '@/api/client'
import { isImeComposing } from '@/lib/keyboard'
import { useLocale, useT } from '@/lib/i18n'
import { useApp } from '@/stores/app'
import { useMe } from '@/stores/auth'
import { useConversations } from '@/stores/conversations'
import { useParticipants } from '@/stores/participants'
import type { Conversation, Participant } from '@/types'
import { dateTime } from '../format'
import { href, navigate, useRoute } from '../router'
import { Avatar } from '../ui/Avatar'
import { ISearch } from '../ui/icons'
import { Kbd, MOD, Portal, Spinner, T_FAST, useCoarse } from '../ui/primitives'
import { recentFirst } from './recent'
import { useRecentRooms } from './recentStore'
import { RoomGlyph } from './RoomGlyph'
import { useListedRooms } from './Sidebar'

type Section = 'recent' | 'people' | 'rooms' | 'groups' | 'messages'
const SECTION_LABEL = {
  recent: 'palette.recent',
  people: 'convo.searchPeople',
  rooms: 'convo.searchRooms',
  groups: 'convo.searchGroups',
  messages: 'convo.searchMessages',
} as const
interface Item { key: string; section: Section; icon: ReactNode; title: ReactNode; sub?: ReactNode; run: () => void | Promise<void> }

/** A dialog on screen keeps the keyboard: the palette would take its focus
 *  and could navigate away while the dialog waits on a request. */
const dialogOpen = () => document.querySelector('.nx-dialog-layer') !== null

/** Mentions and markdown sigils read as noise in a one-line snippet. */
function plainSnippet(s: string): string {
  return s
    .replace(/\[@([^\]]+)\]/g, '@$1')
    .replace(/\*\*/g, '')
    .replace(/`([^`]+)`/g, '$1')
}

/** Every case-insensitive occurrence of `needle` in `text`, marked. */
function highlight(text: string, needle: string): ReactNode {
  if (!needle) return text
  const lower = text.toLowerCase()
  const n = needle.toLowerCase()
  const out: ReactNode[] = []
  let i = 0
  while (i < text.length) {
    const j = lower.indexOf(n, i)
    if (j < 0) { out.push(text.slice(i)); break }
    if (j > i) out.push(text.slice(i, j))
    out.push(<mark key={j} className="nx-mark">{text.slice(j, j + n.length)}</mark>)
    i = j + n.length
  }
  return out
}

/** A search hit for someone the roster does not have yet still gets a face. */
const asParticipant = (p: ApiSearchResults['participants'][number]): Participant => ({
  id: p.id, kind: p.kind, name: p.name, role: p.role ?? undefined, initial: p.initial,
  avatarBg: p.avatarBg, avatarUrl: p.avatarUrl, status: p.status,
})

export function Palette() {
  const t = useT()
  const locale = useLocale()
  const coarse = useCoarse()
  const me = useMe()
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<'all' | 'people'>('all')
  const [q, setQ] = useState('')
  const [hi, setHi] = useState(0)
  const [remote, setRemote] = useState<{ q: string; r: ApiSearchResults } | null>(null)
  const [searching, setSearching] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [failed, setFailed] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  // Without 1:1 rooms whose other member has left; a server hit in one is dropped too.
  const rooms = useListedRooms()
  const recent = useRecentRooms((s) => s.ids)
  const current = useRoute().id
  const byId = useParticipants((s) => s.byId)
  const query = q.trim()

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        if (dialogOpen()) return
        setMode('all')
        setOpen((v) => !v)
      }
    }
    const onOpen = (e: Event) => {
      if (dialogOpen()) return
      setMode((e as CustomEvent<'all' | 'people'>).detail ?? 'all')
      setOpen(true)
    }
    window.addEventListener('keydown', onKey)
    window.addEventListener('nx:palette', onOpen)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('nx:palette', onOpen)
    }
  }, [])

  useEffect(() => {
    if (!open) { setQ(''); setRemote(null); setHi(0); setBusy(null); setFailed(false); return }
    requestAnimationFrame(() => inputRef.current?.focus())
  }, [open])

  // The server's search, debounced and cancelled when the query moves on: each
  // one holds a database connection for as long as the message bucket runs.
  useEffect(() => {
    if (!open || mode !== 'all' || !query) { setSearching(false); return }
    const ctrl = new AbortController()
    setSearching(true)
    const timer = window.setTimeout(() => {
      api.search(query, ctrl.signal)
        .then((r) => setRemote({ q: query, r }))
        .catch((e) => { if ((e as { name?: string })?.name !== 'AbortError') console.warn('[palette] search failed', e) })
        .finally(() => { if (!ctrl.signal.aborted) setSearching(false) })
    }, 300)
    return () => { ctrl.abort(); window.clearTimeout(timer) }
  }, [query, open, mode])

  const close = () => setOpen(false)

  /** A person's 1:1 room, created on first use. */
  const openDirect = async (id: string) => {
    setBusy(id)
    setFailed(false)
    try {
      const { id: roomId } = await api.openDirect(id)
      await useConversations.getState().reload()
      navigate(href({ section: 'chats', id: roomId }))
      close()
    } catch (e) {
      console.warn('[palette] open direct failed', e)
      setFailed(true)
    } finally {
      setBusy(null)
    }
  }

  const items = useMemo<Item[]>(() => {
    const needle = query.toLowerCase()
    const server = remote && remote.q === query ? remote.r : null
    const out: Item[] = []
    const listed = new Map(rooms.map((c) => [c.id, c]))
    const hidden = new Set(useConversations.getState().list.filter((c) => !listed.has(c.id)).map((c) => c.id))
    if (mode === 'all' && !query) {
      for (const c of recentFirst(recent, rooms, current).slice(0, 6)) {
        out.push({
          key: `c-${c.id}`,
          section: 'recent',
          icon: <RoomGlyph c={c} size={28} />,
          title: c.title,
          sub: c.preview || undefined,
          run: () => navigate(href({ section: 'chats', id: c.id })),
        })
      }
    }
    const person = (p: Participant): Item => ({
      key: `p-${p.id}`,
      section: 'people',
      icon: <Avatar p={p} size={28} presence />,
      title: highlight(p.name, query),
      sub: p.role || (p.kind === 'agent' ? t('convo.roleAgent') : t('convo.roleHuman')),
      run: () => openDirect(p.id),
    })
    if (mode === 'people' || query) {
      const people = Object.values(byId)
        .filter((p) => p.id !== me && !p.departedAt && (!needle || p.name.toLowerCase().includes(needle) || (p.role ?? '').toLowerCase().includes(needle)))
        .sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'agent' ? -1 : 1))
        .slice(0, mode === 'people' ? 50 : 6)
      for (const p of people) out.push(person(p))
      for (const p of server?.participants ?? []) {
        if (p.id !== me && !byId[p.id]?.departedAt && !people.some((x) => x.id === p.id)) out.push(person(byId[p.id] ?? asParticipant(p)))
      }
    }
    if (mode === 'all' && query) {
      const room = (c: Conversation): Item => ({
        key: `c-${c.id}`,
        section: c.kind === 'group' ? 'groups' : 'rooms',
        icon: <RoomGlyph c={c} size={28} />,
        title: highlight(c.title, query),
        sub: t(c.members.length === 1 ? 'convo.member' : 'convo.members', { n: c.members.length }),
        run: () => navigate(href({ section: 'chats', id: c.id })),
      })
      const matched = rooms.filter((c) => c.title.toLowerCase().includes(needle)).slice(0, 8)
      for (const c of matched) out.push(room(c))
      // A server hit the list does not hold (a room left meanwhile) would open nothing.
      for (const hit of [...(server?.rooms ?? []), ...(server?.groups ?? [])]) {
        const c = listed.get(hit.id)
        if (c && !matched.includes(c)) out.push(room(c))
      }
    }
    for (const m of server?.messages ?? []) {
      if (hidden.has(m.conversationId)) continue
      out.push({
        key: `m-${m.id}`,
        section: 'messages',
        icon: <span className="nx-room-glyph"><ISearch /></span>,
        title: highlight(plainSnippet(m.snippet), query),
        sub: `${m.authorName ?? t('convo.unknown')} · ${m.conversationTitle} · ${dateTime(m.createdAt, locale)}`,
        run: () => {
          navigate(href({ section: 'chats', id: m.conversationId }))
          // The chat scrolls to it once the transcript is mounted.
          useApp.getState().jumpToMessage(m.id)
        },
      })
    }
    const order: Section[] = ['recent', 'people', 'rooms', 'groups', 'messages']
    return out.sort((a, b) => order.indexOf(a.section) - order.indexOf(b.section))
  }, [query, mode, rooms, recent, current, byId, me, remote, locale])

  useEffect(() => { setHi(0) }, [query, mode])
  useEffect(() => {
    listRef.current?.querySelector<HTMLElement>(`[data-i="${hi}"]`)?.scrollIntoView({ block: 'nearest' })
  }, [hi])

  const pick = (it: Item) => {
    const done = it.run()
    // A person's room may have to be created first; the palette waits for it.
    if (!(done instanceof Promise)) close()
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (isImeComposing(e)) return
    const down = e.key === 'ArrowDown' || (e.ctrlKey && e.key.toLowerCase() === 'n')
    const up = e.key === 'ArrowUp' || (e.ctrlKey && e.key.toLowerCase() === 'p')
    if (down) { e.preventDefault(); setHi((i) => Math.min(items.length - 1, i + 1)) }
    if (up) { e.preventDefault(); setHi((i) => Math.max(0, i - 1)) }
    if (e.key === 'Enter' && items[hi] && busy === null) { e.preventDefault(); pick(items[hi]) }
    if (e.key === 'Escape') { e.preventDefault(); close() }
  }

  const empty = query
    ? (searching ? null : t('palette.none', { q: query }))
    : mode === 'people' ? null : t('palette.hint', { mod: MOD })
  return (
    <Portal>
      <AnimatePresence>
        {open && (
          <div className="nx-layer nx-palette-layer">
            <motion.div className="nx-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={T_FAST} onClick={close} />
            <motion.div
              className="nx-palette"
              role="dialog"
              aria-modal="true"
              aria-label={t('palette.label')}
              initial={coarse ? { y: 24, opacity: 0 } : { opacity: 0, scale: 0.98, y: -8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={coarse ? { y: 24, opacity: 0 } : { opacity: 0, scale: 0.98, y: -8 }}
              transition={T_FAST}
            >
              <div className="nx-palette__field">
                <ISearch aria-hidden />
                <input
                  ref={inputRef}
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  onKeyDown={onKeyDown}
                  placeholder={mode === 'people' ? t('palette.peoplePlaceholder') : t('palette.placeholder')}
                  aria-label={t('palette.label')}
                  role="combobox"
                  aria-expanded="true"
                  aria-controls="nx-palette-list"
                  aria-activedescendant={items[hi] ? `nx-pi-${hi}` : undefined}
                  autoCapitalize="none"
                  autoCorrect="off"
                  enterKeyHint="go"
                />
                {searching && <Spinner label={t('convo.searching')} />}
                {!coarse && <Kbd>esc</Kbd>}
              </div>
              <div ref={listRef} id="nx-palette-list" className="nx-palette__list nx-scroll" role="listbox">
                {failed && <p className="nx-form__error nx-palette__error" role="alert">{t('chats.actionFailed')}</p>}
                {items.length === 0 && empty && <div className="nx-empty">{empty}</div>}
                {items.map((it, i) => (
                  <Fragment key={it.key}>
                    {it.section !== items[i - 1]?.section && <div className="nx-group-label">{t(SECTION_LABEL[it.section])}</div>}
                    <button
                      type="button"
                      id={`nx-pi-${i}`}
                      data-i={i}
                      role="option"
                      aria-selected={i === hi}
                      aria-busy={busy !== null && it.key === `p-${busy}` ? true : undefined}
                      disabled={busy !== null}
                      className="nx-palette__item"
                      onMouseMove={() => setHi(i)}
                      onClick={() => pick(it)}
                    >
                      {it.icon}
                      <span className="nx-palette__text">
                        <span className="nx-palette__title">{it.title}</span>
                        {it.sub && <span className="nx-palette__sub">{it.sub}</span>}
                      </span>
                      {busy !== null && it.key === `p-${busy}` && <Spinner />}
                    </button>
                  </Fragment>
                ))}
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </Portal>
  )
}
