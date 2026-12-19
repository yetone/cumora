import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { type AgentFields, checkRequest, MAX_STYLE_BYTES, requestSummary, secretShape, styleChanges } from '../agentChanges.js'
import { pool } from '../db/pool.js'
import { diffLines } from '../diff.js'
import { redact } from '../redact.js'

after(async () => {
  await pool.end().catch(() => {})
  const { redis, sub } = await import('../redis.js')
  redis.disconnect()
  sub.disconnect()
})

const STYLE = 'Short answers.\nKind to people.'
const TOKEN = 'ghp_0123456789abcdefghijABCDEFGHIJ012345'
const iris: AgentFields = { name: 'Iris', style: STYLE, engine: 'default', model: 'opus' }

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const ALNUM = `${LETTERS}0123456789`
const B64 = `${ALNUM}+/`
const B64URL = `${ALNUM}-_`
const HEX = '0123456789abcdef'
const DIGITS = '0123456789'
const LOWER_ALNUM = 'abcdefghijklmnopqrstuvwxyz0123456789'

/** Random-looking values from a fixed seed (mulberry32), so every run tests
 *  the same ones and the repository holds no value shaped like a secret. */
function seeded(seed: number): (length: number, alphabet: string) => string {
  let state = seed
  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
  return (length, alphabet) => Array.from({ length }, () => alphabet[Math.floor(next() * alphabet.length)]).join('')
}

const secretIn = (key: 'name' | 'style', shape: string) =>
  ({ error: `the ${key} looks like it holds a secret (${shape}), which every room the agent speaks in would see; leave it out` })

test('a create needs a name and a style of hiring length, checks the model as the editor does, and leaves which engines exist to the computer check', () => {
  assert.deepEqual(checkRequest({ action: 'create', name: ' Mira ', style: `  ${STYLE}\n`, model: 'default' }, null),
    { after: { name: 'Mira', style: STYLE, model: null } })
  assert.match((checkRequest({ action: 'create', style: STYLE }, null) as { error: string }).error, /^a create needs --name/)
  assert.deepEqual(checkRequest({ action: 'create', name: '  ', style: STYLE }, null), { error: 'the name must not be empty' })
  assert.deepEqual(checkRequest({ action: 'create', name: 'Mira' }, null), { error: 'the style (--file) must be at least 10 characters' })
  assert.deepEqual(checkRequest({ action: 'create', name: 'Mira', style: STYLE, model: 'opus; rm -rf /' }, null), { error: '--model opus; rm -rf / is not a model id' })
  assert.deepEqual(checkRequest({ action: 'create', name: 'Mira', style: STYLE, engine: 'Claude' }, null), { after: { name: 'Mira', style: STYLE, engine: 'claude' } })
  assert.deepEqual(checkRequest({ action: 'create', name: 'Mira', style: STYLE, engine: ' ' }, null), { error: '--engine needs an engine id such as claude, or default' })
  assert.deepEqual(checkRequest({ action: 'create', name: 'Mira', style: `${STYLE}\n${'가'.repeat(MAX_STYLE_BYTES / 3)}` }, null),
    { error: 'the style (--file) must be at most 100,000 bytes' }, 'counted in bytes, as the editor route takes them')
})

test('a name or style that holds a secret is refused, naming the field', () => {
  for (const [field, input] of [['name', { name: `Mira ${TOKEN}` }], ['style', { style: `${STYLE}\nKey: ${TOKEN}` }]] as const) {
    const refused = checkRequest({ action: 'update', ...input }, iris)
    assert.ok('error' in refused && refused.error.startsWith(`the ${field} looks like it holds a secret`), field)
  }
})

