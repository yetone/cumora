import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { dateKey, minuteOptions, monthGrid, parseDate, parseTime, timeColumns, timeKey, weekStart, type TimeOption } from '../src/next/ui/DateTime'

const columnsOf = (locale: 'en' | 'ko' | 'zh-CN', value: string): Record<string, TimeOption[]> =>
  Object.fromEntries(timeColumns(locale, value).map((c) => [c.part, c.options]))
const picked = (options: TimeOption[]): string[] => options.filter((o) => o.on).map((o) => o.time)

describe('date values', () => {
  it('reads and writes YYYY-MM-DD, years before 100 included', () => {
    const day = parseDate('0042-03-09')
    assert.ok(day)
    assert.deepEqual([day.getFullYear(), day.getMonth(), day.getDate()], [42, 2, 9])
    assert.equal(dateKey(day), '0042-03-09')
    assert.equal(dateKey(parseDate('2026-12-12')!), '2026-12-12')
  })

  it('reads nothing from text that names no day', () => {
    for (const text of ['', '2026-02-30', '2026-13-01', '2026-1-01', '12/12/2026', '2026-12-12T10:00']) {
      assert.equal(parseDate(text), null, text)
    }
  })
})

describe('month grid', () => {
  it('shows six weeks from the week start on or before the 1st', () => {
    const sundays = monthGrid(2026, 11, 0)
    assert.equal(sundays.length, 42)
    assert.equal(dateKey(sundays[0]), '2026-11-29')
    assert.equal(dateKey(sundays[41]), '2027-01-09')
    assert.ok(sundays.every((d, i) => d.getDay() === i % 7))
    assert.equal(dateKey(monthGrid(2026, 11, 1)[0]), '2026-11-30')
  })

  it('starts with the 1st when the month starts on the week start', () => {
    assert.equal(dateKey(monthGrid(2026, 1, 0)[0]), '2026-02-01')
  })

  it('starts each locale on its own first weekday', () => {
    assert.equal(weekStart('en'), 0)
    assert.equal(weekStart('ko'), 0)
    assert.equal(weekStart('zh-CN'), 1)
  })
})

describe('time values', () => {
  it('reads and writes a 24-hour HH:MM', () => {
    assert.deepEqual(parseTime('09:07'), { h: 9, m: 7 })
    assert.deepEqual(parseTime('23:59'), { h: 23, m: 59 })
    assert.equal(timeKey(9, 7), '09:07')
    for (const text of ['', '24:00', '9:07', '09:60', '09:07:00', 'noon']) assert.equal(parseTime(text), null, text)
  })

  it('keeps a minute that falls between the five-minute steps', () => {
    assert.equal(minuteOptions(null).length, 12)
    assert.equal(minuteOptions(15).length, 12)
    const options = minuteOptions(17)
    assert.equal(options.length, 13)
    assert.deepEqual(options.slice(3, 6), [15, 17, 20])
  })
})

describe('time columns', () => {
  it('follow the order each language writes a time in', () => {
    assert.deepEqual(timeColumns('en', '09:00').map((c) => c.part), ['hour', 'minute', 'period'])
    assert.deepEqual(timeColumns('ko', '09:00').map((c) => c.part), ['period', 'hour', 'minute'])
    assert.deepEqual(timeColumns('zh-CN', '09:00').map((c) => c.part), ['hour', 'minute'])
  })

  it('turn a pick on a 12-hour clock into a 24-hour value', () => {
    const midnight = columnsOf('en', '00:30')
    assert.deepEqual(midnight.period.map((o) => o.time), ['00:30', '12:30'])
    assert.deepEqual(picked(midnight.period), ['00:30'])
    assert.equal(midnight.hour.length, 12)
    assert.deepEqual(picked(midnight.hour), ['00:30'])

    const noon = columnsOf('ko', '12:05')
    assert.deepEqual(noon.period.map((o) => o.time), ['00:05', '12:05'])
    assert.deepEqual(picked(noon.period), ['12:05'])
    assert.deepEqual([noon.hour[0].time, noon.hour[11].time], ['12:05', '23:05'])
  })

  it('offer every hour on a 24-hour clock', () => {
    const evening = columnsOf('zh-CN', '21:40')
    assert.equal(evening.hour.length, 24)
    assert.deepEqual([evening.hour[0].time, evening.hour[23].time], ['00:40', '23:40'])
    assert.deepEqual(picked(evening.hour), ['21:40'])
  })

  it('keep an exact minute picked, and the hour when the minute changes', () => {
    const odd = columnsOf('zh-CN', '21:17')
    assert.deepEqual(picked(odd.minute), ['21:17'])
    assert.ok(odd.minute.some((o) => o.time === '21:20'))
    assert.ok(odd.hour.every((o) => o.time.endsWith(':17')))
  })

  it('pick nothing while the value is empty', () => {
    assert.deepEqual(timeColumns('en', '').flatMap((c) => picked(c.options)), [])
  })
})
