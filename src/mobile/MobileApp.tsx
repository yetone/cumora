import { lazy, Suspense } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useT } from '@/lib/i18n'
import { MobileWhispersList, MobileWhisperRoom } from './MobileWhispers'
import { MobileConvene } from './MobileConvene'
import { useSwipeBackProps } from './useSwipeBack'
import { goBack, href, navigate, useRoute } from '@/next/router'
import { useParallax } from '@/next/hooks'
import { SPRING_PUSH } from '@/next/ui/primitives'

const ShippingWorkspace = lazy(() => import('@/components/ShippingWorkspace').then((module) => ({ default: module.ShippingWorkspace })))

function Whispers() {
  const route = useRoute()
  const whisperId = route.section === 'whispers' ? route.id : null
  const setWhisperId = (id: string | null) => {
    if (id) navigate(href({ section: 'whispers', id }))
    else goBack(href({ section: 'whispers' }))
  }
  const whisperSwipe = useSwipeBackProps(() => setWhisperId(null))
  const whisperListPeekX = useParallax(whisperSwipe.x)
  return (
    <>
      <motion.div
        className="absolute inset-0 isolate"
        style={{
          x: whisperId !== null ? whisperListPeekX : 0,
          zIndex: 0,
          willChange: 'transform',
        }}
      >
        <MobileWhispersList onSelect={setWhisperId} />
      </motion.div>
      <AnimatePresence>
        {whisperId !== null && (
          <motion.div key={`wh-room-${whisperId}`} className="absolute inset-0"
            initial={{ x: '100%' }} animate={{ x: 0 }} exit={{ x: '100%' }}
            transition={SPRING_PUSH}
            {...whisperSwipe.props}
            style={{ ...whisperSwipe.props.style, background: 'var(--paper)', zIndex: 1 }}>
            <MobileWhisperRoom pairId={whisperId} onBack={() => setWhisperId(null)} />
          </motion.div>
        )}
      </AnimatePresence>
    </>
  )
}

export function MobileApp({ section }: { section: 'whispers' | 'convene' | 'shipping' }) {
  const t = useT()
  if (section === 'convene') return <MobileConvene />
  if (section === 'shipping') {
    return <Suspense fallback={<div className="h-full grid place-items-center text-sm text-ink-400">{t('mapp.openingShip')}</div>}><ShippingWorkspace compact /></Suspense>
  }
  return <Whispers />
}
