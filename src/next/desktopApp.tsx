/**
 * Ways from the web to the desktop app: open it through its URL scheme, or
 * download it.
 */
import { useT } from '@/lib/i18n'

/** Opens the desktop app through its URL scheme. A browser without the app
 *  installed does nothing, and the page stays for the download. */
export function openDesktopApp(url = 'cumora://open'): void {
  try { location.href = url } catch { /* no handler for the scheme */ }
}

const DOWNLOAD_OPEN = 'https://cumora.ai/?download=1#download'
const DOWNLOAD_GATED = 'https://cumora.ai/#download'

/** The desktop download, labelled for the visitor's system. `gated` sends a
 *  visitor with no claim yet through the marketing site's waitlist. */
export function DownloadLink({ gated = false }: { gated?: boolean }) {
  const t = useT()
  const ua = navigator.userAgent
  const label = /Mac OS X|Macintosh/i.test(ua) && !/iPhone|iPad/i.test(ua) ? t('download.forMac')
    : /Windows/i.test(ua) ? t('download.forWindows')
      : /Linux/i.test(ua) && !/Android/i.test(ua) ? t('download.forLinux')
        : t('download.generic')
  return <a className="nx-link" href={gated ? DOWNLOAD_GATED : DOWNLOAD_OPEN}>{label}</a>
}