test("a name holds only letters of any script, digits, spaces and - _ . ', at most 64 characters, and no token", () => {
  for (const name of ['아이리스', '李华 2', "Ann-Marie O'Neil", 'qa_bot.v2', 'Zoë', `${'Ab '.repeat(21)}A`]) {
    assert.deepEqual(checkRequest({ action: 'update', name }, iris), { after: { name } }, name)
  }
  for (const name of ['Iris@ops', 'Iris/ops', 'Iris: ops', 'Iris 🌸', 'Iris\tops', 'Iris\nops', '<b>Iris</b>', `${'Ab '.repeat(21)}AB`]) {
    assert.deepEqual(checkRequest({ action: 'update', name }, iris), { error: "the name may hold only letters, digits, spaces and - _ . ', at most 64 characters" }, name)
  }
  assert.deepEqual(checkRequest({ action: 'update', name: seeded(1)(32, ALNUM) }, iris), secretIn('name', 'it holds what looks like a token'))
})

test('a style holding a secret that redact() has no pattern for is refused when it looks like one, naming the line and not the value', () => {
  const r = seeded(7)
  const shapes: Array<[line: string, why: string]> = [
    [`Use ${r(32, B64)} for staging.`, 'what looks like a token'],
    [`Pinned to ${r(40, HEX)} now.`, 'what looks like a token'],
    [`The session is ${r(20, B64URL)}.${r(40, B64URL)}.${r(43, B64URL)}`, 'what looks like a token'],
    [`AWS secret access key ${r(40, B64)}`, 'what looks like a token'],
    [`Slack ${r(10, DIGITS)}-${r(13, DIGITS)}-${r(13, DIGITS)}-${r(32, HEX)}`, 'what looks like a token'],
    [`Slack bot ${r(10, DIGITS)}-${r(13, DIGITS)}-${r(24, ALNUM)}`, 'what looks like a token'],
    [`Slack bot ${r(10, DIGITS)}-${r(13, DIGITS)}-KindToPeopleAlways`, 'what looks like a token'],
    [`Lowercase ${r(32, LOWER_ALNUM)} works too.`, 'what looks like a token'],
    [`SESSION=${r(32, B64URL)}`, 'what looks like a token'],
    [`Cookie sid=${r(18, ALNUM)}`, 'what looks like a token'],
    ['The password is Tr0ub4dor&3', 'a secret word with a value'],
    ['비밀번호는 hunter2! 입니다.', 'a secret word with a value'],
    ['토큰: q7Rk2v', 'a secret word with a value'],
    ['GitHub 토큰은 "letmein" 입니다.', 'a secret word with a value'],
    ['비밀번호: letmein', 'a secret word with a value'],
    ['비밀번호=letmein', 'a secret word with a value'],
    ['스테이징 비밀번호는 4821', 'a secret word with a value'],
    ['Sign in as ops with password hunter2-horse.', 'a secret word with a value'],
    ['The API key 9f8e7d6c5b4a opens the staging bucket.', 'a secret word with a value'],
    ['비밀번호가 hunter2입니다.', 'a secret word with a value'],
    ['스테이징 토큰을 x9Qk2mPz7Lw4로 바꿨습니다.', 'a secret word with a value'],
  ]
  for (const [line, why] of shapes) {
    assert.equal(redact(line), line, `redact() knows no pattern for: ${line}`)
    assert.deepEqual(checkRequest({ action: 'create', name: 'Mira', style: `${STYLE}\n${line}` }, null), secretIn('style', `line 3 holds ${why}`), line)
  }
  const jwt = [Buffer.from('{"alg":"HS256","typ":"JWT"}'), Buffer.from('{"sub":"iris"}')].map((b) => b.toString('base64url')).concat(r(43, B64URL)).join('.')
  for (const line of ['password: Tr0ub4dor&3', `Authorization: Bearer ${r(28, ALNUM)}`, jwt]) {
    const refused = checkRequest({ action: 'update', style: `${STYLE}\n${line}` }, iris)
    assert.ok('error' in refused && refused.error.startsWith('the style looks like it holds a secret') && !refused.error.includes(line.slice(-8)), line)
  }
})

