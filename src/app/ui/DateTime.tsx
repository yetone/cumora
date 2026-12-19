import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'framer-motion'
import { useLocale, useT, type Locale } from '@/lib/i18n'
import { formatPickerDateTime, pickerCalendarDate } from '@/lib/picker-calendar-date'
import { clock, dateFormatter, fullDate } from '../format'
import { claimHardwareBack } from '../hardwareBack'
import { ICalendar, IChevronLeft, IChevronRight, IClock } from './icons'
import { IconButton, Portal, SPRING_SHEET, T_FAST, T_QUICK, useCoarse } from './primitives'

const DAY: Intl.DateTimeFormatOptions = { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' }
const MONTH: Intl.DateTimeFormatOptions = { year: 'numeric', month: 'long' }
const CLOCK: Intl.DateTimeFormatOptions = { hour: '2-digit', minute: '2-digit' }
const MINUTE_STEP = 5
const FIRST_YEAR = 1
const LAST_YEAR = 9999
const FIELD_GAP = 4
const VIEWPORT_EDGE = 8

const pad2 = (n: number): string => String(n).padStart(2, '0')

export const dateKey = (date: Date): string => formatPickerDateTime(date, 0, 0).slice(0, 10)

export function parseDate(text: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text)
  if (!match) return null
  const date = pickerCalendarDate(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return dateKey(date) === text ? date : null
}

export const timeKey = (hour: number, minute: number): string => `${pad2(hour)}:${pad2(minute)}`

export function parseTime(text: string): { h: number; m: number } | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text)
  return match ? { h: Number(match[1]), m: Number(match[2]) } : null
}

interface WeekInfo { firstDay: number }

export function weekStart(locale: Locale): number {
  // Engines expose week data as `getWeekInfo()` (current) or the older `weekInfo` getter, and some as neither.
  const intl = new Intl.Locale(locale) as Intl.Locale & { getWeekInfo?: () => WeekInfo; weekInfo?: WeekInfo }
  return ((intl.getWeekInfo?.() ?? intl.weekInfo)?.firstDay ?? 7) % 7
}

export function monthGrid(year: number, month: number, start: number): Date[] {
  const lead = (pickerCalendarDate(year, month).getDay() - start + 7) % 7
  return Array.from({ length: 42 }, (_, i) => pickerCalendarDate(year, month, 1 - lead + i))
}

function addMonths(date: Date, n: number): Date {
  const last = pickerCalendarDate(date.getFullYear(), date.getMonth() + n + 1, 0).getDate()
  return pickerCalendarDate(date.getFullYear(), date.getMonth() + n, Math.min(date.getDate(), last))
}

export function minuteOptions(exact: number | null): number[] {
  const steps = Array.from({ length: 60 / MINUTE_STEP }, (_, i) => i * MINUTE_STEP)
  return exact === null || exact % MINUTE_STEP === 0 ? steps : [...steps, exact].sort((a, b) => a - b)
}

export type TimePart = 'period' | 'hour' | 'minute'
export interface TimeOption { text: string; time: string; on: boolean }

export function timeColumns(locale: Locale, value: string): Array<{ part: TimePart; options: TimeOption[] }> {
  const now = parseTime(value)
  const { h, m } = now ?? { h: 0, m: 0 }
  const format = dateFormatter(locale, CLOCK)
  const partAt = (hour: number, type: Intl.DateTimeFormatPartTypes): string =>
    format.formatToParts(new Date(2000, 0, 1, hour)).find((p) => p.type === type)?.value ?? ''
  const order = format.formatToParts(new Date(2000, 0, 1, 13)).map((p) => (p.type === 'dayPeriod' ? 'period' : p.type))
  const half = order.includes('period') ? h - (h % 12) : null
  const option = (text: string, hour: number, minute: number): TimeOption => {
    const time = timeKey(hour, minute)
    return { text, time, on: time === value }
  }
  const columns: Record<TimePart, TimeOption[]> = {
    period: [0, 12].map((p) => option(partAt(p, 'dayPeriod'), p + (h % 12), m)),
    hour: Array.from({ length: half === null ? 24 : 12 }, (_, i) => (half ?? 0) + i).map((hour) => option(partAt(hour, 'hour'), hour, m)),
    minute: minuteOptions(now ? m : null).map((minute) => option(pad2(minute), h, minute)),
  }
  return order.filter((p): p is TimePart => p in columns).map((part) => ({ part, options: columns[part] }))
}

