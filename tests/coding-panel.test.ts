import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { CodingSession } from '../shared/coding.js'
import {
  appendQuoteToDraft, fullCodingFacts, groupCodingSessions, isCodingSessionLive,
  isCodingSessionTerminal, isCustomSchemeLink, isPullRequestLink,
  quoteSessionText, sessionElapsedMs, shortSha, shouldShowDetailSeparate,
} from '../src/app/panel/coding.js'

const mk = (over: Partial<CodingSession>): CodingSession => ({
  id: 's1',
  conversationId: 'room-1',
  agentId: 'nova',
  backend: 'byoa',
  projectKey: 'app',
  title: 'Task',
  standing: 'completed',
  branch: 'cumora/s1',
  headSha: 'abcdef1234567890abcdef1234567890abcdef12',
  detail: null,
  link: null,
  startedAt: '2026-12-20T00:58:00Z',
  finishedAt: '2026-12-20T01:00:00Z',
  lastActivityAt: '2026-12-20T01:00:00Z',
  elapsedMs: 120_000,
  command: 'npm test',
  recentOutput: null,
  exitReason: 'Completed',
  stderr: null,
  updatedAt: '2026-12-20T01:00:00Z',
  ...over,
})

test('groupCodingSessions orders open standings attention-first, newest first, and hides closed sessions', () => {
  const groups = groupCodingSessions([
    mk({ id: 'closed-1', standing: 'closed', updatedAt: '2026-12-20T03:00:00Z' }),
    mk({ id: 'run-old', standing: 'running', updatedAt: '2026-12-20T01:00:00Z' }),
    mk({ id: 'wait-1', standing: 'waiting', updatedAt: '2026-12-20T00:30:00Z' }),
    mk({ id: 'run-new', standing: 'running', updatedAt: '2026-12-20T02:00:00Z' }),
    mk({ id: 'fail-1', standing: 'failed', updatedAt: '2026-12-20T01:30:00Z' }),
  ])
  assert.deepEqual(groups.map((g) => g.standing), ['waiting', 'running', 'failed'])
  assert.deepEqual(groups[1].sessions.map((s) => s.id), ['run-new', 'run-old'])
  assert.deepEqual(groupCodingSessions([mk({ id: 'closed-only', standing: 'closed' })]), [])
})

test('quoteSessionText mentions the managing agent only in non-DM rooms and refuses non-members', () => {
  const s = mk({ id: 'sess-123', agentId: 'nova' })
  assert.equal(quoteSessionText(s, { kind: 'group', members: ['u1', 'nova'] }), '@nova coding sess-123')
  assert.equal(quoteSessionText(s, { kind: 'direct', members: ['u1', 'nova'] }), 'coding sess-123')
  assert.equal(quoteSessionText(s, { kind: 'group', members: ['u1', 'bram'] }), null)
  assert.equal(quoteSessionText(s, undefined), null)
})

test('appendQuoteToDraft preserves typed text and avoids duplicate quote tokens', () => {
  assert.equal(appendQuoteToDraft('', '@nova coding s1'), '@nova coding s1 ')
  assert.equal(appendQuoteToDraft('check this', '@nova coding s1'), 'check this\n@nova coding s1 ')
  assert.equal(appendQuoteToDraft('check @nova coding s1 please', '@nova coding s1'), 'check @nova coding s1 please')
})

test('shortSha and link classifiers distinguish PR links and custom desktop schemes', () => {
  assert.equal(shortSha('abcdef1234567890'), 'abcdef12')
  assert.equal(shortSha(null), null)
  assert.equal(isCustomSchemeLink('t3code://thread/1'), true)
  assert.equal(isCustomSchemeLink('t3code-dev://thread/1'), true)
  assert.equal(isCustomSchemeLink('https://github.com/org/repo/pull/12'), false)
  assert.equal(isPullRequestLink('https://github.com/org/repo/pull/12'), true)
  assert.equal(isPullRequestLink('https://t3.example.ts.net/t/1'), false)
})

test('session status helpers compute live vs frozen elapsed time, deduplicate detail, and pair grid facts', () => {
  assert.equal(isCodingSessionLive('running'), true)
  assert.equal(isCodingSessionLive('queued'), true)
  assert.equal(isCodingSessionLive('waiting'), true)
  assert.equal(isCodingSessionLive('failed'), false)
  assert.equal(isCodingSessionTerminal('completed'), true)
  assert.equal(isCodingSessionTerminal('failed'), true)
  assert.equal(isCodingSessionTerminal('closed'), true)
  assert.equal(isCodingSessionTerminal('running'), false)

  const now = Date.parse('2026-12-20T01:05:00Z')
  assert.equal(sessionElapsedMs(mk({ standing: 'completed' }), now), 120_000)
  assert.equal(
    sessionElapsedMs(mk({ standing: 'running', startedAt: '2026-12-20T01:00:00Z', finishedAt: null }), now),
    300_000,
  )
  assert.equal(
    sessionElapsedMs(mk({ standing: 'queued', startedAt: null, finishedAt: null, updatedAt: '2026-12-20T01:02:00Z' }), now),
    180_000,
  )

  assert.equal(shouldShowDetailSeparate('All green', 'All green\n'), false)
  assert.equal(shouldShowDetailSeparate('Summary line', '$ npm test\nPASS'), true)
  assert.equal(shouldShowDetailSeparate(null, 'output'), false)

  const paired = fullCodingFacts([
    { key: 'command', wide: true },
    { key: 'elapsed' },
    { key: 'lastActivity' },
    { key: 'session' },
  ])
  assert.equal(paired[0].wide, true)
  assert.equal(paired[1].wide, undefined)
  assert.equal(paired[2].wide, undefined)
  assert.equal(paired[3].wide, true)
})