test('prose passes in Korean and English: paths, links, versions, model ids, and secret words that hold no value or only name one', () => {
  const prose = [
    'You are the release manager. Answer in Korean (한국어) unless asked otherwise.',
    'Read src/app/chat/AskCard.tsx and server/src/agentChanges.ts, and https://docs.example.com/v2/guide/getting-started first.',
    'Release 2026-12-05T08:04:00Z ships 5.12.3-beta.2; use claude-opus-5-5 or gpt-6.2-sol, and gemini-4-hydrogen for drafts.',
    'Prefer snake_case_identifiers_for_python and camelCaseIdentifiersForTypeScript; edit settings.workspace.defaults first.',
    'Ask the owner for a token. The token is short-lived, the API key is rotated automatically, and the password is case-sensitive.',
    'Never print secrets, passwords or API keys in a reply; keep answers under 500 tokens.',
    'Authenticate with Bearer $GITHUB_TOKEN, and Bearer tokens expire after an hour.',
    '토큰은 `~/.credentials/t3code/<token file>`에 있습니다. 비밀번호는 관리자에게 물어보세요. DB 비밀번호는 $DB_PASSWORD 에 있습니다.',
    '- **시크릿:** `.env`에 두고, 답장에는 쓰지 않습니다. 이 토큰은 **토큰 사용량** 화면에 나오지 않습니다.',
    'PR 제목은 feat: 에이전트 생성 요청 추가처럼 씁니다. Repo: kargnas/example-setup#136.',
    '토큰은 1시간 뒤 만료되고, 비밀번호는 90일마다 바꿉니다. The token is 24 hours old at most.',
    'Escalate in https://kargnas.slack.com/archives/C012AB3CD/p1733389440123456 before paging anyone.',
    'Use the token v2 flow for Slack. Keep the password manager open; the token expires daily.',
    'API 키 100개까지 만들 수 있고, 토큰 2개를 먼저 발급합니다.',
    '| Token | Value | Usage |',
  ]
  for (const line of prose) assert.equal(secretShape(line), null, line)
  assert.deepEqual(checkRequest({ action: 'create', name: '릴리스 매니저', style: prose.join('\n') }, null),
    { after: { name: '릴리스 매니저', style: prose.join('\n') } })
})

test('random values from a fixed seed are refused at least 995 times in 1000, hex always, and letters alone at least 940 times', () => {
  const r = seeded(42)
  const kinds = [
    [B64, 32, 5], [B64, 40, 5], [B64URL, 24, 5], [B64URL, 32, 5], [LOWER_ALNUM, 24, 5], [LOWER_ALNUM, 32, 5], [ALNUM, 24, 5], [HEX, 24, 0], [LETTERS, 32, 60],
  ] as const
  for (const [alphabet, length, most] of kinds) {
    let passed = 0
    for (let i = 0; i < 1000; i++) if (!secretShape(r(length, alphabet))) passed++
    assert.ok(passed <= most, `${passed} of 1000 values of ${length} characters from ${alphabet.slice(-4)} passed`)
  }
})

test('the secret check takes linear time on the longest style a request can hold', () => {
  // Each line repeats a run that a pattern could restart inside of and rescan
  // to its end, or holds one long run after a secret word that a pattern could
  // split many ways; a pattern that does takes seconds on a line this long.
  const repeated = ['token_', 'password_', 'token: a ', '=a', 'a.', 'a-', 'bearer ', '토큰은 ', 'password a1b2c3 ']
    .map((unit) => unit.repeat(Math.ceil(MAX_STYLE_BYTES / unit.length)))
  const long = [`token${' '.repeat(MAX_STYLE_BYTES)}`, `token:${' '.repeat(MAX_STYLE_BYTES)}`, `토큰${'*'.repeat(MAX_STYLE_BYTES)}`]
  for (const whole of [...repeated, ...long]) {
    const line = whole.slice(0, MAX_STYLE_BYTES)
    const start = performance.now()
    secretShape(line)
    const ms = performance.now() - start
    assert.ok(ms < 200, `${JSON.stringify(line.slice(0, 16))}: ${ms.toFixed(0)} ms for ${MAX_STYLE_BYTES} characters`)
  }
})

