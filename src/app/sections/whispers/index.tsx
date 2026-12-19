import { memo, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Virtuoso, type Components } from 'react-virtuoso'
import { useShallow } from 'zustand/react/shallow'
import type { ApiWhisper, ApiWhisperMessage } from '@/api/client'
import { ResizeHandle } from '@/components/ResizeHandle'
import { useSwipeBackProps } from '@/mobile/useSwipeBack'
import { useLocale, useT } from '@/lib/i18n'
import { useResizableWidth } from '@/lib/useResizableWidth'
import { useParticipants } from '@/stores/participants'
import { useWhispers } from '@/stores/whispers'
import type { Participant } from '@/types'
import { clock, listStamp } from '../../format'
import { useParallax } from '../../hooks'
import { MeAvatar } from '../../MeAvatar'
import { PanelStack } from '../../panel/PanelStack'
import { RichBody, SystemRow } from '../../rich/RichBody'
import { getRoute, goBack, href, linkClick, navigate, useRoute, type Route } from '../../router'
import { useIsOwner } from '../../shellState'
import { Avatar, AvatarStack } from '../../ui/Avatar'
import { IChevronLeft, IEye, IX } from '../../ui/icons'
import { dialogOpen, INERT, IconButton, menuOpen, SPRING_PUSH, Spinner, useMedia } from '../../ui/primitives'
import { WHISPER_AGENTS } from './link'
import './whispers.css'

type Translate = ReturnType<typeof useT>

function filterOf(route: Route): string {
  return route.search.get(WHISPER_AGENTS) ?? ''
}

function listHref(route: Route): string {
  return href({ section: 'whispers', params: { [WHISPER_AGENTS]: filterOf(route) } })
}

function useLastWhispersRoute(): Route {
  const live = useRoute()
  const last = useRef(live)
  if (live.section === 'whispers') last.current = live
  return last.current
}

function useListed(filter: string): ApiWhisper[] {
  const list = useWhispers((s) => s.list)
  const byId = useParticipants((s) => s.byId)
  return useMemo(() => {
    const ids = filter.split(',').filter(Boolean)
    return list.filter((w) => w.members.filter((id) => byId[id]).length >= fewestMembers(w) && ids.every((id) => w.members.includes(id)))
  }, [list, byId, filter])
}

function fewestMembers(w: ApiWhisper): number {
  return w.kind === 'group' ? 1 : 2
}

function useMembers(w: ApiWhisper): Participant[] {
  return useParticipants(useShallow((s) => w.members.map((id) => s.byId[id]).filter((p): p is Participant => p !== undefined)))
}

function namesOf(t: Translate, ms: Participant[]): string {
  if (ms.length === 1) return ms[0].name
  return t('whispers.andMore', { a: ms[0].name, b: ms[1].name, n: ms.length - 2 })
}

function agentsOf(t: Translate, n: number): string {
  return t(n === 1 ? 'whispers.agentOne' : 'whispers.nAgents', { n })
}

function titleOf(t: Translate, w: ApiWhisper, ms: Participant[]): string {
  if (w.kind === 'group' || ms.length > 2) return w.title || namesOf(t, ms)
  return `${ms[0].name} ↔ ${ms[1].name}`
}

function topicOf(t: Translate, w: ApiWhisper, ms: Participant[]): string {
  if (w.kind === 'group' || ms.length > 2) return w.title ? namesOf(t, ms) : w.about || agentsOf(t, ms.length)
  return w.about || t('whispers.privateThread')
}

function Faces({ ms }: { ms: Participant[] }) {
  return <span className="nx-room-glyph nx-room-glyph--faces"><AvatarStack ps={ms} size={24} max={2} /></span>
}

const WhisperRow = memo(function WhisperRow({ w, to, active }: { w: ApiWhisper; to: string; active: boolean }) {
  const t = useT()
  const locale = useLocale()
  const ms = useMembers(w)
  return (
    <a href={to} onClick={linkClick} className="nx-room" aria-current={active ? 'page' : undefined} data-haptic>
      <Faces ms={ms} />
      <span className="nx-room__main">
        <span className="nx-room__top">
          <span className="nx-room__title">{titleOf(t, w, ms)}</span>
          <time className="nx-room__time nx-mono" dateTime={w.updatedAt}>{listStamp(w.updatedAt, locale)}</time>
        </span>
        <span className="nx-room__bottom">
          <span className="nx-room__preview">
            {topicOf(t, w, ms)} · {t(w.msgCount === 1 ? 'whispers.messageOne' : 'whispers.messages', { n: w.msgCount })}
          </span>
        </span>
      </span>
    </a>
  )
})

