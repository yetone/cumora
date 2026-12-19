/**
 * The desktop app's update: a banner while an update is available, coming
 * down or ready, and a dialog with both versions, the release notes, the
 * download's progress and Restart. The state comes from the Electron bridge
 * (electron-updater): idle, checking, available, downloading, downloaded or
 * error; `unsupported` in a browser and in builds without auto-update.
 */
import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import type { AppUpdateInfo, AutoUpdateStatus, UpdateReleasePayload } from '@/lib/runtime'
import { useT } from '@/lib/i18n'
import { bytes } from './format'
import { ICheck, IDownload, IX } from './ui/icons'
import { Dialog, IconButton, Spinner } from './ui/primitives'
import './styles/notify.css'

export function useUpdater() {
  const [appInfo, setAppInfo] = useState<AppUpdateInfo | null>(null)
  const [status, setStatus] = useState<AutoUpdateStatus>({ status: 'idle' })
  const [releaseInfo, setReleaseInfo] = useState<UpdateReleasePayload | null>(null)

  useEffect(() => {
    const bridge = window.cumora?.update
    if (!bridge) {
      setStatus({ status: 'unsupported', detail: 'browser mode' })
      return
    }
    let alive = true
    void (async () => {
      try {
        const info = await bridge.getAppInfo()
        if (!alive) return
        setAppInfo(info)
        setStatus(info.autoUpdateStatus)
        const release = await bridge.getInfo()
        if (alive && release) setReleaseInfo(release)
      } catch (e) {
        if (alive) setStatus({ status: 'error', detail: e instanceof Error ? e.message : String(e) })
      }
    })()
    const off = bridge.onStatus((payload) => {
      setStatus(payload)
      if (payload.status === 'update-available' || payload.status === 'update-downloaded') {
        void bridge.getInfo().then((r) => { if (alive && r) setReleaseInfo(r) })
      }
    })
    return () => { alive = false; off?.() }
  }, [])

  const check = useCallback(async () => { await window.cumora?.update?.check() }, [])
  const download = useCallback(async () => { await window.cumora?.update?.download() }, [])
  const install = useCallback(async () => { await window.cumora?.update?.install() }, [])
  return { appInfo, status, releaseInfo, check, download, install }
}

const progressOf = (s: AutoUpdateStatus) => `${(s.percent ?? 0).toFixed(0)}% · ${bytes(s.transferred ?? 0)} / ${bytes(s.total ?? 0)}`
const bar = (s: AutoUpdateStatus) => ({ '--nx-progress': (s.percent ?? 0) / 100 }) as CSSProperties

/** Shown while an update is available, downloading or ready, until closed. */
export function UpdateBanner({ onOpen }: { onOpen: () => void }) {
  const t = useT()
  const { status, releaseInfo, download, install } = useUpdater()
  const [dismissed, setDismissed] = useState(false)
  const kind = status.status
  if (dismissed || (kind !== 'update-available' && kind !== 'downloading' && kind !== 'update-downloaded')) return null
  const version = status.version ?? releaseInfo?.version ?? ''
  const close = <IconButton label={t('updater.bannerDismiss')} small onClick={() => setDismissed(true)}><IX /></IconButton>
  return (
    <div className="nx-update" role="status" aria-busy={kind === 'downloading' || undefined}>
      {kind === 'downloading' ? <Spinner /> : kind === 'update-downloaded' ? <ICheck /> : <IDownload />}
      <b>{kind === 'update-downloaded' ? t('updater.bannerUpdateReady') : kind === 'downloading' ? t('updater.bannerUpdating') : t('updater.bannerNewAvailable')}</b>
      {version && kind !== 'downloading' && <span className="nx-update__muted nx-mono">{version}</span>}
      {kind === 'downloading' && (
        <>
          <span className="nx-update__bar" style={bar(status)} aria-hidden><i /></span>
          <span className="nx-update__muted nx-mono">{(status.percent ?? 0).toFixed(0)}%</span>
        </>
      )}
      <span className="nx-update__grow" />
      {kind !== 'update-downloaded' && <button type="button" className="nx-btn nx-btn--sm nx-btn--outline" onClick={onOpen}>{t('updater.bannerView')}</button>}
      {kind === 'update-available' && <button type="button" className="nx-btn nx-btn--sm nx-btn--primary" onClick={() => void download()}>{t('updater.bannerUpdate')}</button>}
      {kind === 'update-downloaded' && <button type="button" className="nx-btn nx-btn--sm nx-btn--primary" onClick={() => void install()}>{t('updater.bannerRestart')}</button>}
      {kind !== 'downloading' && close}
    </div>
  )
}

