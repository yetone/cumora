/**
 * The marks of what waits for the person: unread messages, mentions and open
 * questions. A question past the person's limit (oldAsks.ts) moves from red to
 * a gray hourglass while the screen stays open: the marks follow the clock.
 */
import { useLocale, useT } from '@/lib/i18n'
import { useConversations } from '@/stores/conversations'
import { usePrefs } from '@/stores/preferences'
import type { PublicAsk } from '@/types'
import { useAtNow } from '../hooks'
import { unreadBadge } from '../shellState'
import { IHourglass } from '../ui/icons'
import { useTooltip } from '../ui/primitives'
import { ageText, countOld, OLD_ASKS, oldAsksOf, redFor } from './oldAsks'

const cls = (...c: (string | false | undefined)[]) => ['nx-badge', ...c].filter(Boolean).join(' ')

function useOldCount(times: readonly string[]): number {
  const limit = usePrefs((s) => redFor(oldAsksOf(s.prefs[OLD_ASKS])))
  const old = (now: number) => countOld(times, limit, now)
  // The clock runs only while one of them can still turn old.
  return useAtNow(old, limit !== Infinity && old(Date.now()) < times.length)
}

function useAge(): string {
  const locale = useLocale()
  const stored = usePrefs((s) => s.prefs[OLD_ASKS])
  return ageText(oldAsksOf(stored), locale)
}

function OldMark({ n, className }: { n: number; className?: string }) {
  const t = useT()
  const text = t('chats.oldAsks', { age: useAge(), n })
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
      {old > 0 && <OldMark n={old} className={className} />}
      {red > 0
        ? <span role="img" className={cls('nx-badge--alert', className)} aria-label={t('chats.alertCount', { n: red })}>{unreadBadge(red)}</span>
        : unread > 0 && <span role="img" aria-label={t('chat.unreadCount', { n: unread })} className={cls('nx-badge--dot', tone && `nx-badge--${tone}`, className)} />}
    </>
  )
}

/** What an open question card needs, on its status line. Of an old question the
 *  line also says why it is gray, because touch shows no tooltip. */
export function AskNeeds({ card, needs }: { card: PublicAsk; needs: string }) {
  const t = useT()
  const age = useAge()
  // An older server sends no times, so its chat list keeps the question red.
  const dated = useConversations((s) => !!s.list.find((c) => c.id === card.conversationId)?.openAskTimes)
  const old = useOldCount(dated ? [card.createdAt] : []) > 0
  return old
    ? <><span className="nx-badge nx-badge--old" aria-hidden><IHourglass /></span>{needs} · {t('ask.old', { age })}</>
    : <><span className="nx-ask__dot" aria-hidden />{needs}</>
}