function Pending() {
  const t = useT()
  const failed = useWhispers((s) => s.failed)
  if (!failed) return <div className="nx-empty nx-whispers__fill" aria-busy="true"><Spinner large />{t('whispers.loading')}</div>
  return (
    <div className="nx-empty nx-whispers__fill" role="alert">
      <b>{t('whispers.loadFailed')}</b>
      {t('whispers.loadFailedBody')}
      <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={() => void useWhispers.getState().loadList()}>{t('common.tryAgain')}</button>
    </div>
  )
}

function WhisperList({ route, phone, onResizeStart }: { route: Route; phone: boolean; onResizeStart?: (e: MouseEvent) => void }) {
  const t = useT()
  const loaded = useWhispers((s) => s.loaded)
  const filter = filterOf(route)
  const shown = useListed(filter)
  const total = useListed('').length
  const names = useParticipants(useShallow((s) => filter.split(',').filter(Boolean).map((id) => s.byId[id]?.name ?? id)))

  let body: JSX.Element
  if (!loaded) {
    body = <Pending />
  } else if (total === 0) {
    body = <div className="nx-empty nx-whispers__fill"><b>{t('whispers.emptyTitle')}</b>{t('whispers.emptyBody')}</div>
  } else {
    body = (
      <div className="nx-rooms">
        {shown.map((w) => (
          <WhisperRow key={w.id} w={w} to={href({ section: 'whispers', id: w.id, params: { [WHISPER_AGENTS]: filter } })} active={!phone && w.id === route.id} />
        ))}
        {names.length > 0 && <p className="nx-whispers__note">{shown.length === 0 ? t('whispers.filterNone', { names: names.join(', ') }) : t('whispers.filtered')}</p>}
      </div>
    )
  }

  return (
    <aside className="nx-sidebar nx-whispers__list" data-phone={phone || undefined} aria-label={t('nav.whispers')}>
      {onResizeStart && <ResizeHandle onMouseDown={onResizeStart} />}
      <header className="nx-sidebar__head">
        <MeAvatar phone={phone} />
        {names.length > 0 && (
          <button
            type="button"
            className="nx-filter-chip"
            aria-label={t('whispers.clearFilter')}
            onClick={() => navigate(href({ section: 'whispers', id: phone ? null : route.id }), { replace: true })}
          >
            {names.join(' · ')}
            <IX />
          </button>
        )}
        {loaded && total > 0 && (
          <span className="nx-badge nx-badge--muted nx-mono nx-whispers__count" role="img" aria-label={t(total === 1 ? 'me.profile.whisperOne' : 'me.profile.whispers', { n: total })}>{total}</span>
        )}
      </header>
      <div className="nx-whispers__scroll nx-scroll">
        {phone && <div className="nx-sidebar__clear" />}
        {body}
      </div>
    </aside>
  )
}

function Bar({ route, phone, children }: { route: Route; phone: boolean; children?: ReactNode }) {
  const t = useT()
  if (!phone) return children ? <header className="nx-whispers__head">{children}</header> : null
  return (
    <header className="nx-whispers__head">
      <IconButton label={t('whispers.back')} onClick={() => goBack(listHref(route))}><IChevronLeft /></IconButton>
      {children}
    </header>
  )
}

const TRANSCRIPT_EDGES: Components<ApiWhisperMessage, { opened: string; empty: string | null }> = {
  Header: ({ context }) => <div className="nx-whispers__opened">{context.opened}</div>,
  Footer: ({ context }) => (context.empty ? <div className="nx-empty">{context.empty}</div> : <div className="nx-whispers__end" />),
}

