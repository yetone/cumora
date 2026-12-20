/**
 * What the panel beside a room shows, a sheet on a phone: a header with the
 * way back, the top item's name and the trail of the levels under it, and
 * the top item itself. PanelStack.tsx (desktop) and PanelSheet.tsx (phone)
 * frame them.
 */
import { useEffect, useLayoutEffect, useRef, type MutableRefObject, type RefObject } from 'react'
import { useT, type MessageKey } from '@/lib/i18n'
import { useResolvedCalendarId } from '@/lib/useArtifactId'
import { useMe } from '@/stores/auth'
import { useBoards } from '@/stores/boards'
import { useCalendar } from '@/stores/calendar'
import { useComputers } from '@/stores/computers'
import { useConversations } from '@/stores/conversations'
import { useDocuments } from '@/stores/documents'
import { useMessages } from '@/stores/messages'
import { useParticipants } from '@/stores/participants'
import { openSettings } from '../MeAvatar'
import { closePanel, encodePeek, fullHref, href, jumpPanel, navigate, peekBodyKey, popPeek, setAgentPeekTab, type AgentTab, type Peek, type Route, type Section } from '../router'
import type { LeaveGuard } from '../sections/agents/model'
import { AgentProfile } from '../sections/agents/Profile'
import { refreshRoster, useAgentActions, useRoster } from '../sections/agents/shared'
import { EventDetail } from '../sections/calendar/EventDetail'
import { DocEditor, DocTitle } from '../sections/docs/Editor'
import { Avatar } from '../ui/Avatar'
import { IconButton, dialogOpen, menuOpen } from '../ui/primitives'
import { IAt, IBoard, ICalendar, IChevronLeft, IDoc, IExternal, IThread, IX } from '../ui/icons'
import { BoardPeek } from './BoardPeek'
import { Gone, Waiting } from './parts'
import { lastPress, usePanelSource } from './state'
import { ThreadView } from './ThreadView'

const SECTION_LABEL: Partial<Record<Section, MessageKey>> = {
  library: 'nav.boards',
  me: 'nav.me',
  agents: 'nav.agents',
  calendar: 'nav.calendar',
  whispers: 'nav.whispers',
  boards: 'nav.boards',
  docs: 'nav.docs',
  shipping: 'nav.ship',
  observability: 'nav.observe',
}

function threadRoot(convoId: string | null, rootId: string) {
  return (s: ReturnType<typeof useMessages.getState>) => (convoId ? (s.byConvo[convoId] ?? []).find((m) => m.id === rootId) : undefined)
}

function ThreadLabel({ convoId, id }: { convoId: string | null; id: string }) {
  const t = useT()
  const author = useMessages((s) => threadRoot(convoId, id)(s)?.authorId)
  const name = useParticipants((s) => (author ? s.byId[author]?.name : undefined))
  return <>{name ? t('panel.threadOf', { name }) : t('panel.thread')}</>
}

function PersonLabel({ id }: { id: string }) {
  const t = useT()
  return <>{useParticipants((s) => s.byId[id]?.name) ?? t('panel.profile')}</>
}

function DocLabel({ id }: { id: string }) {
  const t = useT()
  return <>{useDocuments((s) => s.list.find((d) => d.id === id)?.title) || t('panel.doc')}</>
}

function BoardLabel({ id }: { id: string }) {
  const t = useT()
  return <>{useBoards((s) => s.snapshots[id]?.title ?? s.list.find((b) => b.id === id)?.title) || t('panel.board')}</>
}

function EventLabel({ id }: { id: string }) {
  const t = useT()
  const resolved = useResolvedCalendarId(id)
  return <>{useCalendar((s) => s.events.find((e) => e.id === resolved)?.title) || t('panel.event')}</>
}

/** What a level is called in the trail. */
function Label({ p, convoId }: { p: Peek; convoId: string | null }) {
  switch (p.kind) {
    case 'thread': return <ThreadLabel convoId={convoId} id={p.id} />
    case 'agent': return <PersonLabel id={p.id} />
    case 'doc': return <DocLabel id={p.id} />
    case 'board': return <BoardLabel id={p.id} />
    case 'event': return <EventLabel id={p.id} />
  }
}

