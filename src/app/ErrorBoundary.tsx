import { Component, type ErrorInfo, type ReactNode } from 'react'
import { useT } from '@/lib/i18n'
import { EntryPage, StateCard } from './auth/Card'
import { IAlert } from './ui/icons'

interface State { error: Error | null; resetKey: number }

/** Catches a crash in the screen under it and offers to draw it again
 *  (remounting it, which keeps the session) or to reload the page. */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  state: State = { error: null, resetKey: 0 }

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[ErrorBoundary] caught', error, info.componentStack)
  }

  render(): ReactNode {
    const { error, resetKey } = this.state
    if (error) return <ErrorScreen error={error} onReset={() => this.setState({ error: null, resetKey: resetKey + 1 })} />
    return <div key={resetKey}>{this.props.children}</div>
  }
}

function ErrorScreen({ error, onReset }: { error: Error; onReset: () => void }) {
  const t = useT()
  return (
    <EntryPage>
      <StateCard
        icon={<IAlert />}
        tone="bad"
        title={t('errorBoundary.somethingCracked')}
        body={t('errorBoundary.fallbackBody')}
        detail={<pre className="nx-entry__error">{error.message || String(error)}</pre>}
        actions={(
          <>
            <button type="button" className="nx-btn nx-btn--primary" onClick={onReset}>{t('errorBoundary.resetView')}</button>
            <button type="button" className="nx-btn nx-btn--outline" onClick={() => window.location.reload()}>{t('errorBoundary.reload')}</button>
          </>
        )}
      />
    </EntryPage>
  )
}