export function PickerLayer({ id, at, label, onClose, children }: {
  id: string
  at: DOMRect | null
  label: string
  onClose: () => void
  children: ReactNode
}) {
  const coarse = useCoarse()
  const box = useRef<HTMLDivElement>(null)
  const [pos, setPos] = useState<{ left: number; top: number; origin: string } | null>(null)
  const close = useRef(onClose)
  close.current = onClose
  const open = at !== null

  useLayoutEffect(() => {
    const el = box.current
    if (!at || coarse || !el) return
    const left = Math.max(VIEWPORT_EDGE, Math.min(at.left, window.innerWidth - el.offsetWidth - VIEWPORT_EDGE))
    const below = at.bottom + FIELD_GAP + el.offsetHeight <= window.innerHeight - VIEWPORT_EDGE
    setPos(below
      ? { left, top: at.bottom + FIELD_GAP, origin: 'top left' }
      : { left, top: Math.max(VIEWPORT_EDGE, at.top - FIELD_GAP - el.offsetHeight), origin: 'bottom left' })
  }, [at, coarse])

  useEffect(() => {
    if (!open) return
    box.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus({ preventScroll: true })
    return claimHardwareBack(() => { close.current(); return true })
  }, [open])

  const keys = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      onClose()
    } else if (e.key === 'Tab') {
      const stops = [...e.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled):not([tabindex="-1"]), input:not(:disabled)')]
      const here = stops.indexOf(document.activeElement as HTMLElement)
      if (e.shiftKey ? here > 0 : here !== stops.length - 1) return
      e.preventDefault()
      stops[e.shiftKey ? stops.length - 1 : 0]?.focus()
    }
  }

  return (
    <Portal>
      <AnimatePresence>
        {open && (
          <div className="nx-layer" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
            {coarse ? (
              <>
                <motion.div className="nx-scrim" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={T_FAST} onClick={onClose} />
                <motion.div
                  ref={box}
                  id={id}
                  role="dialog"
                  aria-label={label}
                  tabIndex={-1}
                  className="nx-sheet nx-pick-pop"
                  onKeyDown={keys}
                  initial={{ y: '100%' }}
                  animate={{ y: 0 }}
                  exit={{ y: '100%' }}
                  transition={SPRING_SHEET}
                  drag="y"
                  dragConstraints={{ top: 0, bottom: 0 }}
                  dragElastic={{ top: 0, bottom: 0.6 }}
                  onDragEnd={(_, info) => { if (info.offset.y > 80 || info.velocity.y > 500) onClose() }}
                >
                  <span className="nx-sheet__grip" aria-hidden />
                  <div className="nx-sheet__body nx-scroll">{children}</div>
                </motion.div>
              </>
            ) : (
              <motion.div
                ref={box}
                id={id}
                role="dialog"
                aria-label={label}
                tabIndex={-1}
                className="nx-menu nx-pick-pop"
                onKeyDown={keys}
                style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, ['--nx-origin' as string]: pos?.origin }}
                initial={{ opacity: 0, scale: 0.96 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.96 }}
                transition={T_QUICK}
              >
                {children}
              </motion.div>
            )}
          </div>
        )}
      </AnimatePresence>
    </Portal>
  )
}

function PickerField({ label, text, empty, icon, mono, disabled, className, children }: {
  label: string
  text: string
  empty: boolean
  icon: ReactNode
  mono?: boolean
  disabled?: boolean
  className?: string
  children: (close: () => void) => ReactNode
}) {
  const id = useId()
  const field = useRef<HTMLButtonElement>(null)
  const [at, setAt] = useState<DOMRect | null>(null)
  const show = () => setAt(field.current?.getBoundingClientRect() ?? null)
  const close = () => {
    setAt(null)
    field.current?.focus({ preventScroll: true })
  }
  return (
    <>
      <button
        ref={field}
        type="button"
        role="combobox"
        aria-label={label}
        aria-haspopup="dialog"
        aria-expanded={at !== null}
        aria-controls={id}
        disabled={disabled}
        className={['nx-input nx-pick', className].filter(Boolean).join(' ')}
        onClick={show}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
          e.preventDefault()
          show()
        }}
      >
        <span className={mono ? 'nx-pick__value nx-mono' : 'nx-pick__value'} data-empty={empty || undefined}>{text}</span>
        {icon}
      </button>
      <PickerLayer id={id} at={at} label={label} onClose={close}>{at && children(close)}</PickerLayer>
    </>
  )
}

