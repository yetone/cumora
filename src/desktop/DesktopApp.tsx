import { lazy, Suspense } from 'react'
import { useDevtools } from '@/stores/devtools'
import { WhispersView } from './WhispersView'
import { ConveneView } from './ConveneView'
import { ObservabilityView } from './ObservabilityView'
import { useT } from '@/lib/i18n'

const ShippingView = lazy(() => import('./ShippingView').then((module) => ({ default: module.ShippingView })))

export function DesktopApp({ section }: { section: 'whispers' | 'convene' | 'shipping' | 'observability' }) {
  const t = useT()
  const devtoolsEnabled = useDevtools((s) => s.enabled)
  return (
    <div className="grid h-full min-h-0 overflow-hidden bg-cloud">
      {section === 'whispers' && <WhispersView />}
      {section === 'convene' && <ConveneView />}
      {section === 'shipping' && <Suspense fallback={<div className="h-full grid place-items-center text-sm text-ink-400">{t('desktop.openingShip')}</div>}><ShippingView /></Suspense>}
      {section === 'observability' && devtoolsEnabled && <ObservabilityView />}
    </div>
  )
}
