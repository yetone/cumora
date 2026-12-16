import { memo, useEffect, useRef, useState } from 'react'
import { Virtuoso, type Components } from 'react-virtuoso'
import { api, ws, type ApiConveneSession, type ApiConveneTranscript } from '@/api/client'
import { useLocale, useT } from '@/lib/i18n'
import { useApp } from '@/stores/app'
import { useConversations } from '@/stores/conversations'
import { useParticipants } from '@/stores/participants'
import type { Participant } from '@/types'
import { clock } from '../../format'
import { haptic } from '../../haptics'
import { claimHardwareBack } from '../../hardwareBack'
import { MeAvatar } from '../../MeAvatar'
import { RichBody } from '../../rich/RichBody'
import { PanelStack } from '../../panel/PanelStack'
import { CONVENE_ROOM, getRoute, goBack, href, navigate, useRoute, type Route } from '../../router'
import { Avatar } from '../../ui/Avatar'
import { IChevronLeft, ICode, IConvene } from '../../ui/icons'
import { dialogOpen, IconButton, menuOpen, Segmented, Spinner } from '../../ui/primitives'
import './convene.css'

type Entry = ApiConveneTranscript
type Tone = 'speaking' | 'thinking' | 'working' | 'listening'

interface Live {
  status: 'loading' | 'failed' | 'ready'
  session: ApiConveneSession | null
  entries: Entry[]
}

const STATUS_KEY = {
  speaking: 'convene.statusSpeaking',
  thinking: 'convene.statusThinking',
  working: 'convene.statusWorking',
  listening: 'convene.statusListening',
} as const

function isSession(v: unknown): v is ApiConveneSession {
  const x = v as Partial<ApiConveneSession> | null
  return !!x && typeof x.id === 'string' && typeof x.conversation_id === 'string'
}

function merge(a: Entry[], b: Entry[]): Entry[] {
  const byId = new Map(a.map((e) => [e.id, e]))
  for (const e of b) byId.set(e.id, e)
  return [...byId.values()].sort((x, y) => x.sequence - y.sequence)
}

async function fetchLive(room: string): Promise<{ session: ApiConveneSession | null; entries: Entry[] }> {
  const session = await api.getActiveConvene(room)
  return { session, entries: session ? await api.getConveneTranscript(session.id) : [] }
}

function roomOf(route: Route): string | null {
  return route.search.get(CONVENE_ROOM)
}

function useLastConveneRoute(): Route {
  const live = useRoute()
  const last = useRef(live)
  if (live.section === 'convene') last.current = live
  return last.current
}

function useBack(to: string, phone: boolean): void {
  useEffect(() => {
    if (!phone) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !dialogOpen() && !menuOpen() && getRoute().stack.length === 0) goBack(to)
    }
    window.addEventListener('keydown', onKey)
    const release = claimHardwareBack(() => {
      if (getRoute().stack.length > 0) return false
      goBack(to)
      return true
    })
    return () => {
      window.removeEventListener('keydown', onKey)
      release()
    }
  }, [to, phone])
}

function useLive(room: string): [Live, (fn: (s: Live) => Live) => void, () => void] {
  const [live, setLive] = useState<Live>({ status: 'loading', session: null, entries: [] })
  const [attempt, setAttempt] = useState(0)
  const ref = useRef(live)
  ref.current = live

  useEffect(() => {
    let on = true
    setLive({ status: 'loading', session: null, entries: [] })
    fetchLive(room).then(
      (r) => {
        if (!on) return
        setLive((s) => {
          if (s.session && s.session.id !== r.session?.id) return { ...s, status: 'ready' }
          return { status: 'ready', session: r.session, entries: merge(r.entries, s.entries) }
        })
      },
      () => { if (on) setLive({ status: 'failed', session: null, entries: [] }) },
    )
    return () => { on = false }
  }, [room, attempt])

  useEffect(() => {
    let on = true
    const off = ws.on((e) => {
      if (e.type === 'hello') {
        const held = ref.current.session
        void fetchLive(room).then((r) => {
          if (!on) return
          setLive((s) => {
            if (!held || held.state !== 'live') {
              return r.session && r.session.state === 'live' && s.session?.id !== r.session.id ? { status: 'ready', ...r } : s
            }
            if (s.session?.id !== held.id) return s
            if (r.session?.id === held.id) return { ...s, entries: merge(s.entries, r.entries) }
            return { ...s, session: { ...held, state: 'ended' } }
          })
        }, () => {})
        return
      }
      if (e.type !== 'convene' || e.conversationId !== room) return
      if (e.kind === 'started' && isSession(e.data)) {
        const next = e.data
        setLive((s) => (s.session?.id === next.id ? s : { status: 'ready', session: next, entries: [] }))
      } else if (e.kind === 'transcript' && e.data) {
        const entry = e.data as Entry
        setLive((s) => (s.session?.id === e.sessionId ? { ...s, entries: merge(s.entries, [entry]) } : s))
      } else if (e.kind === 'ended') {
        setLive((s) => (s.session?.id === e.sessionId ? { ...s, session: { ...s.session, state: 'ended' } } : s))
      }
    })
    return () => {
      on = false
      off()
    }
  }, [room])

  return [live, setLive, () => setAttempt((n) => n + 1)]
}

