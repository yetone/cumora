import { useState } from 'react'
import { useT } from '@/lib/i18n'
import { isCapacitor, isElectron } from '@/lib/runtime'
import { DownloadLink, openDesktopApp } from '../desktopApp'
import { IDownload, IX } from '../ui/icons'
import { IconButton } from '../ui/primitives'

const HIDDEN_KEY = 'cumora.get-app-line'

function hiddenBefore(): boolean {
  try { return localStorage.getItem(HIDDEN_KEY) === 'hidden' } catch { return false }
}

/** In a browser, the chat list offers the desktop app (open it, or download
 *  it) until the person closes the offer on this device. */
export function GetAppLine() {
  const t = useT()
  const [hidden, setHidden] = useState(() => isElectron || isCapacitor || hiddenBefore())
  if (hidden) return null
  const hide = () => {
    try { localStorage.setItem(HIDDEN_KEY, 'hidden') } catch { /* storage off: it shows again next time */ }
    setHidden(true)
  }
  return (
    <aside className="nx-getapp" aria-label={t('web.getAppTitle')}>
      <p className="nx-getapp__head">
        <IDownload />
        <b>{t('web.getAppTitle')}</b>
        <IconButton label={t('common.close')} small onClick={hide}><IX /></IconButton>
      </p>
      <p className="nx-getapp__acts">
        <button type="button" className="nx-btn nx-btn--sm nx-btn--outline" onClick={() => openDesktopApp()}>{t('web.openInApp')}</button>
        <DownloadLink />
      </p>
    </aside>
  )
}
