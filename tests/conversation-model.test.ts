/**
 * The conversation's rows are worked out from the raw messages: which bubbles
 * group, which times show, which agent steps fold into one chip, which engine
 * failures join one line, where day chips and pause lines go. Each of these
 * can go wrong with every screen still drawing something plausible.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildItems, floatingDay, listAnchor, loadOlderUntilShown, rowIndexOf, type Item } from '../src/next/chat/model'
import { failureDetail, failureReason, failureText } from '../src/next/chat/failures'
import type { Message } from '../src/types'

const T0 = new Date(2026, 11, 12, 9, 0).getTime()
let seq = 0
const msg = (authorId: string, minute: number, patch: Partial<Message> = {}): Message => ({
  id: `m${++seq}`, conversationId: 'r1', authorId, kind: 'text', body: `hi ${seq}`, at: '',
  createdAt: new Date(T0 + minute * 60_000).toISOString(), ...patch,
})
const failure = (authorId: string, minute: number, error = 'rate_limit') => msg(authorId, minute, {
  kind: 'system',
  body: JSON.stringify({ kind: 'notice', noticeKind: 'byoa_engine_failed', text: `Codex could not run on local codex: ${error}\nCheck the login.` }),
})
const everyone = () => true
const build = (ms: Message[], known = everyone) => buildItems(ms, 'me', known)
const shape = (items: Item[]) => items.map((it) => it.type === 'msg' ? `${it.msg.authorId}:${it.pos}:${it.stamp}` : `${it.type}:${it.type === 'line' ? it.msg.kind : (it as { msgs: Message[] }).msgs.length}`)

describe('bubble groups and times', () => {
  it('groups one sender within five minutes and shows one time per burst', () => {
    const items = build([msg('a', 0), msg('a', 1), msg('a', 2), msg('me', 3), msg('a', 4)])
    assert.deepEqual(shape(items), ['a:first:turn', 'a:middle:hidden', 'a:last:hidden', 'me:single:turn', 'a:single:turn'])
    assert.equal((items[3] as Extract<Item, { type: 'msg' }>).mine, true)
  })

  it('breaks a group after five minutes but keeps the turn, showing the time again', () => {
    assert.deepEqual(shape(build([msg('a', 0), msg('a', 6)])), ['a:single:turn', 'a:single:slot'])
  })

  it('never groups a poll with the bubbles around it', () => {
    assert.deepEqual(shape(build([msg('a', 0), msg('a', 1, { kind: 'poll' }), msg('a', 2)])), ['a:single:turn', 'a:single:hidden', 'a:single:hidden'])
  })
})

describe('day chips and pause lines', () => {
  it('puts a day chip on the first row of each day and a pause line after 15 quiet minutes', () => {
    const items = build([msg('a', 0), msg('a', 20), msg('a', 24 * 60)])
    assert.ok(items[0].day)
    assert.equal(items[1].day, null)
    assert.equal(items[1].pause, 20 * 60_000)
    assert.ok(items[2].day)
    assert.equal(items[2].pause, null, 'a new day takes the chip, not a pause line')
    assert.deepEqual(shape(items), ['a:single:turn', 'a:single:turn', 'a:single:turn'], 'a pause ends the turn')
  })
})

describe('agent work runs', () => {
  it('folds one agent\'s tool and thought steps into one row until something else is said', () => {
    const items = build([
      msg('a', 0, { kind: 'thought', body: 'plan' }),
      msg('a', 1, { kind: 'tool', body: '', tool: { name: 'read', arg: 'a.md', status: 'ok', detail: '' } }),
      msg('b', 1, { kind: 'tool', body: '' }),
      msg('a', 2),
      msg('a', 3, { kind: 'tool', body: '' }),
    ])
    assert.deepEqual(shape(items), ['work:2', 'work:1', 'a:single:turn', 'work:1'])
    assert.equal(rowIndexOf(items, items[0].type === 'work' ? items[0].msgs[1].id : ''), 0)
  })
})

describe('engine failure lines', () => {
  it('joins one agent\'s failures across a pause, keyed by the newest, and not across a day', () => {
    const fails = [failure('codex', 0), failure('codex', 30), failure('codex', 24 * 60)]
    const items = build(fails)
    assert.deepEqual(shape(items), ['fail:2', 'fail:1'])
    assert.equal(items[0].key, `f-${fails[1].id}`)
  })

  it('starts a new line where a message comes between, or where a line was drawn open', () => {
    const a = failure('codex', 0)
    const b = failure('codex', 1)
    assert.deepEqual(shape(build([a, msg('me', 1), b])), ['fail:1', 'me:single:turn', 'fail:1'])
    assert.deepEqual(shape(buildItems([a, b], 'me', everyone, new Set([b.id]))), ['fail:1', 'fail:1'])
  })

  it('reads the notice the daemon posts and nothing else', () => {
    const text = failureText(failure('codex', 0, 'failed (exit 1): {"error":{"message":"Quota exceeded"}}'))
    assert.ok(text)
    assert.equal(failureReason(text), 'Quota exceeded')
    assert.equal(failureReason(failureText(failure('codex', 0))!), 'rate_limit')
    assert.equal(
      failureDetail('X could not run on local codex: failed (exit 1): boom\nrate_limit\nboom\nSign in again.'),
      'X could not run on local codex: failed (exit 1): boom\nSign in again.',
      'a bare category and a repeated line are dropped; the hint stays',
    )
    assert.equal(failureText(msg('a', 0, { kind: 'system', body: JSON.stringify({ kind: 'notice', text: 'quota' }) })), null)
    assert.equal(failureText(msg('a', 0, { kind: 'system', body: '{"noticeKind":"byoa_engine_failed"' })), null)
  })
})

describe('authors and lines', () => {
  it('leaves out a message whose author is not loaded, but never a system line', () => {
    const items = build([msg('ghost', 0), msg('ghost', 1, { kind: 'system', body: '{}' }), msg('a', 2)], (id) => id !== 'ghost')
    assert.deepEqual(shape(items), ['line:system', 'a:single:turn'])
  })
})

describe('ask-again wakes', () => {
  const wake = (minute: number) => msg('calendar', minute, {
    kind: 'system', body: JSON.stringify({ kind: 'calendar_event', eventKind: 'questions', title: '1 open question' }),
  })
  const routine = (minute: number) => msg('calendar', minute, {
    kind: 'system', body: JSON.stringify({ kind: 'calendar_event', eventKind: 'agent_task', eventId: 'ce-1', title: 'Standup' }),
  })

  it('draws no row for a wake, so a room of wakes alone draws nothing', () => {
    assert.deepEqual(build([wake(0), wake(24 * 60)]), [])
  })

  it('leaves the rows around a wake as if it were not there, and keeps a routine\'s line', () => {
    assert.deepEqual(shape(build([msg('a', 0), wake(1), msg('a', 2)])), ['a:first:turn', 'a:last:hidden'])
    assert.deepEqual(shape(build([msg('a', 0), routine(1), msg('a', 2)])), ['a:single:turn', 'line:system', 'a:single:turn'])
  })
})

describe('answer lines', () => {
  it('draws the reply that answered a card as a line that ends the turn, only when asked to', () => {
    const answer = msg('me', 1)
    const room = [msg('a', 0), answer, msg('me', 2)]
    const items = buildItems(room, 'me', everyone, new Set(), (m) => m === answer)
    assert.deepEqual(items.map((it) => it.type === 'msg' ? `${it.msg.authorId}:${it.pos}:${it.stamp}` : `${it.type}:${it.key}`), [
      'a:single:turn', `answer:${answer.id}`, 'me:single:turn',
    ])
    assert.equal(rowIndexOf(items, answer.id), 1)
    assert.deepEqual(shape(build(room)), ['a:single:turn', 'me:first:turn', 'me:last:hidden'])
  })
})

describe('scroll anchor', () => {
  it('follows the first row shown as older rows land above it', () => {
    const later = [msg('a', 10), msg('b', 11)]
    const first = listAnchor(build(later), null)
    assert.deepEqual(first, { id: later[0].id, index: 0 })
    const older = [msg('c', 1), msg('d', 2)]
    assert.deepEqual(listAnchor(build([...older, ...later]), first.id), { id: later[0].id, index: 2 })
  })

  it('finds a bubble by its client id once the server id replaces it', () => {
    const sent = msg('me', 0, { id: 'real', clientId: 'temp-1' })
    assert.equal(rowIndexOf(build([sent]), 'temp-1'), 0)
  })
})

describe('paging older history', () => {
  it('pages on while older steps only join the first work row', async () => {
    // Newest page first: the one on screen, one that joins its work row, one that adds a row above.
    const pages = [
      [msg('a', 5, { kind: 'tool', body: '' })],
      [msg('a', 4, { kind: 'tool', body: '' })],
      [msg('b', 3)],
    ]
    let held = pages.shift()!
    let loads = 0
    const shown = await loadOlderUntilShown(
      () => ({ messages: held, hasOlder: pages.length > 0 }),
      build,
      async () => { loads++; held = [...pages.shift()!, ...held] },
      () => true,
    )
    assert.equal(shown, true)
    assert.equal(loads, 2)
  })

  it('stops when a page brings nothing', async () => {
    const held = [msg('a', 5)]
    let loads = 0
    const shown = await loadOlderUntilShown(() => ({ messages: held, hasOlder: true }), build, async () => { loads++ }, () => true)
    assert.equal(shown, false)
    assert.equal(loads, 1)
  })
})

describe('floating day', () => {
  const day = (n: number) => T0 + n * 86_400_000
  it('names the day of the last chip scrolled past and steps aside for one coming up', () => {
    assert.deepEqual(floatingDay([{ day: day(0), prev: null, passed: true, near: true }, { day: day(1), prev: day(0), passed: false, near: false }], null), { day: day(0), show: true })
    assert.deepEqual(floatingDay([{ day: day(1), prev: day(0), passed: false, near: true }], null), { day: day(0), show: false })
    assert.equal(floatingDay([{ day: day(1), prev: day(0), passed: null, near: null }], day(0)), null)
    assert.deepEqual(floatingDay([], day(2)), { day: day(2), show: true })
  })
})
