/**
 * General: theme and language for this device, the motion and live-hint
 * preferences that follow the account, and developer mode under Advanced.
 */
import { useEffect, useState } from 'react'
import { setDevModeEnabled } from '@/api/client'
import { detectLocale, LOCALES, useLocaleStore, useT, type Locale, type MessageKey } from '@/lib/i18n'
import { useAppearanceStore, type Appearance } from '@/lib/theme'
import { useDevtools } from '@/stores/devtools'
import { Advanced, chooseLocale, errorText, List, localeLabel, OffOnRow, PopUp, PrefRow, PrefsGate, Row, Seg, useAutoLocale } from './parts'

const APPEARANCE: Record<Appearance, MessageKey> = {
  system: 'common.appearance.system',
  light: 'common.appearance.light',
  dark: 'common.appearance.dark',
}

/** "System · English": what the group's row shows as its current value. */
export function useGeneralValue(): string {
  const t = useT()
  const appearance = useAppearanceStore((s) => s.appearance)
  const locale = useLocaleStore((s) => s.locale)
  const auto = useAutoLocale()
  return `${t(APPEARANCE[appearance])} · ${auto ? t('me.language.auto') : localeLabel(locale)}`
}

function DeveloperRow() {
  const t = useT()
  const enabled = useDevtools((s) => s.enabled)
  const localDev = useDevtools((s) => s.localDev)
  const setDevMode = useDevtools((s) => s.setDevMode)
  const [pending, setPending] = useState<boolean | null>(null)
  const [error, setError] = useState<string | null>(null)
  const toggle = async (next: boolean) => {
    setPending(next)
    setError(null)
    try {
      await setDevMode(next)
    } catch (e) {
      // setDevMode writes the device flag before asking the server; undo it.
      setDevModeEnabled(!next)
      setError(t('me.saveFailed', { error: errorText(e) }))
    } finally {
      setPending(null)
    }
  }
  return (
    <Advanced changed={enabled && !localDev}>
      <List>
        <OffOnRow
          label={t('me.dev.mode')}
          hint={t(localDev ? 'me.dev.local' : 'me.dev.hint')}
          on={pending ?? enabled}
          disabled={localDev}
          busy={pending !== null}
          error={error}
          onChange={(v) => void toggle(v)}
        />
      </List>
    </Advanced>
  )
}

export function GeneralPage() {
  const t = useT()
  const appearance = useAppearanceStore((s) => s.appearance)
  const setAppearance = useAppearanceStore((s) => s.setAppearance)
  const locale = useLocaleStore((s) => s.locale)
  const auto = useAutoLocale()
  const canDev = useDevtools((s) => s.canEnable)
  const loadDevtools = useDevtools((s) => s.load)
  useEffect(() => { void loadDevtools() }, [loadDevtools])
  return (
    <>
      <PrefsGate />
      <List>
        <Row label={t('common.appearance')} hint={t('me.deviceOnly')}>
          <Seg<Appearance>
            label={t('common.appearance')}
            value={appearance}
            onChange={setAppearance}
            items={(['system', 'light', 'dark'] as const).map((k) => ({ key: k, label: t(APPEARANCE[k]) }))}
          />
        </Row>
        <Row label={t('common.language')} hint={t('me.deviceOnly')}>
          <PopUp<Locale | 'auto'>
            label={t('common.language')}
            value={auto ? 'auto' : locale}
            onChange={chooseLocale}
            items={[
              { key: 'auto', label: t('me.language.autoValue', { language: localeLabel(detectLocale()) }) },
              ...LOCALES.map((l) => ({ key: l.code, label: l.label, lang: l.code })),
            ]}
          />
        </Row>
        <PrefRow k="ui.reduce_motion" def={false} label={t('me.prefs.reduceMotion')} />
        <PrefRow k="ui.typing_indicators" def label={t('me.prefs.typing')} />
        <PrefRow k="ui.thoughts_in_main" def={false} label={t('me.prefs.thoughts')} hint={t('me.prefs.thoughtsHint')} />
      </List>
      {canDev && <DeveloperRow />}
    </>
  )
}
