/**
 * The iOS status bar's ground follows the app's appearance.
 *
 * With `overlaysWebView: false`, @capacitor/status-bar on iOS draws its own
 * view behind the status bar in capacitor.config's color, #fafafa. Unless
 * lib/native sends the theme color on iOS too, dark mode shows light glyphs
 * on that light strip above a dark app.
 *
 * This boots lib/native on a fake iOS bridge that records every native call.
 */
import assert from 'node:assert/strict'
import { before, describe, it } from 'node:test'

interface NativeCall { plugin: string; method: string; options: unknown }

const calls: NativeCall[] = []
const promise = (name: string) => ({ name, rtype: 'promise' })
const callback = (name: string) => ({ name, rtype: 'callback' })
const events = new EventTarget()

Object.assign(globalThis, {
  window: globalThis,
  // @capacitor/core reports 'ios' when WKWebView's message handler exists.
  webkit: { messageHandlers: { bridge: {} } },
  Capacitor: {
    PluginHeaders: [
      { name: 'StatusBar', methods: ['setStyle', 'setBackgroundColor', 'setOverlaysWebView'].map(promise) },
      { name: 'SplashScreen', methods: [promise('hide')] },
      { name: 'Keyboard', methods: [callback('addListener')] },
      { name: 'App', methods: [callback('addListener')] },
    ],
    nativePromise: (plugin: string, method: string, options: unknown) => {
      calls.push({ plugin, method, options })
      return Promise.resolve({})
    },
    nativeCallback: () => 'callback-id',
  },
  document: { documentElement: { classList: { contains: (name: string) => name === 'dark' } } },
  addEventListener: events.addEventListener.bind(events),
  dispatchEvent: events.dispatchEvent.bind(events),
})

const { bootNative } = await import('../src/lib/native')

function statusBar(method: string, from: NativeCall[] = calls): unknown[] {
  return from.filter((c) => c.plugin === 'StatusBar' && c.method === method).map((c) => c.options)
}

describe('iOS status bar appearance', () => {
  let atBoot: NativeCall[] = []
  before(async () => {
    await bootNative()
    atBoot = [...calls]
  })

  it('paints the dark ground at boot when the page starts dark', () => {
    assert.deepEqual(statusBar('setStyle', atBoot), [{ style: 'DARK' }])
    assert.deepEqual(statusBar('setBackgroundColor', atBoot), [{ color: '#0a0a0b' }])
  })

  it('repaints the ground when the appearance changes', async () => {
    calls.length = 0
    dispatchEvent(new CustomEvent('cumora:appearance', { detail: 'light' }))
    await new Promise((resolve) => setImmediate(resolve))
    assert.deepEqual(statusBar('setStyle'), [{ style: 'LIGHT' }])
    assert.deepEqual(statusBar('setBackgroundColor'), [{ color: '#fafafa' }])
  })
})