function toneOf(p: Participant, speaking: boolean): Tone {
  if (speaking) return 'speaking'
  if (p.status === 'thinking') return 'thinking'
  if (p.status === 'working') return 'working'
  return 'listening'
}

function People({ people, speaker }: { people: Participant[]; speaker: string | null }) {
  const t = useT()
  return (
    <div className="nx-convene__people nx-scroll" role="list" aria-label={t('convene.participants')}>
      {people.map((p) => {
        const tone = toneOf(p, p.id === speaker)
        return (
          <div key={p.id} role="listitem" className="nx-convene__person" data-speaking={tone === 'speaking' || undefined}>
            <Avatar p={p} size={32} />
            <span className="nx-convene__who">
              <span className="nx-convene__name"><b>{p.name}</b><span>{p.role || t(p.kind === 'agent' ? 'convene.agent' : 'convene.person')}</span></span>
              <span className="nx-convene__state" data-tone={tone}><i aria-hidden />{t(STATUS_KEY[tone])}</span>
            </span>
          </div>
        )
      })}
    </div>
  )
}

const Line = memo(function Line({ e, author, room }: { e: Entry; author: Participant | undefined; room: string }) {
  const t = useT()
  const locale = useLocale()
  const time = <time className="nx-mono" dateTime={e.createdAt}>{clock(new Date(e.createdAt), locale)}</time>
  if (e.kind === 'decision' && e.decision) {
    return (
      <div className="nx-convene__row">
        <article className="nx-convene__decision">
          <span className="nx-chip nx-convene__chip">{t('convene.decision')}</span>
          <b>{e.decision.headline}</b>
          <p>{e.decision.body}</p>
          {time}
        </article>
      </div>
    )
  }
  if (!author) return null
  if (e.kind === 'tool') {
    return (
      <div className="nx-convene__row">
        <div className="nx-convene__tool"><ICode aria-hidden /><span>{author.name} · {t('msg.tool')}</span><span className="nx-convene__tooltext">{e.body}</span>{time}</div>
      </div>
    )
  }
  return (
    <div className="nx-convene__row">
      <article className="nx-convene__entry" data-thought={e.kind === 'thought' || undefined}>
        <Avatar p={author} size={28} />
        <div className="nx-convene__col">
          <span className="nx-convene__meta"><b>{author.name}</b>{time}</span>
          <div className="nx-convene__text"><RichBody body={e.body} conversationId={room} /></div>
        </div>
      </article>
    </div>
  )
})

const Brief = memo(function Brief({ e, author }: { e: Entry; author: Participant | undefined }) {
  const t = useT()
  const locale = useLocale()
  const time = <time className="nx-mono" dateTime={e.createdAt}>{clock(new Date(e.createdAt), locale)}</time>
  if (e.kind === 'decision' && e.decision) {
    return (
      <div className="nx-convene__brief">
        <span className="nx-convene__meta"><span className="nx-chip nx-convene__chip">{t('convene.decision')}</span>{time}</span>
        <p><b>{e.decision.headline}</b></p>
      </div>
    )
  }
  if (!author) return null
  return (
    <div className="nx-convene__brief">
      <span className="nx-convene__meta"><b>{author.name}{e.kind === 'tool' ? ` · ${t('msg.tool')}` : ''}</b>{time}</span>
      <p>{e.body}</p>
    </div>
  )
})

interface Tail { ended: boolean; decided: boolean; start: () => void; starting: boolean; failed: boolean }

const TRANSCRIPT_EDGES: Components<Entry, Tail> = {
  Header: () => <div className="nx-convene__gap" />,
  Footer: ({ context }) => (context.ended ? <Ended {...context} /> : <div className="nx-convene__gap" />),
}

