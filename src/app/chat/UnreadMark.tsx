/**
 * The marks of what waits for the person: unread messages, mentions and open
 * questions. A question past the person's limit (oldAsks.ts) moves from red to
 * a gray hourglass while the screen stays open: the marks follow the clock.
 */
import { useLocale, useT } from '@/lib/i18n'
import { usePrefs } from '@/stores/preferences'
import { useAtNow } from '../hooks'
import { unreadBadge } from '../shellState'
import { IHourglass } from '../ui/icons'
import { useTooltip } from '../ui/primitives'
import { ageText, countOld, OLD_ASKS, oldAsksOf, redFor } from './oldAsks'

const cls = (...c: (string | false | undefined)[]) => ['nx-badge', ...c].filter(Boolean).join(' ')

function useOldCount(times: readonly string[]): number {
  const limit = usePrefs((s) => redFor(oldAsksOf(s.prefs[OLD_ASKS])))
  return useAtNow((now) => countOld(times, limit, now), limit !== Infinity && times.length > 0)
}

function OldMark({ label, n, className }: { label: 'ask.old' | 'chats.oldAsks'; n: number; className?: string }) {
  const t = useT()
  const locale = useLocale()
  const age = usePrefs((s) => ageText(oldAsksOf(s.prefs[OLD_ASKS]), locale))
  const text = t(label, { age, n })
  const tip = useTooltip(text)
  // The empty title keeps a tile's own title from covering the tooltip.
  return <span role="img" aria-label={text} title="" className={cls('nx-badge--old', className)} {...tip}><IHourglass /></span>
}

/** The list marks unread rooms with a dot, whose count is for screen readers,
 *  and rooms that mention the person or hold open questions for them with a
 *  red count in its place. Old questions leave that count and stay as an
 *  hourglass beside it. */
export function UnreadMark({ unread, alerts, asks, tone, className }: {
  unread: number
  /** Mentions and open questions, old ones too. */
  alerts: number
  /** When each of those questions was asked. */
  asks: readonly string[]
  tone?: 'muted' | 'fresh'
  className?: string
}) {
  const t = useT()
  const old = useOldCount(asks)
  const red = alerts - old
  return (
    <>
      {old > 0 && <OldMark label="chats.oldAsks" n={old} className={className} />}
      {red > 0
        ? <span role="img" className={cls('nx-badge--alert', className)} aria-label={t('chats.alertCount', { n: red })}>{unreadBadge(red)}</span>
        : unread > 0 && <span role="img" aria-label={t('chat.unreadCount', { n: unread })} className={cls('nx-badge--dot', tone && `nx-badge--${tone}`, className)} />}
    </>
  )
}

/** What the status line of an open question card starts with. */
export function AskMark({ askedAt }: { askedAt: string }) {
  return useOldCount([askedAt]) > 0 ? <OldMark label="ask.old" n={1} /> : <span className="nx-ask__dot" aria-hidden />
}
