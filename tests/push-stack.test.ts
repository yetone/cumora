/**
 * The two boxes of a pushed phone screen (src/mobile/PushStack.tsx). The
 * stylesheet moves the screen underneath aside by
 * `.nx-push__under:has(+ .nx-push__over)`, so the boxes have to stay
 * neighbours, and a covered screen must take neither taps nor focus. The
 * slides themselves need a browser.
 */
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer, type ViteDevServer } from 'vite'

let server: ViteDevServer
let PushStack: typeof import('../src/mobile/PushStack')['PushStack']

before(async () => {
  Object.defineProperty(globalThis, 'localStorage', { value: { getItem: () => null, setItem: () => {}, removeItem: () => {} } })
  server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL('..', import.meta.url)),
    resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
    server: { middlewareMode: true, watch: null },
    appType: 'custom',
  })
  PushStack = (await server.ssrLoadModule('/src/mobile/PushStack.tsx')).PushStack
})

after(() => server?.close())

const html = (top: string | null, split = false) => renderToStaticMarkup(createElement(PushStack, { base: 'list', top, split, onBack: () => {} }))

test('a screen is inert exactly while another one covers it', () => {
  assert.equal(html(null), '<div class="nx-push__under nx-phone__base">list</div>')
  assert.equal(html('room'), '<div class="nx-push__under nx-phone__base" inert="">list</div><div class="nx-push__over nx-phone__pushed">room</div>')
})

test('on a split screen the screen beside the other one stays live', () => {
  assert.equal(html('room', true), '<div class="nx-push__under nx-phone__base" data-split="true">list</div><div class="nx-push__over nx-phone__pushed" data-split="true">room</div>')
})