function Ended({ decided, start, starting, failed }: Tail) {
  const t = useT()
  return (
    <div className="nx-convene__row nx-convene__last">
      <div className="nx-convene__end">
        <span className="nx-convene__state" data-tone="listening"><i aria-hidden />{t('convene.endedRow')}</span>
        {!decided && <span className="nx-convene__muted">{t('convene.noDecision')}</span>}
        <span className="nx-convene__grow" />
        <button type="button" className="nx-btn nx-btn--sm nx-btn--primary" disabled={starting} aria-busy={starting || undefined} onClick={start}>
          {starting && <Spinner />}{t(starting ? 'mobchat.starting' : 'convene.startAgain')}
        </button>
        {failed && <p className="nx-convene__error" role="alert">{t('convene.startFailed')}</p>}
      </div>
    </div>
  )
}

function Transcript({ entries, byId, room, tail }: { entries: Entry[]; byId: Record<string, Participant>; room: string; tail: Tail }) {
  return (
    <Virtuoso
      className="nx-convene__scroll nx-scroll"
      data={entries}
      initialTopMostItemIndex={{ index: Math.max(0, entries.length - 1), align: 'end' }}
      followOutput={(atBottom) => (atBottom ? 'smooth' : false)}
      computeItemKey={(_, e) => e.id}
      components={TRANSCRIPT_EDGES}
      context={tail}
      itemContent={(_, e) => <Line e={e} author={byId[e.authorId]} room={room} />}
    />
  )
}

function Briefs({ entries, byId }: { entries: Entry[]; byId: Record<string, Participant> }) {
  return (
    <Virtuoso
      className="nx-convene__scroll nx-scroll"
      data={entries}
      initialTopMostItemIndex={{ index: Math.max(0, entries.length - 1), align: 'end' }}
      followOutput={(atBottom) => (atBottom ? 'smooth' : false)}
      computeItemKey={(_, e) => e.id}
      itemContent={(_, e) => <Brief e={e} author={byId[e.authorId]} />}
    />
  )
}

