/**
 * A BYOA agent must be able to tell that a message carried a file.
 *
 * A user sent a 626KB zip and asked "这个能看到么". The agent answered, truthfully,
 * that it saw only the text — the attachment was in `messages.attachment`, was
 * selected by `loadInbox`, and reached the daemon, and then `snapshotUnread`
 * built each digest line from `row.body` alone. `daemon.ts` contained no
 * reference to `attachment` at all. The cloud path (turn.ts) always surfaced
 * them; only the BYOA path dropped them.
 *
 * Run: node --import tsx --test server/src/__tests__/agents-computer-attachment-visibility.test.ts
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

process.env.CUMORA_RUNTIME_CLIENT = 'http'
process.env.OPENAI_API_KEY ??= 'test-key'

const { AgentRunner, attachmentNote, attachmentNotes } = await import('../agents/computer/daemon.js')

test('the reported zip is now visible to the agent', () => {
  const note = attachmentNote({
    name: 'talking-head-visual-director-v1.0.zip',
    kind: 'file',
    mime: 'application/zip',
    size: 626 * 1024,
    url: 'https://cdn.cumora.ai/a/abc?sig=1',
  })
  assert.match(note, /talking-head-visual-director-v1\.0\.zip/)
  assert.match(note, /application\/zip/)
  assert.match(note, /626KB/)
  // The agent has to be able to actually fetch it, not just know it exists.
  assert.match(note, /https:\/\/cdn\.cumora\.ai\/a\/abc\?sig=1/)
})

test('a message with no attachment gains nothing', () => {
  assert.equal(attachmentNote(null), '')
  assert.equal(attachmentNote(undefined), '')
  assert.equal(attachmentNote({}), '  [attachment: file]')
})

test('megabyte sizes read as megabytes', () => {
  assert.match(attachmentNote({ name: 'a.mov', size: 5 * 1024 * 1024 }), /5\.0MB/)
  // Never report a real file as "0KB".
  assert.match(attachmentNote({ name: 'tiny.txt', size: 12 }), /1KB/)
})

test('hostile fields cannot run away with the digest line', () => {
  const note = attachmentNote({
    name: 'x'.repeat(5000),
    mime: 'y'.repeat(5000),
    size: Number.NaN,
    // Not http(s): must not be offered to the agent as something to fetch.
    url: 'file:///etc/passwd',
  })
  assert.ok(note.length < 260, `digest line must stay bounded, got ${note.length}`)
  assert.equal(note.includes('file:///etc/passwd'), false, 'only http(s) urls are surfaced')
  assert.equal(note.includes('NaN'), false)
})

test('the inbox digest does not expose signed attachment URLs', () => {
  const notes = attachmentNotes([{
    name: 'data.csv',
    kind: 'file',
    mime: 'text/csv',
    size: 12,
    url: 'https://cdn.cumora.ai/a/abc?sig=secret',
  }])
  assert.match(notes, /data\.csv/)
  assert.equal(notes.includes('cdn.cumora.ai'), false)
  assert.equal(notes.includes('sig=secret'), false)
})

// Sixteen 50 KiB files in one message made an 800 KiB prompt, and every unread
// message could add as much again.
const textFiles = (count: number) => Array.from({ length: count }, (_, i) => ({
  name: `log-${i}.txt`, kind: 'file' as const, mime: 'text/plain', key: `attachments/log-${i}.txt`, size: 50 * 1024,
}))

test('the text files of one wake share one excerpt allowance, newest message first', async (t) => {
  const inbox = ['old', 'new'].map((id) => ({
    id, conversation_id: 'dm-1', conversation_kind: 'direct', author_kind: 'human', kind: 'text', body: id, attachments: textFiles(16),
  }))
  t.mock.method(globalThis, 'fetch', async () => Response.json({ rows: inbox }))
  const runner = new AgentRunner(
    { serverUrl: 'https://server.example.test', computerId: 'fixture', deviceToken: 'fixture' },
    { id: 'fixture', name: 'Fixture', role: null, systemPrompt: null, engine: 'claude', model: null, fastModel: null },
    'claude',
  ) as unknown as {
    attachmentCache: { materialize(id: string, files: ReturnType<typeof textFiles>): Promise<unknown> }
    snapshotUnread(token: () => Promise<string>): Promise<{ digest: string }>
  }
  t.mock.method(runner.attachmentCache, 'materialize', async (id: string, files: ReturnType<typeof textFiles>) => ({
    files: files.map((attachment) => ({ attachment, path: `/home/${id}/${attachment.name}`, text: `${id} `.repeat(5_000), textTruncated: true })),
    failures: [],
  }))

  const { digest } = await runner.snapshotUnread(async () => 'token')
  assert.ok(Buffer.byteLength(digest) < 120 * 1024, `the digest is ${Buffer.byteLength(digest)} bytes`)
  assert.match(digest, /new new new/)
  assert.doesNotMatch(digest, /old old old/)
  // Every file still gives its path, in message order.
  for (const id of ['old', 'new']) for (const { name } of textFiles(16)) assert.ok(digest.includes(`/home/${id}/${name}`))
  assert.ok(digest.indexOf('/home/old/') < digest.indexOf('/home/new/'))
})