const Line = memo(function Line({ m, author }: { m: ApiWhisperMessage; author: Participant | undefined }) {
  const locale = useLocale()
  if (m.kind === 'system') return <div className="nx-line"><SystemRow msg={m} /></div>
  if (!author) return null
  return (
    <div className="nx-msg" data-pos="single">
      <div className="nx-msg__gutter"><Avatar p={author} size={28} /></div>
      <div className="nx-msg__col">
        <div className="nx-msg__name">
          <span>{author.name}</span>
          <time className="nx-stamp nx-mono" data-shown dateTime={m.createdAt}>{clock(new Date(m.createdAt), locale)}</time>
        </div>
        <div className="nx-msg__row">
          <div className="nx-bubble"><div className="nx-bubble__text"><RichBody body={m.body} conversationId={m.conversationId} /></div></div>
        </div>
      </div>
    </div>
  )
})

function Transcript({ w, route, phone }: { w: ApiWhisper; route: Route; phone: boolean }) {
  const t = useT()
  const locale = useLocale()
  const ms = useMembers(w)
  const byId = useParticipants((s) => s.byId)
  const messages = useWhispers((s) => s.byId[w.id])
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const loaded = messages !== undefined
  useEffect(() => {
    let live = true
    setFailed(false)
    void useWhispers.getState().loadMessages(w.id).then((ok) => { if (live && !ok) setFailed(true) })
    return () => { live = false }
  }, [w.id, attempt])

  if (ms.length < fewestMembers(w)) {
    return (
      <section className="nx-whispers__room" data-phone={phone || undefined}>
        <Bar route={route} phone={phone} />
        <div className="nx-empty nx-whispers__fill" aria-busy="true"><Spinner large />{t('whispers.membersLoading')}</div>
      </section>
    )
  }
  const title = titleOf(t, w, ms)
  const sub = w.kind === 'group' || ms.length > 2
    ? `${topicOf(t, w, ms)} · ${agentsOf(t, ms.length)}`
    : `${topicOf(t, w, ms)} · ${t('whispers.started', { time: clock(new Date(w.createdAt), locale) })}`
  const rows = (messages ?? []).filter((m) => m.kind === 'system' || (m.kind !== 'tool' && m.body.trim() !== '' && byId[m.authorId] !== undefined))

  let body: JSX.Element
  if (failed && !loaded) {
    body = (
      <div className="nx-empty nx-whispers__fill" role="alert">
        <b>{t('whispers.messagesFailed')}</b>
        <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={() => setAttempt((n) => n + 1)}>{t('common.tryAgain')}</button>
      </div>
    )
  } else if (!loaded) {
    body = <div className="nx-empty nx-whispers__fill" aria-busy="true"><Spinner large />{t('whispers.messagesLoading')}</div>
  } else {
    body = (
      <Virtuoso
        key={w.id}
        className="nx-transcript__scroller nx-scroll"
        data={rows}
        initialTopMostItemIndex={{ index: Math.max(0, rows.length - 1), align: 'end' }}
        followOutput={(atBottom) => (atBottom ? 'smooth' : false)}
        computeItemKey={(_, m) => m.id}
        components={TRANSCRIPT_EDGES}
        context={{
          opened: t('whispers.openedAt', { time: clock(new Date(w.createdAt), locale) }),
          empty: rows.length === 0 ? t('whispers.noMessages') : null,
        }}
        itemContent={(_, m) => <Line m={m} author={byId[m.authorId]} />}
      />
    )
  }

  return (
    <section className="nx-whispers__room" data-phone={phone || undefined} aria-label={title}>
      <Bar route={route} phone={phone}>
        {!phone && <Faces ms={ms} />}
        <span className="nx-whispers__title">
          <b>{title}</b>
          <span>{sub}</span>
        </span>
        <span className="nx-chip"><IEye />{t(phone ? 'whispers.readOnly' : 'whispers.readOnlyLong')}</span>
      </Bar>
      <div className="nx-transcript nx-whispers__transcript">{body}</div>
    </section>
  )
}

