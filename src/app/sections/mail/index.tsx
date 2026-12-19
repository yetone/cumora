/**
 * Mail: the person's email threads, apart from the chat list. A desktop
 * lists the threads beside the open one; a phone pushes the thread over the
 * list. New email opens Compose (Compose.tsx), which AppShell mounts for
 * every screen; the open thread answers through its reply box (Thread.tsx).
 * Opening a thread is reading it, so nothing opens one by itself.
 */
import { memo, useEffect, useRef, type MouseEvent } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { Virtuoso, type Components } from 'react-virtuoso'
import { useShallow } from 'zustand/react/shallow'
import { ResizeHandle } from '@/components/ResizeHandle'
import { useSwipeBackProps } from '@/mobile/useSwipeBack'
import { useLocale, useT } from '@/lib/i18n'
import { useResizableWidth } from '@/lib/useResizableWidth'
import { useApp } from '@/stores/app'
import { useAuth } from '@/stores/auth'
import { useConversations } from '@/stores/conversations'
import { useParticipants } from '@/stores/participants'
import type { Conversation } from '@/types'
import { listStamp } from '../../format'
import { useCopy, useParallax } from '../../hooks'
import { MeAvatar } from '../../MeAvatar'
import { PanelStack } from '../../panel/PanelStack'
import { getRoute, goBack, href, linkClick, useRoute, type Route } from '../../router'
import { ICheck, ICompose, ICopy } from '../../ui/icons'
import { dialogOpen, IconButton, INERT, menuOpen, SPRING_PUSH, Spinner, useMedia } from '../../ui/primitives'
import { useMailAddress, useNameOf, type MailAddress } from './address'
import { counterpart, type NameOf } from './model'
import { Letter, Thread, ThreadState } from './Thread'
import './mail.css'

export { Compose } from './Compose'

const LIST = href({ section: 'mail' })

function useLastMailRoute(): Route {
  const live = useRoute()
  const last = useRef(live)
  if (live.section === 'mail') last.current = live
  return last.current
}

function useThreads(): Conversation[] {
  return useConversations(useShallow((s) => s.list.filter((c) => c.kind === 'email')))
}

const MailRow = memo(function MailRow({ c, to, active, nameOf }: { c: Conversation; to: string; active: boolean; nameOf: NameOf }) {
  const t = useT()
  const locale = useLocale()
  const me = useAuth((s) => s.user?.id ?? null)
  const authorName = useParticipants((s) => (c.lastEmail ? s.byId[c.lastEmail.authorId]?.name : undefined))
  const who = c.lastEmail ? counterpart(c.lastEmail, me, authorName, nameOf) : null
  const subject = c.title || t('mail.noSubject')
  const name = !who ? subject : who.out ? t('mail.toNames', { names: who.names.join(', ') }) : who.names[0]
  const unread = c.unread ?? 0
  return (
    <a href={to} onClick={linkClick} className="nx-room nx-mail__row" aria-current={active ? 'page' : undefined} data-unread={unread > 0 || undefined} data-haptic>
      <Letter label={who?.names[0] ?? subject} size={36} />
      <span className="nx-room__main">
        <span className="nx-room__top">
          <span className="nx-room__title">{name}</span>
          <time className="nx-room__time nx-mono" dateTime={c.lastAtIso}>{listStamp(c.lastAtIso, locale)}</time>
        </span>
        {who && <span className="nx-mail__subject">{subject}</span>}
        <span className="nx-room__bottom">
          <span className="nx-room__preview">{c.preview}</span>
          {unread > 0 && <span className="nx-badge nx-badge--dot" role="img" aria-label={t('chat.unreadCount', { n: unread })} />}
        </span>
      </span>
    </a>
  )
})

/** Where outside mail reaches the person, under the list. */
function AddressNote({ address }: { address: MailAddress }) {
  const t = useT()
  const { done, label, copy } = useCopy()
  if (address === undefined) return <div className="nx-sidebar__foot" />
  if (address === null) return <p className="nx-mail__note">{t('mail.offBody')}</p>
  return (
    <p className="nx-mail__note">
      <span>
        <span>{t('mail.yourAddress')}</span>
        <span className="nx-mono" title={address}>{address}</span>
      </span>
      <IconButton small label={done ? label : t('mail.copyAddress')} onClick={() => copy(address)}>{done === 'copied' ? <ICheck /> : <ICopy />}</IconButton>
    </p>
  )
}

interface ListContext { address: MailAddress; phone: boolean }

