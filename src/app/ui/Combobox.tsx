import { useId, useMemo, useRef, useState } from 'react'
import { initialActiveIndex } from '@/lib/combobox-highlight'
import { useT } from '@/lib/i18n'
import { IChevronDown } from './icons'

interface ComboOption {
  value: string
  label: string
  /** A second value that stays visible at the end of the row (a model id). */
  hint?: string
  /** Optional caption shown under the option label in the dropdown list. */
  description?: string
  /** Extra searchable text (e.g. a resolved model id) not displayed directly. */
  keywords?: string
}

function matching(options: ComboOption[], query: string): ComboOption[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return options
  return options.filter((o) =>
    o.label.toLowerCase().includes(needle)
    || o.value.toLowerCase().includes(needle)
    || (o.hint?.toLowerCase().includes(needle) ?? false)
    || (o.description?.toLowerCase().includes(needle) ?? false)
    || (o.keywords?.toLowerCase().includes(needle) ?? false))
}

/**
 * A text field that filters a list of choices as you type. The list opens
 * below the field, inside the page or dialog, so nothing clips it and it
 * never covers the field. With `allowCustom`, a typed value that matches no
 * choice can be kept as it is.
 */
export function Combobox({ value, options, onChange, label, searchPlaceholder, allowCustom, customLabel, unlistedOption, disabled }: {
  value: string
  options: ComboOption[]
  onChange: (value: string) => void
  label: string
  searchPlaceholder: string
  allowCustom?: boolean
  customLabel?: (value: string) => string
  unlistedOption?: (value: string) => { label: string; hint?: string } | null
  disabled?: boolean
}) {
  const t = useT()
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const selected = options.find((o) => o.value === value) ?? null
  const unlisted = !selected && value ? unlistedOption?.(value) ?? null : null
  const shownLabel = selected?.label ?? unlisted?.label ?? value
  const shownHint = selected?.hint ?? unlisted?.hint
  const filtered = useMemo(() => matching(options, query), [options, query])
  const typed = query.trim()
  const custom = allowCustom && typed && !options.some((o) => o.value.toLowerCase() === typed.toLowerCase()) ? typed : ''
  const total = filtered.length + (custom ? 1 : 0)

  const show = (q: string) => {
    setQuery(q)
    setOpen(true)
    setActive(initialActiveIndex(matching(options, q), value, q))
  }
  const close = () => { setOpen(false); setQuery('') }
  const commit = (v: string) => { onChange(v); close() }
  const pick = (i: number) => {
    if (i < filtered.length) commit(filtered[i].value)
    else if (custom) commit(custom)
  }

  return (
    <div className="nx-combo" data-open={open || undefined}>
      <div
        className="nx-input nx-combo__field"
        data-disabled={disabled || undefined}
        onMouseDown={(e) => {
          if (e.target === e.currentTarget && !disabled) {
            e.preventDefault()
            input.current?.focus({ preventScroll: true })
            if (!open) show('')
          }
        }}
      >
        <input
          ref={input}
          role="combobox"
          className="nx-combo__input"
          aria-label={label}
          aria-expanded={open}
          aria-controls={`${id}-list`}
          aria-activedescendant={open && active < total ? `${id}-${active}` : undefined}
          aria-autocomplete="list"
          autoComplete="off"
          spellCheck={false}
          disabled={disabled}
          value={open ? query : shownLabel}
          placeholder={open ? searchPlaceholder : undefined}
          onFocus={() => { if (!open) show('') }}
          onClick={() => { if (!open) show('') }}
          onBlur={close}
          onChange={(e) => show(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return
            if (e.key === 'ArrowDown') { e.preventDefault(); if (!open) show(''); else setActive((i) => Math.min(total - 1, i + 1)) }
            else if (e.key === 'ArrowUp') { e.preventDefault(); if (!open) show(''); else setActive((i) => Math.max(0, i - 1)) }
            else if (e.key === 'Enter' && open) { e.preventDefault(); pick(active) }
            else if (e.key === 'Escape' && open) { e.preventDefault(); e.stopPropagation(); close() }
          }}
        />
        {!open && shownHint && <span className="nx-combo__hint nx-mono">{shownHint}</span>}
        <button
          type="button"
          className="nx-combo__toggle"
          tabIndex={-1}
          aria-label={t('combobox.toggleMenu')}
          disabled={disabled}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => { if (open) close(); else { show(''); input.current?.focus({ preventScroll: true }) } }}
        >
          <IChevronDown />
        </button>
      </div>
      {open && (
        <div id={`${id}-list`} role="listbox" aria-label={label} className="nx-combo__list nx-scroll">
          {filtered.map((o, i) => (
            <button
              key={o.value}
              id={`${id}-${i}`}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={o.value === value}
              data-active={i === active || undefined}
              className="nx-combo__option"
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(i)}
              onClick={() => commit(o.value)}
            >
              <span className="nx-combo__row">
                <span className="nx-combo__label">{o.label}</span>
                {o.hint && <span className="nx-combo__hint nx-mono">{o.hint}</span>}
              </span>
              {o.description && <span className="nx-combo__desc">{o.description}</span>}
            </button>
          ))}
          {custom && (
            <button
              id={`${id}-${filtered.length}`}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={false}
              data-active={active === filtered.length || undefined}
              className="nx-combo__option"
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActive(filtered.length)}
              onClick={() => commit(custom)}
            >
              <span className="nx-combo__row">
                <span className="nx-combo__label">{customLabel ? customLabel(custom) : custom}</span>
              </span>
            </button>
          )}
          {total === 0 && <p className="nx-combo__empty">{t('combobox.noMatches')}</p>}
        </div>
      )}
    </div>
  )
}