export function UpdaterDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const t = useT()
  const { appInfo, status, releaseInfo, check, download, install } = useUpdater()
  const notes = useMemo(() => (releaseInfo?.releaseNotes ? formatNotes(releaseInfo.releaseNotes) : null), [releaseInfo?.releaseNotes])
  const kind = status.status
  const unsupported = kind === 'unsupported' || appInfo?.autoUpdateSupported === false
  const moving = kind === 'update-available' || kind === 'downloading' || kind === 'update-downloaded'
  const line = unsupported ? t('updater.unsupported')
    : kind === 'checking' ? t('updater.checkingUpdates')
      : kind === 'update-available' ? t('updater.newVersionReady')
        : kind === 'downloading' ? t('updater.downloadingUpdate')
          : kind === 'update-downloaded' ? t('updater.updateDownloaded')
            : kind === 'error' ? t('updater.checkFailed')
              : t('updater.latestVersion')
  let primary: ReactNode = null
  if (!unsupported && (kind === 'idle' || kind === 'update-not-available' || kind === 'error')) primary = <button type="button" className="nx-btn nx-btn--primary" onClick={() => void check()}>{t('updater.checkAgain')}</button>
  if (kind === 'checking') primary = <button type="button" className="nx-btn nx-btn--primary" disabled aria-busy><Spinner />{t('updater.checkingEllipsis')}</button>
  if (kind === 'update-available') primary = <button type="button" className="nx-btn nx-btn--primary" onClick={() => void download()}>{t('updater.download')}</button>
  if (kind === 'downloading') primary = <button type="button" className="nx-btn nx-btn--primary" disabled aria-busy><Spinner />{t('updater.downloadingEllipsis')}</button>
  if (kind === 'update-downloaded') primary = <button type="button" className="nx-btn nx-btn--primary" onClick={() => void install()}>{t('updater.restartNow')}</button>
  return (
    <Dialog open={open} onClose={onClose} title={t('updater.title')}>
      <p className="nx-update__line">{line}</p>
      <p className="nx-update__versions nx-mono">
        <span>{appInfo?.version ?? '—'}</span>
        {moving && <>{' → '}<b>{status.version ?? releaseInfo?.version ?? '—'}</b></>}
      </p>
      {notes && (
        <div className="nx-update__notes">
          <p className="nx-update__label">{t('updater.whatsNew')}</p>
          <div className="nx-update__box nx-scroll">{notes}</div>
        </div>
      )}
      {kind === 'downloading' && (
        <div aria-busy="true">
          <p className="nx-update__label nx-update__split"><span>{t('updater.downloadingLabel')}</span><span className="nx-mono">{progressOf(status)}</span></p>
          <span className="nx-update__bar nx-update__bar--wide" style={bar(status)} aria-hidden><i /></span>
        </div>
      )}
      {kind === 'update-downloaded' && <p className="nx-update__ok"><ICheck />{t('updater.readyToInstall')}</p>}
      {kind === 'error' && status.detail && <p className="nx-update__error nx-mono">{status.detail}</p>}
      <div className="nx-update__foot">
        <button type="button" className="nx-btn nx-btn--outline" onClick={onClose}>{kind === 'update-downloaded' ? t('updater.laterAction') : t('updater.closeAction')}</button>
        {primary}
      </div>
    </Dialog>
  )
}

/** Release notes as text: headings in bold, list items with a bullet. */
function formatNotes(notes: string): ReactNode {
  return notes.split('\n').map((raw, key) => {
    const line = raw.trimEnd()
    if (!line.trim()) return <span key={key} className="nx-update__gap" />
    if (/^#{1,6}\s+/.test(line)) return <b key={key}>{line.replace(/^#{1,6}\s+/, '')}</b>
    if (/^[-*•]\s+/.test(line)) return <span key={key} className="nx-update__item">{line.replace(/^[-*•]\s+/, '')}</span>
    return <span key={key}>{line}</span>
  })
}
