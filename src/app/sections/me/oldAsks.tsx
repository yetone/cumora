/** Questions from agents: whether an old one leaves the red count, and when it is old (chat/oldAsks.ts). */
import { useState } from 'react'
import { useLocale, useT } from '@/lib/i18n'
import { usePrefs } from '@/stores/preferences'
import { countOf, OLD_ASKS, oldAsksOf, type OldAsks } from '../../chat/oldAsks'
import { unitName } from '../../format'
import { Block, errorText, List, OffOnRow, Row, savePref, Seg } from './parts'

export function OldAsksBlock() {
  const t = useT()
  const locale = useLocale()
  const loaded = usePrefs((s) => s.loaded)
  const stored = usePrefs((s) => s.prefs[OLD_ASKS])
  const { on, n, unit } = oldAsksOf(stored)
  // The text being typed, and the number it replaces, which stays the setting
  // while that text is not a valid one.
  const [edit, setEdit] = useState<{ text: string; from: number } | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const save = (change: Partial<OldAsks>) => {
    setFailed(null)
    savePref(OLD_ASKS, (now) => ({ ...oldAsksOf(now), ...change })).catch((e) => setFailed(t('me.saveFailed', { error: errorText(e) })))
  }
  const invalid = !!edit?.text && countOf(edit.text) === null
  const error = invalid ? t('me.oldAsks.invalid') : failed
  const label = t('me.oldAsks.after')
  return (
    <Block title={t('me.oldAsks.title')}>
      <List>
        <OffOnRow label={t('me.oldAsks.gray')} hint={t('me.oldAsks.grayHint')} on={on} onChange={(v) => save({ on: v })} disabled={!loaded} />
        <Row label={label}>
          <label className="nx-me-num">
            <input
              className="nx-input nx-mono"
              inputMode="numeric"
              aria-label={label}
              aria-invalid={invalid || undefined}
              disabled={!loaded || !on}
              value={edit?.text ?? n}
              onChange={(e) => {
                const text = e.target.value
                const from = edit?.from ?? n
                const next = countOf(text) ?? from
                setEdit({ text, from })
                if (next !== n) save({ n: next })
              }}
              onBlur={() => setEdit(null)}
            />
          </label>
          <Seg
            label={label}
            value={unit}
            onChange={(u) => save({ unit: u })}
            disabled={!loaded || !on}
            items={(['hour', 'day'] as const).map((u) => ({ key: u, label: unitName(u, n, locale) }))}
          />
        </Row>
        {error && <p className="nx-me-error" role="alert">{error}</p>}
      </List>
    </Block>
  )
}