const LIST_EDGES: Components<Conversation, ListContext> = {
  Header: ({ context }) => (context.phone ? <div className="nx-sidebar__clear" /> : null),
  Footer: ({ context }) => <AddressNote address={context.address} />,
}

function MailList({ route, phone, onResizeStart }: { route: Route; phone: boolean; onResizeStart?: (e: MouseEvent) => void }) {
  const t = useT()
  const loaded = useConversations((s) => s.loaded)
  const threads = useThreads()
  const address = useMailAddress()
  const nameOf = useNameOf()

  let body: JSX.Element
  if (!loaded) {
    body = <div className="nx-empty nx-mail__blank" aria-busy="true"><Spinner large />{t('mail.loading')}</div>
  } else if (threads.length === 0) {
    body = (
      <div className="nx-mail__blank">
        {phone && <div className="nx-sidebar__clear" />}
        <div className="nx-empty">
          <b>{t(address === null ? 'mail.offTitle' : 'mail.emptyTitle')}</b>
          {address !== null && t('mail.emptyBody')}
        </div>
        <AddressNote address={address} />
      </div>
    )
  } else {
    body = (
      <Virtuoso
        className="nx-sidebar__scroll nx-scroll"
        data={threads}
        computeItemKey={(_, c) => c.id}
        defaultItemHeight={72}
        increaseViewportBy={{ top: 400, bottom: 400 }}
        components={LIST_EDGES}
        context={{ address, phone }}
        itemContent={(_, c) => (
          <div className="nx-sidebar__item">
            <MailRow c={c} to={href({ section: 'mail', id: c.id })} active={!phone && c.id === route.id} nameOf={nameOf} />
          </div>
        )}
      />
    )
  }

  return (
    <aside className="nx-sidebar nx-mail__list" data-phone={phone || undefined} aria-label={t('nav.mail')}>
      {onResizeStart && <ResizeHandle onMouseDown={onResizeStart} />}
      <header className="nx-sidebar__head">
        <MeAvatar phone={phone} />
        {address !== null && (
          <IconButton className="nx-mail__compose" label={t('email.composerNewEmail')} tipPlace="below" ring onClick={() => useApp.getState().openComposeNew()}>
            <ICompose />
          </IconButton>
        )}
      </header>
      <div className="nx-sidebar__body">{body}</div>
    </aside>
  )
}

function Room({ route, phone }: { route: Route; phone: boolean }) {
  const loaded = useConversations((s) => s.loaded)
  const c = useConversations((s) => s.list.find((x) => x.id === route.id && x.kind === 'email'))
  if (c) return <Thread key={c.id} c={c} phone={phone} />
  if (!loaded) return phone ? <ThreadState kind="loading" phone /> : <section className="nx-mail__room" />
  if (!route.id) return <ThreadState kind="pick" phone={phone} />
  return <ThreadState kind="gone" phone={phone} />
}

function Wide({ route }: { route: Route }) {
  const { width, onResizeStart } = useResizableWidth('sidebar:mail', 320, { min: 240, max: 520 })
  const docked = useMedia('(min-width: 1280px)')
  const top = route.stack[route.stack.length - 1]
  const panel = !top ? null : top.kind === 'doc' || top.kind === 'board' ? 'clamp(420px, 42vw, 640px)' : 'max(320px, min(360px, 35vw))'
  const folded = panel !== null && !docked
  return (
    <div className="nx-mail" style={{ gridTemplateColumns: [folded ? null : `${width}px`, 'minmax(0, 1fr)', panel].filter(Boolean).join(' ') }}>
      <div style={{ display: folded ? 'none' : 'contents' }}><MailList route={route} phone={false} onResizeStart={onResizeStart} /></div>
      <Room route={route} phone={false} />
      {panel && <PanelStack />}
    </div>
  )
}

function useEscapeBack(open: boolean): void {
  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && !dialogOpen() && !menuOpen() && getRoute().stack.length === 0) goBack(LIST)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])
}

function Stack({ route }: { route: Route }) {
  const open = route.id !== null
  useEscapeBack(open)
  const swipe = useSwipeBackProps(() => goBack(LIST))
  const listX = useParallax(swipe.x)
  return (
    <>
      <motion.div className="nx-phone__base" style={{ x: open ? listX : 0 }} {...(open ? INERT : {})}>
        <MailList route={route} phone />
      </motion.div>
      <AnimatePresence>
        {open && (
          <motion.div
            key="mail"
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

export function MailSection({ stack }: { stack: boolean }) {
  const route = useLastMailRoute()
  return stack ? <Stack route={route} /> : <Wide route={route} />
}