test('a style sent back with the [redacted] mark of a masked secret is refused, one it held already is not', () => {
  const holding = { ...iris, style: `${STYLE}\nDeploy with ${TOKEN}` }
  const resent = checkRequest({ action: 'update', style: `${redact(holding.style)}\nOne more line.` }, holding)
  assert.ok('error' in resent && resent.error.startsWith('the style holds [redacted]'), 'the secret would become the text [redacted]')
  const copied = checkRequest({ action: 'create', name: 'Mira', style: redact(holding.style) }, null)
  assert.ok('error' in copied && copied.error.startsWith('the style holds [redacted]'))
  const literal = { ...iris, style: `${STYLE}\nLogs print [redacted] for tokens.` }
  assert.deepEqual(checkRequest({ action: 'update', style: `${literal.style}\nOne more line.` }, literal), { after: { style: `${literal.style}\nOne more line.` } })
})

test('an update keeps only what changes, and a new engine clears the model pin it does not set', () => {
  assert.deepEqual(checkRequest({ action: 'update', name: 'Iris', style: `${STYLE}\n`, model: 'opus' }, iris), { after: {} })
  assert.deepEqual(checkRequest({ action: 'update', name: 'Iris Blunt', engine: 'default' }, iris), { after: { name: 'Iris Blunt' } })
  assert.deepEqual(checkRequest({ action: 'update', engine: 'codex' }, iris), { after: { engine: 'codex', model: null } })
  assert.deepEqual(checkRequest({ action: 'update', engine: 'codex' }, { ...iris, model: null }), { after: { engine: 'codex' } })
  assert.deepEqual(checkRequest({ action: 'update', engine: 'codex', model: 'gpt-6.2-sol' }, iris), { after: { engine: 'codex', model: 'gpt-6.2-sol' } })
  assert.deepEqual(checkRequest({ action: 'update', model: 'default' }, iris), { after: { model: null } })
  assert.deepEqual(checkRequest({ action: 'update', style: 'short' }, iris), { error: 'the style (--file) must be at least 10 characters' })
})

test('the style diff marks each removed and added line, a replaced line removed first', () => {
  assert.deepEqual(diffLines('a\nb\nc', 'a\nB\nc\nd'), [['=', 'a'], ['-', 'b'], ['+', 'B'], ['=', 'c'], ['+', 'd']])
  assert.deepEqual(diffLines('same', 'same'), [['=', 'same']])
  assert.deepEqual(diffLines('a\nb\nc', 'a'), [['=', 'a'], ['-', 'b'], ['-', 'c']])
  assert.deepEqual(styleChanges(STYLE, 'Short answers.\nBlunt with people.'), ['- Kind to people.', '+ Blunt with people.'])
  assert.deepEqual(styleChanges(null, 'One.\n\nTwo.'), ['+ One.', '+ ', '+ Two.'])
})

test('the request message lists what it sets and counts the style lines it changes without quoting any', () => {
  const created = requestSummary('Create agent Mira', null, { name: 'Mira', style: 'Uses fences.\nShort.', engine: 'default', model: null })
  assert.equal(created, ['Create agent Mira', 'engine: computer default', 'model: default', 'style: 2 lines, which an owner or admin reads on the card'].join('\n'))
  const changed = requestSummary('Change Iris', iris, { name: 'Iris Blunt', engine: 'codex', model: null, style: 'Short answers.\nBlunt with people.' })
  assert.equal(changed, [
    'Change Iris', 'name: Iris → Iris Blunt', 'engine: computer default → codex', 'model: opus → default',
    'style: +1 -1 lines, which an owner or admin reads on the card',
  ].join('\n'))
  for (const line of [...STYLE.split('\n'), 'Blunt with people.', 'Uses fences.']) {
    assert.ok(!created.includes(line) && !changed.includes(line), `the message quotes "${line}"`)
  }
})