function Calendar({ value, min, clearable, onPick }: {
  value: string
  min?: string
  clearable: boolean
  onPick: (value: string) => void
}) {
  const t = useT()
  const locale = useLocale()
  const title = useId()
  const grid = useRef<HTMLDivElement>(null)
  const byKey = useRef(false)
  const now = new Date()
  const today = pickerCalendarDate(now.getFullYear(), now.getMonth(), now.getDate())
  const floor = min ? parseDate(min) : null
  const usable = (d: Date) => d.getFullYear() >= FIRST_YEAR && d.getFullYear() <= LAST_YEAR && !(floor && d < floor)
  const [focus, setFocus] = useState(() => {
    const d = parseDate(value) ?? today
    return floor && d < floor ? floor : d
  })

  useLayoutEffect(() => {
    if (!byKey.current) return
    byKey.current = false
    grid.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus()
  }, [focus])

  const go = (d: Date, fromKey: boolean) => {
    if (d.getFullYear() < FIRST_YEAR || d.getFullYear() > LAST_YEAR) return
    byKey.current = fromKey
    setFocus(floor && d < floor ? floor : d)
  }
  const start = weekStart(locale)
  const lead = (focus.getDay() - start + 7) % 7
  const day = (n: number) => pickerCalendarDate(focus.getFullYear(), focus.getMonth(), focus.getDate() + n)
  const moves: Partial<Record<string, () => Date>> = {
    ArrowLeft: () => day(-1),
    ArrowRight: () => day(1),
    ArrowUp: () => day(-7),
    ArrowDown: () => day(7),
    PageUp: () => addMonths(focus, -1),
    PageDown: () => addMonths(focus, 1),
    Home: () => day(-lead),
    End: () => day(6 - lead),
  }
  const days = monthGrid(focus.getFullYear(), focus.getMonth(), start)
  const focusKey = dateKey(focus)
  const todayKey = dateKey(today)
  const narrow = dateFormatter(locale, { weekday: 'narrow' })
  const long = dateFormatter(locale, { weekday: 'long' })

  return (
    <div className="nx-pick-cal">
      <div className="nx-pick-cal__head">
        <h2 id={title} className="nx-pick-cal__title" aria-live="polite">{dateFormatter(locale, MONTH).format(focus)}</h2>
        <IconButton label={t('picker.prevMonth')} onClick={() => go(addMonths(focus, -1), false)}><IChevronLeft /></IconButton>
        <IconButton label={t('picker.nextMonth')} onClick={() => go(addMonths(focus, 1), false)}><IChevronRight /></IconButton>
      </div>
      <div
        ref={grid}
        role="grid"
        aria-labelledby={title}
        className="nx-pick-cal__grid"
        onKeyDown={(e) => {
          const move = moves[e.key]
          if (!move) return
          e.preventDefault()
          go(move(), true)
        }}
      >
        <div role="row" className="nx-pick-cal__week">
          {days.slice(0, 7).map((d) => (
            <span key={d.getDay()} role="columnheader" aria-label={long.format(d)} className="nx-pick-cal__weekday">{narrow.format(d)}</span>
          ))}
        </div>
        {[0, 1, 2, 3, 4, 5].map((week) => (
          <div key={week} role="row" className="nx-pick-cal__week">
            {days.slice(week * 7, week * 7 + 7).map((d) => {
              const key = dateKey(d)
              return (
                <button
                  key={key}
                  type="button"
                  role="gridcell"
                  tabIndex={key === focusKey ? 0 : -1}
                  aria-selected={key === value}
                  aria-current={key === todayKey ? 'date' : undefined}
                  aria-label={fullDate(d, locale)}
                  data-outside={d.getMonth() !== focus.getMonth() || undefined}
                  disabled={!usable(d)}
                  className="nx-pick-cal__day nx-mono"
                  onClick={() => onPick(key)}
                >
                  {d.getDate()}
                </button>
              )
            })}
          </div>
        ))}
      </div>
      <div className="nx-pick-cal__foot">
        {clearable && value && <button type="button" className="nx-btn" onClick={() => onPick('')}>{t('picker.clear')}</button>}
        <button type="button" className="nx-btn nx-pick-cal__today" disabled={!usable(today)} onClick={() => onPick(todayKey)}>{t('picker.today')}</button>
      </div>
    </div>
  )
}

