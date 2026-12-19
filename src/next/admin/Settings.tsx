/**
 * The server's sign-up switches. Each saves at once; a switch is locked
 * while its save runs, so a double click never races the server.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { adminApi, type AdminSettings } from '@/admin/api'
import { useT } from '@/lib/i18n'
import { Block, ErrorLine, errorText, List, OffOnRow, SkeletonRows } from '../sections/me/parts'

export function SettingsPage() {
  const t = useT()
  const [settings, setSettings] = useState<AdminSettings | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState<keyof AdminSettings | null>(null)
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const load = useCallback(() => {
    setLoadError(null)
    adminApi.settings().then((s) => { if (alive.current) setSettings(s) }, (e) => { if (alive.current) setLoadError(errorText(e)) })
  }, [])
  useEffect(load, [load])
  const flip = async (key: keyof AdminSettings, on: boolean) => {
    if (busy) return
    setBusy(key)
    setError(null)
    try {
      const next = await adminApi.setSettings({ [key]: on })
      if (alive.current) setSettings(next)
    } catch (e) {
      if (alive.current) setError(errorText(e))
    } finally {
      if (alive.current) setBusy(null)
    }
  }
  return (
    <div className="nx-adm-scroll nx-scroll">
      <div className="nx-adm-col nx-adm-col--narrow">
        <Block title={t('admin.set.group')} hint={t('admin.set.note')}>
          {loadError ? <ErrorLine message={loadError} onRetry={load} /> : !settings ? <SkeletonRows n={2} /> : (
            <List>
              <OffOnRow
                label={t('admin.set.waitlist')}
                hint={t('admin.set.waitlistHint')}
                on={settings.waitlist_enabled}
                busy={busy === 'waitlist_enabled'}
                disabled={busy !== null}
                onChange={(v) => void flip('waitlist_enabled', v)}
              />
              <OffOnRow
                label={t('admin.set.paused')}
                hint={t('admin.set.pausedHint')}
                on={settings.signups_paused}
                busy={busy === 'signups_paused'}
                disabled={busy !== null}
                onChange={(v) => void flip('signups_paused', v)}
              />
            </List>
          )}
          {error && <ErrorLine message={error} />}
        </Block>
      </div>
    </div>
  )
}