function Room({ room, phone }: { room: string; phone: boolean }) {
  const t = useT()
  const locale = useLocale()
  const c = useConversations((s) => s.list.find((x) => x.id === room))
  const byId = useParticipants((s) => s.byId)
  const [live, setLive, retry] = useLive(room)
  const [starting, setStarting] = useState(false)
  const [startFailed, setStartFailed] = useState(false)
  const [tab, setTab] = useState<'talk' | 'list'>('talk')
  const mounted = useRef(true)
  useEffect(() => () => { mounted.current = false }, [])
  const roomHref = href({ section: 'chats', id: room })
  useBack(roomHref, phone)
  const route = useRoute()
  const peek = route.section === 'convene' ? route.stack[route.stack.length - 1] : undefined

  if (!c) return null
  const here = () => mounted.current && getRoute().section === 'convene'
  const start = async () => {
    if (starting) return
    setStarting(true)
    setStartFailed(false)
    try {
      const session = await api.startConvene(room, c.title || t('convene.sessionTitleFallback'))
      haptic('success')
      if (!here()) return
      setLive((s) => (s.session?.id === session.id && s.session.state === 'live' ? s : { status: 'ready', session, entries: [] }))
      const entries = await api.getConveneTranscript(session.id)
      if (here()) setLive((s) => (s.session?.id === session.id ? { ...s, entries: merge(s.entries, entries) } : s))
    } catch {
      haptic('error')
      if (here()) setStartFailed(true)
    } finally {
      if (mounted.current) setStarting(false)
    }
  }

  const { session, entries } = live
  const ended = session?.state === 'ended'
  const shown = entries.filter((e) => (e.kind === 'decision' ? e.decision !== null : byId[e.authorId] !== undefined))
  const people = c.members.map((id) => byId[id]).filter((p): p is Participant => p !== undefined)
  const speaker = session && !ended ? shown.filter((e) => e.kind !== 'decision').at(-1)?.authorId ?? null : null
  const decided = shown.some((e) => e.kind === 'decision')
  const tail: Tail = { ended, decided, start: () => void start(), starting, failed: startFailed }

  const title = (
    <span className="nx-convene__title">
      <span className="nx-convene__top">
        {session && (ended
          ? <span className="nx-chip">{t('convene.ended')}</span>
          : <span className="nx-chip nx-convene__live"><i aria-hidden />{t('convene.live')}</span>)}
        <b>{c.title}</b>
      </span>
      {session && (
        <span className="nx-convene__sub">
          <span className="nx-mono">{t('convene.startedAt', { time: clock(new Date(session.started_at), locale) })}</span>
          {session.flair && session.flair !== c.title && <span>{session.flair}</span>}
        </span>
      )}
    </span>
  )

  let body: JSX.Element
  if (live.status === 'loading') {
    body = <div className="nx-empty nx-convene__fill" aria-busy="true"><Spinner large />{t('convene.loading')}</div>
  } else if (live.status === 'failed') {
    body = (
      <div className="nx-empty nx-convene__fill" role="alert">
        <b>{t('convene.loadFailed')}</b>
        <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={retry}>{t('common.tryAgain')}</button>
      </div>
    )
  } else if (!session) {
    body = (
      <div className="nx-empty nx-convene__fill">
        <b>{t('convene.noLive')}</b>
        {t('convene.ctaSub', { title: c.title })}
        <button type="button" className="nx-btn nx-btn--primary" disabled={starting} aria-busy={starting || undefined} onClick={() => void start()}>
          {starting ? <Spinner /> : <IConvene />}{t(starting ? 'mobchat.starting' : 'room.convene')}
        </button>
        {startFailed && <p className="nx-convene__error" role="alert">{t('convene.startFailed')}</p>}
      </div>
    )
  } else if (phone) {
    body = (
      <>
        <People people={people} speaker={speaker} />
        <div className="nx-convene__tabs">
          <Segmented
            label={t('nav.convene')}
            value={tab}
            onChange={setTab}
            items={[
              { key: 'talk', label: t('convene.tabTalk') },
              { key: 'list', label: t('convene.tabList'), badge: <span className="nx-mono">{shown.length}</span> },
            ]}
          />
        </div>
        <div className="nx-convene__pane">
          {tab === 'talk'
            ? <Transcript entries={shown} byId={byId} room={room} tail={tail} />
            : <Briefs entries={shown} byId={byId} />}
        </div>
      </>
    )
  } else {
    body = (
      <div className="nx-convene__body">
        <div className="nx-convene__main">
          <People people={people} speaker={speaker} />
          <div className="nx-convene__pane"><Transcript entries={shown} byId={byId} room={room} tail={tail} /></div>
        </div>
        {peek ? (
          <div className="nx-convene__panel" style={{ width: peek.kind === 'doc' || peek.kind === 'board' ? 'clamp(420px, 42vw, 640px)' : 'max(320px, min(360px, 35vw))' }}>
            <PanelStack />
          </div>
        ) : (
          <aside className="nx-convene__side" aria-label={t('convene.transcriptTitle')}>
            <header className="nx-convene__sidehead">
              <b>{t('convene.transcriptTitle')}</b>
              <span>{t(shown.length === 1 ? 'convene.entryOne' : 'convene.entries', { count: shown.length })}</span>
            </header>
            <div className="nx-convene__pane"><Briefs entries={shown} byId={byId} /></div>
          </aside>
        )}
      </div>
    )
  }

  return (
    <section className="nx-convene" data-phone={phone || undefined} aria-label={t('nav.convene')}>
      <header className="nx-convene__head">
        {phone
          ? <IconButton label={t('convene.backToRoom')} onClick={() => goBack(roomHref)}><IChevronLeft /></IconButton>
          : <MeAvatar phone={false} />}
        {title}
        {!phone && (
          <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={() => (peek ? navigate(roomHref) : goBack(roomHref))}>
            <IChevronLeft />{t('convene.backToRoom')}
          </button>
        )}
      </header>
      {body}
    </section>
  )
}

function NoRoom({ phone }: { phone: boolean }) {
  const t = useT()
  const loaded = useConversations((s) => s.loaded)
  const chats = href({ section: 'chats' })
  useBack(chats, phone)
  return (
    <section className="nx-convene" data-phone={phone || undefined} aria-label={t('nav.convene')}>
      <header className="nx-convene__head">
        {phone ? <IconButton label={t('convene.backToChats')} onClick={() => goBack(chats)}><IChevronLeft /></IconButton> : <MeAvatar phone={false} />}
      </header>
      {loaded ? (
        <div className="nx-empty nx-convene__fill">
          <b>{t('convene.pickConvo')}</b>
          {t('convene.pickConvoSub')}
          <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={() => goBack(chats)}>{t('convene.backToChats')}</button>
        </div>
      ) : (
        <div className="nx-empty nx-convene__fill" aria-busy="true"><Spinner large />{t('convene.loading')}</div>
      )}
    </section>
  )
}

export function ConveneSection({ stack }: { stack: boolean }) {
  const route = useLastConveneRoute()
  const last = useApp((s) => s.selectedConversationId)
  const room = roomOf(route) ?? last
  const known = useConversations((s) => room !== null && s.list.some((c) => c.id === room))
  if (!room || !known) return <NoRoom phone={stack} />
  return <Room key={room} room={room} phone={stack} />
}
