/**
 * Where the server's sign-in callback sends a new visitor while the waitlist
 * is on (`?waitlist=1&email=`), and a suspended account
 * (`#suspended=1&email=&reason=`). Each reads its signal once and takes it
 * out of the address bar, so OK (a reload) goes back to the normal start.
 */
import { useT } from '@/lib/i18n'
import { IBan, IClock } from '../ui/icons'
import { DownloadLink } from '../desktopApp'
import { EntryPage, fill, StateCard } from './Card'

export function consumeWaitlistFragment(): { email: string | null } | null {
  const search = new URLSearchParams(location.search)
  const hash = new URLSearchParams(location.hash.replace(/^#/, ''))
  const fromQuery = search.get('waitlist') === '1'
  if (!fromQuery && hash.get('waitlist') !== '1') return null
  const email = fromQuery ? search.get('email') : hash.get('email')
  search.delete('waitlist')
  search.delete('email')
  const q = search.toString()
  history.replaceState(history.state, '', location.pathname + (q ? `?${q}` : ''))
  return { email }
}

export function consumeSuspendedFragment(): { email: string | null; reason: string | null } | null {
  const params = new URLSearchParams(location.hash.replace(/^#/, ''))
  if (params.get('suspended') !== '1') return null
  history.replaceState(history.state, '', location.pathname + location.search)
  return { email: params.get('email'), reason: params.get('reason') }
}

const ok = (label: string) => <button type="button" className="nx-btn nx-btn--primary" onClick={() => location.reload()}>{label}</button>

export function WaitlistScreen({ email }: { email: string | null }) {
  const t = useT()
  const shown = email ?? t('waitlist.confirmedEmailFallback')
  return (
    <EntryPage>
      <StateCard
        icon={<IClock />}
        title={t('waitlist.confirmedTitle')}
        body={(
          <>
            {fill((m) => t('waitlist.confirmedBody', { email: m }), <b className="nx-mono">{shown}</b>)}
            <br />
            {fill((m) => t('waitlist.confirmedFooter', { link: m }), <DownloadLink />)}
          </>
        )}
        actions={ok(t('waitlist.confirmedDone'))}
      />
    </EntryPage>
  )
}

export function SuspendedScreen({ email, reason }: { email: string | null; reason: string | null }) {
  const t = useT()
  const shown = email ?? t('waitlist.suspendedEmailFallback')
  return (
    <EntryPage>
      <StateCard
        icon={<IBan />}
        tone="bad"
        title={t('waitlist.suspendedTitle')}
        body={fill((m) => t('waitlist.suspendedBody', { email: m }), <b className="nx-mono">{shown}</b>)}
        detail={(
          <>
            {reason && (
              <div className="nx-entry__quote" role="note">
                {t('waitlist.suspendedReasonLabel')}
                <p>{reason}</p>
              </div>
            )}
            <p className="nx-entry__hint">{t('waitlist.suspendedFooter')}</p>
          </>
        )}
        actions={ok(t('waitlist.suspendedDone'))}
      />
    </EntryPage>
  )
}
