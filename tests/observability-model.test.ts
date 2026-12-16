import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildFileTree, fileView, runStatus, traceText, usd } from '../src/next/sections/observability/model'

const file = (path: string) => ({ path, size: 1, lineCount: 1, updatedAt: '2026-12-16T00:00:00Z' })

describe('observability', () => {
  it('shows a status the build does not know without a label or a tone', () => {
    assert.equal(runStatus('waiting_daemon'), null)
    assert.equal(runStatus('toString'), null)
    assert.deepEqual(runStatus('failed'), { key: 'obs.status.failed', tone: 'bad' })
  })

  it('keeps small dollar amounts readable and drops zeros past the cents', () => {
    assert.equal(usd(10.55), '$10.55')
    assert.equal(usd(1.5), '$1.50')
    assert.equal(usd(0.84), '$0.84')
    assert.equal(usd(0.2), '$0.20')
    assert.equal(usd(0.006), '$0.006')
    assert.equal(usd(0.000412), '$0.000412')
    assert.equal(usd(0), '$0.00')
    assert.equal(usd(-1.25), '-$1.25')
  })

  it('builds the workspace tree with folders first, then by name', () => {
    const tree = buildFileTree([file('b.md'), file('notes/z.md'), file('a.ts'), file('notes/deep/x.txt'), file('notes/a.md')])
    assert.deepEqual(tree.map((n) => `${n.kind}:${n.path}`), ['folder:notes', 'file:a.ts', 'file:b.md'])
    assert.deepEqual(tree[0].children.map((n) => `${n.kind}:${n.path}`), ['folder:notes/deep', 'file:notes/a.md', 'file:notes/z.md'])
    assert.equal(tree[0].children[0].children[0].file?.path, 'notes/deep/x.txt')
  })

  it('renders Markdown, highlights known code and leaves the rest as text', () => {
    assert.deepEqual(fileView('notes/plan.MD'), { kind: 'markdown' })
    assert.deepEqual(fileView('src/main.ts'), { kind: 'code', lang: 'typescript' })
    assert.deepEqual(fileView('Makefile'), { kind: 'text' })
  })

  it('reads a payload the server cut', () => {
    assert.deepEqual(traceText({ text: 'abc', length: 3912, truncated: true }), { text: 'abc', length: 3912, truncated: true })
    assert.deepEqual(traceText('plain'), { text: 'plain', truncated: false })
    assert.equal(traceText({ other: 1 }), null)
  })
})
