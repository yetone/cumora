import { lazy, Suspense } from 'react'
import { useT } from '@/lib/i18n'
import { MobileConvene } from './MobileConvene'

const ShippingWorkspace = lazy(() => import('@/components/ShippingWorkspace').then((module) => ({ default: module.ShippingWorkspace })))

export function MobileApp({ section }: { section: 'convene' | 'shipping' }) {
  const t = useT()
  if (section === 'convene') return <MobileConvene />
  return <Suspense fallback={<div className="h-full grid place-items-center text-sm text-ink-400">{t('mapp.openingShip')}</div>}><ShippingWorkspace compact /></Suspense>
}
