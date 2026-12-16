import { useDevtools } from '@/stores/devtools'
import { ObservabilityView } from './ObservabilityView'

export function DesktopApp() {
  const devtoolsEnabled = useDevtools((s) => s.enabled)
  return (
    <div className="grid h-full min-h-0 overflow-hidden bg-cloud">
      {devtoolsEnabled && <ObservabilityView />}
    </div>
  )
}
