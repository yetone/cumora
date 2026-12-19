import { useEffect, useRef, useState } from 'react'
import { api } from '@/api/client'
import { useT, type MessageKey } from '@/lib/i18n'
import { claimHardwareBack } from '@/next/hardwareBack'
import { IconButton, PopButton, Segmented, Spinner, menuOpen } from '@/next/ui/primitives'
import { IPoll, IX } from '@/next/ui/icons'

/**
 * Inline poll composer over the chat input, opened by `/poll`. The frame
 * comes from the composer (`.nx-composer__poll`). Escape and Android's Back
 * cancel it.
 */

interface Props {
  onSubmitted: () => void
  onCancel: () => void
  conversationId: string
}

const MIN_OPTIONS = 2
const MAX_OPTIONS = 10

type ExpireChoice = 'none' | '1h' | '6h' | '1d' | '3d'
const EXPIRE_LABELS: Record<ExpireChoice, MessageKey> = {
  none: 'poll.expireNone',
  '1h': 'poll.expire1h',
  '6h': 'poll.expire6h',
  '1d': 'poll.expire1d',
  '3d': 'poll.expire3d',
}
function expireToMinutes(c: ExpireChoice): number | null {
  switch (c) {
    case '1h': return 60
    case '6h': return 60 * 6
    case '1d': return 60 * 24
    case '3d': return 60 * 24 * 3
    default:   return null
  }
}

export function PollComposer({ onSubmitted, onCancel, conversationId }: Props) {
  const t = useT()
  const [question, setQuestion] = useState('')
  const [mode, setMode] = useState<'single' | 'multi'>('single')
  const [options, setOptions] = useState<string[]>(['', ''])
  const [expire, setExpire] = useState<ExpireChoice>('1d')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const optionRefs = useRef<Array<HTMLInputElement | null>>([])
  const questionRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    questionRef.current?.focus()
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !menuOpen()) {
        e.stopPropagation()
        onCancel()
      }
    }
    window.addEventListener('keydown', onKey)
    const releaseBack = claimHardwareBack(() => { onCancel(); return true })
    return () => {
      window.removeEventListener('keydown', onKey)
      releaseBack()
    }
  }, [onCancel])

  const setOptionAt = (i: number, value: string) => {
    setOptions((prev) => {
      const next = prev.slice()
      next[i] = value
      return next
    })
  }

  const addOption = () => {
    setOptions((prev) => {
      if (prev.length >= MAX_OPTIONS) return prev
      return [...prev, '']
    })
    // Focus the new field on next paint.
    requestAnimationFrame(() => {
      const idx = optionRefs.current.length - 1
      optionRefs.current[idx]?.focus()
    })
  }

  const removeOption = (i: number) => {
    setOptions((prev) => {
      if (prev.length <= MIN_OPTIONS) return prev
      return prev.filter((_, j) => j !== i)
    })
  }

  const cleanedOptions = options.map((o) => o.trim()).filter(Boolean)
  const canSubmit = question.trim().length > 0 && cleanedOptions.length >= MIN_OPTIONS && !submitting

  const submit = async () => {
    if (!canSubmit) return
    setSubmitting(true)
    setError(null)
    try {
      await api.createPoll({
        conversationId,
        question: question.trim(),
        mode,
        options: cleanedOptions,
        expiresInMinutes: expireToMinutes(expire),
      })
      onSubmitted()
    } catch (e) {
      setError(e instanceof Error ? e.message : t('poll.failedToCreate'))
      setSubmitting(false)
    }
  }

  const onOptionKey = (e: React.KeyboardEvent<HTMLInputElement>, i: number) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      const last = i === options.length - 1
      if (last) {
        if (options[i].trim() && options.length < MAX_OPTIONS) addOption()
        else if (canSubmit) void submit()
      } else {
        optionRefs.current[i + 1]?.focus()
      }
    } else if (e.key === 'Backspace' && options[i] === '' && options.length > MIN_OPTIONS) {
      e.preventDefault()
      removeOption(i)
      requestAnimationFrame(() => optionRefs.current[Math.max(0, i - 1)]?.focus())
    }
  }

  return (
    <div className="nx-pollc" onMouseDown={(e) => e.stopPropagation()}>
      <div className="nx-pollc__head">
        <IPoll aria-hidden />
        <b>{t('poll.title')}</b>
        <IconButton small label={t('poll.cancelAria')} onClick={onCancel}><IX /></IconButton>
      </div>

      <input
        ref={questionRef}
        value={question}
        onChange={(e) => setQuestion(e.target.value)}
        placeholder={t('poll.questionPh')}
        maxLength={280}
        className="nx-pollc__question"
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault()
            optionRefs.current[0]?.focus()
          }
        }}
      />

      <div className="nx-pollc__options">
        {options.map((opt, i) => (
          <div key={i} className="nx-pollc__option">
            <span aria-hidden className="nx-poll__mark" data-mode={mode} />
            <input
              ref={(el) => { optionRefs.current[i] = el }}
              value={opt}
              onChange={(e) => setOptionAt(i, e.target.value)}
              onKeyDown={(e) => onOptionKey(e, i)}
              placeholder={t('poll.optionPh', { n: i + 1 })}
              maxLength={120}
            />
            {options.length > MIN_OPTIONS && (
              <IconButton small className="nx-pollc__remove" label={t('poll.removeOptAria')} onClick={() => removeOption(i)}><IX /></IconButton>
            )}
          </div>
        ))}
        {options.length < MAX_OPTIONS && (
          <button type="button" onClick={addOption} className="nx-btn nx-btn--sm nx-pollc__add">{t('poll.addOption')}</button>
        )}
      </div>

      <div className="nx-pollc__foot">
        <Segmented
          label={t('poll.modeLabel')}
          value={mode}
          onChange={setMode}
          items={[{ key: 'single', label: t('poll.single') }, { key: 'multi', label: t('poll.multi') }]}
        />
        <span className="nx-pollc__expires">
          {t('poll.expires')}
          <PopButton
            label={t('poll.expires')}
            value={expire}
            onChange={setExpire}
            items={(['none', '1h', '6h', '1d', '3d'] as ExpireChoice[]).map((c) => ({ key: c, label: t(EXPIRE_LABELS[c]) }))}
          />
        </span>
        <span className="nx-pollc__actions">
          {error && <span className="nx-pollc__error" role="alert">{error}</span>}
          <button type="button" className="nx-btn" onClick={onCancel}>{t('common.cancel')}</button>
          <button type="button" className="nx-btn nx-btn--primary" onClick={submit} disabled={!canSubmit} aria-busy={submitting || undefined}>
            {submitting && <Spinner />}{submitting ? t('poll.posting') : t('poll.submit')}
          </button>
        </span>
      </div>
    </div>
  )
}
