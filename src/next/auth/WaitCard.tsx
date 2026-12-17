import { useEffect, useState } from 'react'
import { getServerOrigin, getServerOverride } from '@/api/client'
import { useT } from '@/lib/i18n'
import { elapsed } from '../format'
import { IClock, IServer, IWifiOff } from '../ui/icons'
import { Spinner } from '../ui/primitives'
import { fill, StateCard } from './Card'
import { applyServer, defaultServer, ServerSwitch } from './ServerSwitch'
import type { Wait } from './session'

/** Offline, the server not answering, or the server asking to slow down:
 *  the next try starts by itself, and the person can try now or leave. */
export function WaitCard({ wait, trying, onRetry, onSignOut }: {
  wait: Wait
  trying: boolean
  onRetry: () => void
  onSignOut?: () => void
}) {
  const t = useT()
  const [now, setNow] = useState(Date.now)
  const limited = wait.failure === 'ratelimit'
  useEffect(() => {
    if (!limited) return
    setNow(Date.now())
    const tick = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(tick)
  }, [limited, wait.at])
  const left = Math.max(0, wait.at - now)
  const override = getServerOverride()
  const retry = (primary: boolean) => (
    <button type="button" className={primary ? 'nx-btn nx-btn--primary' : 'nx-btn nx-btn--outline'} onClick={onRetry} disabled={trying || (limited && left > 0)} aria-busy={trying || undefined}>
      {trying && <Spinner />}{t('common.tryAgain')}
    </button>
  )
  const signOut = onSignOut && <button type="button" className="nx-btn nx-btn--outline" onClick={onSignOut}>{t('common.signOut')}</button>
  const status = <p className="nx-entry__status" aria-live="polite"><Spinner />{t('session.waiting')}</p>
  if (wait.failure === 'offline') {
    return (
      <StateCard icon={<IWifiOff />} title={t('session.offlineTitle')} body={t('session.offlineBody')} actions={<>{retry(true)}{signOut}</>}>
        {status}
      </StateCard>
    )
  }
  if (limited) {
    return (
      <StateCard
        icon={<IClock />}
        title={t('session.rateTitle')}
        body={fill((m) => t('session.rateBody', { time: m }), <span className="nx-mono">{elapsed(left)}</span>)}
        actions={<>{retry(true)}{signOut}</>}
      />
    )
  }
  return (
    <StateCard
      icon={<IServer />}
      title={t('session.unreachableTitle')}
      body={fill((m) => t('session.unreachableBody', { server: m }), <b className="nx-mono">{getServerOrigin() || location.origin}</b>)}
      actions={override
        ? <>{retry(false)}<button type="button" className="nx-btn nx-btn--primary" onClick={() => applyServer(null)}>{t('auth.clearOverride')}</button></>
        : <>{retry(true)}{signOut}</>}
    >
      {status}
      {override && <p className="nx-entry__hint">{fill((m) => t('session.clearHint', { server: m }), <span className="nx-mono">{defaultServer()}</span>)}</p>}
      <ServerSwitch />
    </StateCard>
  )
}
