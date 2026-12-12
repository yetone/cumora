/** Date and time formatting for the redesign. Everything renders in the
 *  viewer's own timezone through Intl, so a traveller sees their local clock. */
import type { Locale } from '@/lib/i18n'

const formatters = new Map<string, Intl.DateTimeFormat>()

/** Building an Intl formatter is slow; a list of rooms asks for the same few. */
export function dateFormatter(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`
  let f = formatters.get(key)
  if (!f) {
    f = new Intl.DateTimeFormat(locale, options)
    formatters.set(key, f)
  }
  return f
}

export function startOfDay(d: Date): number {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
}

/** Chat list stamp: the time today, the weekday within a week, else a short
 *  date. Korean's short weekday is one syllable ("금") that reads as a word on
 *  its own, so Korean takes the long form ("금요일"), as Korean phones show it. */
export function listStamp(iso: string | null | undefined, locale: Locale): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const days = Math.round((startOfDay(new Date()) - startOfDay(d)) / 86_400_000)
  if (days <= 0) return dateFormatter(locale, { hour: '2-digit', minute: '2-digit' }).format(d)
  if (days < 7) return dateFormatter(locale, { weekday: locale === 'ko' ? 'long' : 'short' }).format(d)
  return dateFormatter(locale, { month: 'short', day: 'numeric' }).format(d)
}

/** The time today, with the date before that, and the year before this one. */
export function dateTime(iso: string, locale: Locale): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  const now = new Date()
  if (startOfDay(d) === startOfDay(now)) return dateFormatter(locale, { hour: '2-digit', minute: '2-digit' }).format(d)
  return dateFormatter(locale, d.getFullYear() === now.getFullYear()
    ? { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d)
}
