import { lazy, Suspense } from 'react'
import { useT } from '@/lib/i18n'

const ShippingWorkspace = lazy(() => import('@/components/ShippingWorkspace').then((module) => ({ default: module.ShippingWorkspace })))

export function MobileApp() {
  const t = useT()
  return <Suspense fallback={<div className="h-full grid place-items-center text-sm text-ink-400">{t('mapp.openingShip')}</div>}><ShippingWorkspace compact /></Suspense>
}
