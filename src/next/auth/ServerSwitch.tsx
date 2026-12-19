/**
 * Which API server this app talks to: a line at the bottom of the card that
 * opens the presets and an address field (a popover, a sheet on touch).
 * Applying one reloads the page, because the server origin is read once at
 * start and the session belongs to the old server.
 */
import { useId, useState } from 'react'
import { BUILD_SERVER_ORIGIN, getServerOrigin, getServerOverride, setServerOrigin } from '@/api/client'
import { useT, type MessageKey } from '@/lib/i18n'
import { PickerLayer } from '../ui/DateTime'
import { ICheck, IChevronDown, IServer } from '../ui/icons'

const PRESETS: Array<{ label: MessageKey; origin: string }> = [
  { label: 'auth.presetProduction', origin: 'https://api.cumora.ai' },
  { label: 'auth.presetLocalDev', origin: 'http://localhost:5181' },
]

/** "Production", "Same origin" or the address itself; `short` keeps only the host of an address. */
export function useServerName(): (origin: string, short?: boolean) => string {
  const t = useT()
  return (origin, short = false) => {
    if (!origin) return t('auth.sameOrigin')
    const preset = PRESETS.find((p) => p.origin === origin)
    if (preset) return t(preset.label)
    if (!short) return origin
    try { return new URL(origin).host } catch { return origin }
  }
}

export function applyServer(origin: string | null): void {
  setServerOrigin(origin)
  location.reload()
}

/** Where clearing the custom server goes back to. */
export const defaultServer = (): string => BUILD_SERVER_ORIGIN || location.origin

export function ServerSwitch() {
  const t = useT()
  const id = useId()
  const name = useServerName()
  const [at, setAt] = useState<DOMRect | null>(null)
  const [custom, setCustom] = useState('')
  const current = getServerOrigin()
  const override = getServerOverride()
  const use = () => { if (custom.trim()) applyServer(custom.trim()) }
  return (
    <>
      <button
        type="button"
        className="nx-srv"
        aria-haspopup="dialog"
        aria-expanded={at !== null}
        aria-controls={at ? id : undefined}
        onClick={(e) => setAt(at ? null : e.currentTarget.getBoundingClientRect())}
      >
        <IServer />
        <span>{t('auth.serverLine', { name: name(current, true) })}</span>
        <IChevronDown />
      </button>
      <PickerLayer id={id} at={at} label={t('auth.apiServer')} onClose={() => setAt(null)}>
        <div className="nx-srv__panel">
          <p className="nx-srv__title">{t('auth.apiServer')}</p>
          <p className="nx-srv__note">{t('auth.serverNow')} <span className="nx-mono">{name(current) === current || !current ? name(current) : `${name(current)} · ${current}`}</span></p>
          {PRESETS.map((p) => (
            <button key={p.origin} type="button" className="nx-menu__item" tabIndex={0} onClick={() => (p.origin === current ? setAt(null) : applyServer(p.origin))}>
              {p.origin === current ? <ICheck /> : <span className="nx-popbtn__blank" />}
              <span className="nx-menu__text">{t(p.label)}</span>
              <span className="nx-menu__detail nx-mono">{p.origin}</span>
            </button>
          ))}
          <form className="nx-srv__row" onSubmit={(e) => { e.preventDefault(); use() }}>
            <input
              className="nx-input nx-mono"
              type="url"
              value={custom}
              onChange={(e) => setCustom(e.target.value)}
              placeholder="https://chat.example.com"
              aria-label={t('auth.serverAddress')}
            />
            <button type="submit" className="nx-btn nx-btn--primary" disabled={!custom.trim()}>{t('common.use')}</button>
          </form>
          {override && (
            <button type="button" className="nx-menu__item nx-menu__item--danger" onClick={() => applyServer(null)}>
              <span className="nx-popbtn__blank" />
              <span className="nx-menu__text">{t('auth.clearOverride')}</span>
            </button>
          )}
          <p className="nx-srv__note">{t('auth.serverReload')}</p>
        </div>
      </PickerLayer>
    </>
  )
}
