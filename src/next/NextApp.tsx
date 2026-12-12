/**
 * The app shell. App.tsx mounts this once the user is signed in; data, auth
 * and WebSocket boot still happen in App.tsx.
 */
import { DesktopApp } from '@/desktop/DesktopApp'
import { MobileApp } from '@/mobile/MobileApp'
import { useIsMobile } from '@/lib/utils'
import { useRouteBridge } from './router'

export function NextApp() {
  const phone = useIsMobile()
  const bound = useRouteBridge(phone)
  if (!bound) return null
  return phone ? <MobileApp /> : <DesktopApp />
}
