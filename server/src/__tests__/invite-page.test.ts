import assert from 'node:assert/strict'
import test from 'node:test'
import type { AddressInfo } from 'node:net'
import express from 'express'
import { invitePage } from '../invite-page.js'

const HTML = '<html><head><title>Cumora</title></head><body><div id="root"></div></body></html>'

async function open(load: Parameters<typeof invitePage>[2]): Promise<string> {
  const server = express().get('/invite/:token', invitePage(HTML, 'https://app.example.com', load)).listen(0)
  try {
    const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/invite/abc`)
    assert.equal(res.status, 200)
    assert.match(res.headers.get('cache-control') ?? '', /no-store/)
    return await res.text()
  } finally {
    server.close()
  }
}

test('a working invite gets a card that names the inviter and the workspace', async () => {
  const page = await open(async (token) => {
    assert.equal(token, 'abc')
    return { status: 'valid', invitation: { inviterName: 'Mina Park', company: { name: 'Product Team' } } }
  })
  assert.match(page, /og:title" content="Mina Park invited you to Product Team on Cumora"/)
  assert.match(page, /og:image" content="https:\/\/app\.example\.com\/invite-card\.png"/)
  assert.ok(page.indexOf('og:title') < page.indexOf('</head>'))
})

test('names cannot break out of the tag or act as a replacement pattern', async () => {
  const page = await open(async () => ({
    status: 'valid', invitation: { inviterName: '"><script>x</script>', company: { name: "$' $& Team" } },
  }))
  assert.ok(!page.includes('<script>'))
  assert.match(page, /&quot;&gt;&lt;script&gt;x&lt;\/script&gt; invited you to \$&#39; \$&amp; Team on Cumora"/)
  assert.equal(page.match(/<\/head>/g)?.length, 1)
})

test('an invite that no longer works, or one that fails to load, still opens the plain page', async (t) => {
  t.mock.method(console, 'error', () => {})
  const invitation = { inviterName: 'Mina Park', company: { name: 'Product Team' } }
  assert.equal(await open(async () => ({ status: 'revoked', invitation })), HTML)
  assert.equal(await open(async () => ({ status: 'not_found' })), HTML)
  assert.equal(await open(async () => { throw new Error('database is down') }), HTML)
})