function ClockColumn({ label, options, onPick, onDone }: {
  label: string
  options: TimeOption[]
  onPick: (value: string) => void
  onDone: () => void
}) {
  const list = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const column = list.current
    const on = column?.querySelector<HTMLElement>('[aria-selected="true"]')
    if (column && on) column.scrollTop = on.offsetTop - (column.clientHeight - on.offsetHeight) / 2
  }, [])
  const stop = Math.max(0, options.findIndex((o) => o.on))
  return (
    <div
      ref={list}
      role="listbox"
      aria-label={label}
      className="nx-pick-clock__column nx-scroll"
      onKeyDown={(e) => {
        const items = [...e.currentTarget.children]
        const here = items.indexOf(e.target as Element)
        if (e.key === 'Enter') {
          e.preventDefault()
          if (options[here]) onPick(options[here].time)
          onDone()
          return
        }
        const to = ({ ArrowUp: here - 1, ArrowDown: here + 1, Home: 0, End: options.length - 1 } as Partial<Record<string, number>>)[e.key]
        if (to === undefined || !options[to]) return
        e.preventDefault()
        onPick(options[to].time)
        ;(items[to] as HTMLElement).focus()
      }}
    >
      {options.map((o, i) => (
        <button
          key={o.text}
          type="button"
          role="option"
          aria-selected={o.on}
          tabIndex={i === stop ? 0 : -1}
          className="nx-pick-clock__option nx-mono"
          onClick={() => onPick(o.time)}
        >
          {o.text}
        </button>
      ))}
    </div>
  )
}

function Clock({ value, onPick, onDone }: { value: string; onPick: (value: string) => void; onDone: () => void }) {
  const t = useT()
  const locale = useLocale()
  const names: Record<TimePart, string> = { period: t('picker.period'), hour: t('picker.hour'), minute: t('picker.minute') }
  return (
    <div className="nx-pick-clock">
      {timeColumns(locale, value).map(({ part, options }) => (
        <ClockColumn key={part} label={names[part]} options={options} onPick={onPick} onDone={onDone} />
      ))}
    </div>
  )
}

interface FieldProps {
  value: string
  onChange: (value: string) => void
  label: string
  disabled?: boolean
  className?: string
}

/**
 * A date in the app's language: the field shows it through Intl, and a
 * calendar (a bottom sheet on touch) picks it. The value is `YYYY-MM-DD`, or
 * '' for none, which shows `placeholder`. `clearable` adds Clear; `min`, also
 * `YYYY-MM-DD`, turns the days before it off.
 */
export function DateField({ value, onChange, label, clearable = false, disabled, min, placeholder, className }: FieldProps & {
  clearable?: boolean
  min?: string
  placeholder?: string
}) {
  const t = useT()
  const locale = useLocale()
  const date = parseDate(value)
  return (
    <PickerField
      label={label}
      text={date ? dateFormatter(locale, DAY).format(date) : value || placeholder || t('picker.empty')}
      empty={!value}
      icon={<ICalendar />}
      disabled={disabled}
      className={className}
    >
      {(close) => (
        <Calendar
          value={value}
          min={min}
          clearable={clearable}
          onPick={(next) => {
            if (next !== value) onChange(next)
            close()
          }}
        />
      )}
    </PickerField>
  )
}

/**
 * A time on the app's clock: the field shows it through Intl ("오전 11:15",
 * "11:15 AM"), and columns for the period, hour and minute pick it, in the
 * order the language writes a time. The value is a 24-hour `HH:MM`; a minute
 * between the five-minute steps keeps its own row.
 */
export function TimeField({ value, onChange, label, disabled, className }: FieldProps) {
  const t = useT()
  const locale = useLocale()
  const time = parseTime(value)
  return (
    <PickerField
      label={label}
      text={time ? clock(new Date(2000, 0, 1, time.h, time.m), locale) : value || t('picker.empty')}
      empty={!value}
      icon={<IClock />}
      mono
      disabled={disabled}
      className={className}
    >
      {(close) => <Clock value={value} onPick={(next) => { if (next !== value) onChange(next) }} onDone={close} />}
    </PickerField>
  )
}