/** A root's text as one plain line: names for @ids, no markdown marks. */
function plainLine(body: string, byId: Record<string, { name: string } | undefined>): string {
  return body
    .replace(/@([A-Za-z][\w-]*)/g, (m, id: string) => (byId[id] ? `@${byId[id]?.name}` : m))
    .replace(/[*_~`#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
}

/** The top item's name in the header: who wrote a thread's root and how it starts, or the item's own name. */
function Title({ p, convoId }: { p: Peek; convoId: string | null }) {
  const root = useMessages(threadRoot(convoId, p.kind === 'thread' ? p.id : ''))
  const author = useParticipants((s) => (root ? s.byId[root.authorId] : undefined))
  const line = useParticipants((s) => (root ? plainLine(root.body, s.byId) : ''))
  if (p.kind === 'doc') return <DocTitle id={p.id} className="nx-stack__title-input" />
  if (p.kind === 'thread' && root && author) {
    return <b>{author.name}{line && <span> · {line}</span>}</b>
  }
  return <b><Label p={p} convoId={convoId} /></b>
}

function Lead({ p, convoId }: { p: Peek; convoId: string | null }) {
  const root = useMessages(threadRoot(convoId, p.kind === 'thread' ? p.id : ''))
  const person = useParticipants((s) => s.byId[p.kind === 'agent' ? p.id : root?.authorId ?? ''])
  if (person && (p.kind === 'agent' || p.kind === 'thread')) return <Avatar p={person} size={24} presence={person.kind === 'agent'} />
  const Icon = { thread: IThread, agent: IAt, doc: IDoc, board: IBoard, event: ICalendar }[p.kind]
  return <span className="nx-stack__kind" aria-hidden><Icon /></span>
}

/** Where the stack started, then each level under the top item; a crumb steps back to its level. */
function Trail({ route, leave }: { route: Route; leave: LeaveGuard }) {
  const t = useT()
  const convoId = route.section === 'chats' ? route.id : null
  const room = useConversations((s) => (convoId ? s.list.find((c) => c.id === convoId)?.title : undefined))
  const below = route.stack.slice(0, -1)
  const section = route.section === 'library' && route.search.get('tab') !== 'boards' ? 'docs' : route.section
  const start = room ?? t(SECTION_LABEL[section] ?? 'nav.chats')
  return (
    <nav className="nx-stack__trail" aria-label={t('panel.trail')}>
      <button type="button" onClick={() => leave(closePanel)}>{start}</button>
      {below.map((p, i) => (
        <span key={encodePeek(p)} className="nx-stack__crumb">
          <span aria-hidden>›</span>
          <button type="button" onClick={() => leave(() => jumpPanel(i + 1))}><Label p={p} convoId={convoId} /></button>
        </span>
      ))}
    </nav>
  )
}

/** The full screen for a document, board or event, which leaves the room. */
function OpenFull({ p }: { p: Peek }) {
  const t = useT()
  const to = fullHref(p)
  if (!to) return null
  return (
    <button type="button" className="nx-btn nx-btn--sm nx-btn--outline" onClick={() => navigate(to)}>
      <IExternal />
      {t(p.kind === 'doc' ? 'panel.openInDocs' : p.kind === 'board' ? 'panel.openInBoards' : 'panel.openInSchedule')}
    </button>
  )
}

export function StackHead({ route, phone, leave }: { route: Route; phone: boolean; leave: LeaveGuard }) {
  const t = useT()
  const n = route.stack.length
  const top = route.stack[n - 1]
  const convoId = route.section === 'chats' ? route.id : null
  return (
    <header className="nx-stack__head" data-back={n > 1 || undefined}>
      {n > 1 && <IconButton label={t('panel.back')} onClick={() => leave(popPeek)}><IChevronLeft /></IconButton>}
      <div className="nx-stack__who">
        <Lead p={top} convoId={convoId} />
        <div className="nx-stack__titles">
          <Title p={top} convoId={convoId} />
          <Trail route={route} leave={leave} />
        </div>
      </div>
      <div className="nx-stack__acts">
        {(!phone || route.section === 'chats') && <OpenFull p={top} />}
        <IconButton small label={t('panel.close')} onClick={() => leave(closePanel)}><IX /></IconButton>
      </div>
    </header>
  )
}

function ProfilePeek({ id, tab, phone, guard }: {
  id: string
  tab: AgentTab
  phone: boolean
  guard: MutableRefObject<LeaveGuard | null>
}) {
  const t = useT()
  const me = useMe()
  const roster = useRoster()
  const actions = useAgentActions(refreshRoster)
  useEffect(() => { void useComputers.getState().refresh() }, [])
  return (
    <div className="nx-stack__profile">
      {id === me && (
        <p className="nx-stack__you">
          {t('panel.you')}
          <button type="button" className="nx-btn nx-btn--sm nx-btn--outline" onClick={() => (phone ? navigate(href({ section: 'me' })) : openSettings('profile'))}>
            {t('panel.openSettings')}
          </button>
        </p>
      )}
      <AgentProfile
        id={id}
        tab={tab}
        onTab={(next) => setAgentPeekTab(id, next)}
        roster={roster}
        actions={actions}
        onRefresh={refreshRoster}
        guard={guard}
      />
    </div>
  )
}

function DocPeek({ id }: { id: string }) {
  const t = useT()
  const loaded = useDocuments((s) => s.loaded)
  const doc = useDocuments((s) => s.list.find((d) => d.id === id))
  useEffect(() => {
    if (!useDocuments.getState().loaded) void useDocuments.getState().load()
  }, [])
  if (!loaded) return <Waiting label={t('panel.openingDoc')} />
  if (!doc) return <Gone title={t('panel.docGone')} />
  return <div className="nx-stack__doc"><DocEditor key={doc.id} doc={doc} panel onDeleted={popPeek} /></div>
}

export function PeekBody({ p, convoId, phone, guard }: {
  p: Peek
  convoId: string | null
  phone: boolean
  guard: MutableRefObject<LeaveGuard | null>
}) {
  switch (p.kind) {
    case 'thread': return convoId ? <ThreadView convoId={convoId} rootId={p.id} phone={phone} /> : null
    case 'agent': return <ProfilePeek id={p.id} tab={p.tab ?? 'profile'} phone={phone} guard={guard} />
    case 'doc': return <DocPeek id={p.id} />
    case 'board': return <BoardPeek id={p.id} cardId={p.cardId} />
    case 'event': return <EventDetail rawId={p.id} stack={false} bar={false} onClose={popPeek} />
  }
}

/** Text typed into a field, which Escape must not throw away with the panel. */
function typing(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return (target.textContent ?? '').trim() !== ''
  return (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) && target.value.trim() !== ''
}

/**
 * What every frame of the panel does. It marks the message the stack came
 * from (a thread's root, or the message a click just landed in), moves focus
 * in when the top item changes, gives focus back to that message when the
 * panel closes, and answers Escape: a desktop closes the panel, a phone steps
 * back one level.
 */
export function usePanelLife(box: RefObject<HTMLElement | null>, stack: Peek[], phone: boolean, leave: LeaveGuard): void {
  const bottom = stack[0]
  const top = stack[stack.length - 1]
  const bottomKey = bottom ? encodePeek(bottom) : ''
  const topKey = top ? peekBodyKey(top) : ''
  useEffect(() => {
    usePanelSource.setState({ id: bottom?.kind === 'thread' ? bottom.id : lastPress() })
  }, [bottomKey])
  useLayoutEffect(() => {
    const el = box.current
    if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true })
  }, [topKey])
  useEffect(() => () => {
    const id = usePanelSource.getState().id
    usePanelSource.setState({ id: null })
    requestAnimationFrame(() => {
      const row = id ? document.getElementById(`m-${id}`) : null
      if (!row || (document.activeElement && document.activeElement !== document.body)) return
      row.tabIndex = -1
      row.focus({ preventScroll: true })
    })
  }, [])
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || e.defaultPrevented || dialogOpen() || menuOpen() || typing(e.target)) return
      e.preventDefault()
      leave(() => {
        if (phone) popPeek()
        else closePanel()
      })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [phone, leave])
}

/** Which way the body slides in: forward when a level was added, back when one went. */
export function useStepDirection(depth: number): 'in' | 'back' {
  const last = useRef(depth)
  const dir = depth < last.current ? 'back' : 'in'
  useEffect(() => { last.current = depth }, [depth])
  return dir
}
