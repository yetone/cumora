import type { MouseEvent as ReactMouseEvent } from 'react'
import { useLocaleStore, useT } from '@/lib/i18n'
import { isElectron, isMac, isWindows, trafficLightInset } from '@/lib/runtime'

/** The title strip exists where the desktop app draws its own window frame. */
export const ownTitleBar = isElectron && (isMac || isWindows)

/** What you drag the window by. It keeps clear of the macOS traffic lights and
 *  holds the App and Edit menus on Windows, whose title bar it replaces. */
export function TitleStrip() {
  const t = useT()
  const locale = useLocaleStore((s) => s.locale)
  const showMenu = (menu: 'app' | 'edit', e: ReactMouseEvent<HTMLButtonElement>) => {
    const r = e.currentTarget.getBoundingClientRect()
    void window.cumora?.window?.showMenu({ menu, locale, x: r.left, y: r.bottom })
  }
  return (
    <div className="nx-titlestrip" style={{ paddingLeft: Math.max(8, trafficLightInset) }}>
      {isWindows && (
        <>
          <button type="button" className="nx-titlestrip__menu" aria-haspopup="menu" onClick={(e) => showMenu('app', e)}>{t('common.applicationMenu')}</button>
          <button type="button" className="nx-titlestrip__menu" aria-haspopup="menu" onClick={(e) => showMenu('edit', e)}>{t('common.editMenu')}</button>
        </>
      )}
    </div>
  )
}