function Room({ route, phone }: { route: Route; phone: boolean }) {
  const t = useT()
  const loaded = useWhispers((s) => s.loaded)
  const listed = useListed(filterOf(route)).length > 0
  const w = useWhispers((s) => s.list.find((x) => x.id === route.id))
  if (w) return <Transcript key={w.id} w={w} route={route} phone={phone} />
  if (!loaded && phone) return <section className="nx-whispers__room" data-phone><Bar route={route} phone /><Pending /></section>
  if (!loaded || (!route.id && !listed)) return <section className="nx-whispers__room" />
  if (!route.id) {
    return (
      <section className="nx-whispers__room">
        <div className="nx-empty nx-whispers__fill"><b>{t('whispers.pickTitle')}</b>{t('whispers.pickBody')}</div>
      </section>
    )
  }
  return (
    <section className="nx-whispers__room" data-phone={phone || undefined}>
      <Bar route={route} phone={phone} />
      <div className="nx-empty nx-whispers__fill" role="alert">
        <b>{t('whispers.closedTitle')}</b>
        {t('whispers.closedBody')}
        <button
          type="button"
          className="nx-btn nx-btn--outline nx-btn--sm"
          onClick={() => (phone ? goBack(listHref(route)) : navigate(listHref(route), { replace: true }))}
        >
          {t('whispers.showList')}
        </button>
      </div>
    </section>
  )
}

function Denied({ phone }: { phone: boolean }) {
  const t = useT()
  return (
    <div className="nx-whispers__denied" data-phone={phone || undefined}>
      <header className="nx-sidebar__head"><MeAvatar phone={phone} /></header>
      <div className="nx-empty nx-whispers__fill" role="alert">
        <b>{t('whispers.denied')}</b>
        {t('whispers.deniedBody')}
        <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={() => navigate(href({ section: 'chats' }), { replace: true })}>
          {t('whispers.backToChats')}
        </button>
      </div>
    </div>
  )
}

function useFirstWhisper(route: Route, stack: boolean): void {
  const here = useRoute().section === 'whispers'
  const filter = filterOf(route)
  const first = useListed(filter)[0]?.id ?? null
  useEffect(() => {
    if (!stack && here && !route.id && first) navigate(href({ section: 'whispers', id: first, params: { [WHISPER_AGENTS]: filter } }), { replace: true })
  }, [stack, here, route.id, first, filter])
}

function Wide({ route }: { route: Route }) {
  const { width, onResizeStart } = useResizableWidth('sidebar:whispers', 320, { min: 240, max: 520 })
  const docked = useMedia('(min-width: 1280px)')
  const top = route.stack[route.stack.length - 1]
  const panel = !top ? null : top.kind === 'doc' || top.kind === 'board' ? 'clamp(420px, 42vw, 640px)' : 'max(320px, min(360px, 35vw))'
  const folded = panel !== null && !docked
  return (
    <div className="nx-whispers" style={{ gridTemplateColumns: [folded ? null : `${width}px`, 'minmax(0, 1fr)', panel].filter(Boolean).join(' ') }}>
      <div style={{ display: folded ? 'none' : 'contents' }}><WhisperList route={route} phone={false} onResizeStart={onResizeStart} /></div>
      <Room route={route} phone={false} />
      {panel && <PanelStack />}
    </div>
  )
}

function useEscapeBack(open: boolean, to: string): void {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !dialogOpen() && !menuOpen() && getRoute().stack.length === 0) goBack(to)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open, to])
}

function Stack({ route }: { route: Route }) {
  const open = route.id !== null
  useEscapeBack(open, listHref(route))
  const swipe = useSwipeBackProps(() => goBack(listHref(route)))
  const listX = useParallax(swipe.x)
  return (
    <>
      <motion.div className="nx-phone__base" style={{ x: open ? listX : 0 }} {...(open ? INERT : {})}>
        <WhisperList route={route} phone />
      </motion.div>
      <AnimatePresence>
        {open && (
          <motion.div
            key="whisper"
            className="nx-phone__pushed"
            initial={{ x: '100%' }}
            animate={{ x: 0 }}
            exit={{ x: '100%' }}
            transition={SPRING_PUSH}
            {...swipe.props}
          >
            <Room route={route} phone />
          </motion.div>
        )}
      </AnimatePresence>
    </>
  )
}

export function WhispersSection({ stack }: { stack: boolean }) {
  const route = useLastWhispersRoute()
  const owner = useIsOwner()
  const loaded = useWhispers((s) => s.loaded)
  const failed = useWhispers((s) => s.failed)
  useEffect(() => {
    if (owner && !loaded && !failed) void useWhispers.getState().refreshList()
  }, [owner, loaded, failed])
  useFirstWhisper(route, stack)
  if (!owner) return <Denied phone={stack} />
  return stack ? <Stack route={route} /> : <Wide route={route} />
}
