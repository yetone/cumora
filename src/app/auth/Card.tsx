/**
 * The frame every screen before or outside the app shares: a 340px card in
 * the middle of the window, an optional header row with the viewer's avatar,
 * and the desktop app's title strip.
 */
import type { ReactNode } from 'react'
import { api } from '@/api/client'
import { useT } from '@/lib/i18n'
import { useAuth } from '@/stores/auth'
import { useMeParticipant } from '../shellState'
import { ownTitleBar, TitleStrip } from '../TitleStrip'
import { Avatar } from '../ui/Avatar'
import { IExit } from '../ui/icons'
import { Mascot, type MascotMood } from '../ui/Mascot'
import { Menu, Spinner, useMenu, type MenuItem } from '../ui/primitives'
import '../styles/entry.css'

export function EntryPage({ head, children, busy }: { head?: ReactNode; children: ReactNode; busy?: boolean }) {
  return (
    <main className="nx-entry">
      {ownTitleBar && <TitleStrip />}
      {head && <header className="nx-entry__head">{head}</header>}
      <div className="nx-entry__center nx-scroll" aria-busy={busy || undefined}>
        <div className="nx-entry__card">{children}</div>
      </div>
    </main>
  )
}

/** The 56px mascot at the top of a card: waving where it greets someone
 *  signing in or invited, idle elsewhere. */
export function AppMark({ mood }: { mood?: MascotMood }) {
  return <Mascot mood={mood} height={56} />
}

/** A state of a screen: its icon (or a spinner), a title, a line, more
 *  about it (`detail`), its buttons, then what follows them (`children`). */
export function StateCard({ icon, tone, title, body, detail, actions, children }: {
  icon: ReactNode | 'spin'
  tone?: 'bad'
  title: string
  body?: ReactNode
  detail?: ReactNode
  actions?: ReactNode
  children?: ReactNode
}) {
  return (
    <>
      <span className="nx-entry__mark" data-tone={tone}>{icon === 'spin' ? <Spinner large /> : icon}</span>
      <h1 className="nx-entry__title">{title}</h1>
      {body && <p className="nx-entry__sub">{body}</p>}
      {detail}
      {actions && <div className="nx-entry__acts">{actions}</div>}
      {children}
    </>
  )
}

/** Puts `node` where `{slot}` stands in a translated sentence. */
export function fill(text: (marker: string) => string, node: ReactNode): ReactNode {
  const [before, after] = text('\u0000').split('\u0000')
  return <>{before}{node}{after}</>
}

/** Sets the [bracketed] parts of a translated line in mono: names to type,
 *  numbers. Translations hold brackets, never markup. */
export function marked(text: string): ReactNode {
  return text.split(/\[([^\]]+)\]/).map((part, i) => (i % 2 ? <span key={i} className="nx-mono">{part}</span> : part))
}

/** Signs out without waiting for the server, which may be the thing that
 *  does not answer; the revoke request still goes out with the old token. */
export function signOutHere(): void {
  void api.authLogout().catch(() => {})
  useAuth.getState().clear()
}

/** The signed-in viewer's avatar at the left of the header row; it opens a
 *  menu (a sheet on touch) with `items`, then Sign out. */
export function EntryAvatar({ items = [] }: { items?: MenuItem[] }) {
  const t = useT()
  const me = useMeParticipant()
  const menu = useMenu()
  return (
    <>
      <button type="button" className="nx-self" aria-label={me.name} aria-haspopup="menu" onClick={(e) => menu.toggleFrom(e.currentTarget)}>
        <Avatar p={me} size={32} />
      </button>
      <Menu
        open={menu.open}
        anchor={menu.anchor}
        onClose={menu.close}
        entries={[
          { label: me.name },
          ...items,
          ...(items.length > 0 ? ['sep' as const] : []),
          { key: 'signout', label: t('common.signOut'), icon: <IExit />, danger: true, onSelect: signOutHere },
        ]}
      />
    </>
  )
}
