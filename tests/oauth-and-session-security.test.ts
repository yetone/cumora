/**
 * Regression tests for mobile OAuth token log redaction and stale-token 401
 * session preservation.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, describe, it, mock } from 'node:test'
import { fileURLToPath } from 'node:url'
import { createServer, type ViteDevServer } from 'vite'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

describe('OAuth deep-link token redaction', () => {
  it('never writes OAuth callback URLs or live session tokens to console logs on native appUrlOpen', async () => {
    const logged: string[] = []
    const recordLog = (...args: unknown[]) => {
      logged.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '))
    }

    let appUrlOpenHandler: ((event: { url: string }) => void) | null = null
    const events = new EventTarget()
    const promise = (name: string) => ({ name, rtype: 'promise' })
    const callback = (name: string) => ({ name, rtype: 'callback' })

    let throwOnReplaceState = false
    let latestReplacedUrl = ''

    const prevWindow = (globalThis as Record<string, unknown>).window
    const prevWebkit = (globalThis as Record<string, unknown>).webkit
    const prevCapacitor = (globalThis as Record<string, unknown>).Capacitor
    const prevDocument = (globalThis as Record<string, unknown>).document
    const prevLocation = (globalThis as Record<string, unknown>).location
    const prevHistory = (globalThis as Record<string, unknown>).history
    const prevCustomEvent = globalThis.CustomEvent

    Object.assign(globalThis, {
      window: globalThis,
      webkit: { messageHandlers: { bridge: {} } },
      Capacitor: {
        PluginHeaders: [
          { name: 'StatusBar', methods: ['setStyle', 'setBackgroundColor', 'setOverlaysWebView'].map(promise) },
          { name: 'SplashScreen', methods: [promise('hide')] },
          { name: 'Keyboard', methods: [callback('addListener')] },
          { name: 'App', methods: [callback('addListener')] },
          { name: 'Browser', methods: [promise('close'), promise('open')] },
        ],
        nativePromise: () => Promise.resolve({}),
        nativeCallback: (plugin: string, method: string, options: { eventName?: string }, cb?: (data: { url: string }) => void) => {
          if (plugin === 'App' && method === 'addListener' && options?.eventName === 'appUrlOpen' && cb) {
            appUrlOpenHandler = cb
          }
          return 'cb-1'
        },
      },
      document: { documentElement: { classList: { contains: () => false } } },
      location: { pathname: '/', search: '', hash: '' },
      history: {
        replaceState: (_data: unknown, _unused: string, url: string) => {
          if (throwOnReplaceState) throw new Error('simulated history failure')
          latestReplacedUrl = url
        },
      },
      addEventListener: events.addEventListener.bind(events),
      removeEventListener: events.removeEventListener.bind(events),
      dispatchEvent: events.dispatchEvent.bind(events),
    })

    const logMock = mock.method(console, 'log', recordLog)
    const warnMock = mock.method(console, 'warn', recordLog)
    try {
      const { bootNative } = await import('../src/lib/native')
      await bootNative()
      assert.ok(appUrlOpenHandler, 'expected bootNative to register an appUrlOpen listener')

      const receivedTokens: string[] = []
      events.addEventListener('cumora:oauth-token', ((ev: CustomEvent<string>) => {
        receivedTokens.push(ev.detail)
      }) as EventListener)

      const secretToken = 'sec_live_oauth_token_9f8e7d6c5b4a'
      appUrlOpenHandler!({ url: `cumora://auth#token=${secretToken}&companyId=co-test` })
      await new Promise((resolve) => setImmediate(resolve))

      assert.equal(latestReplacedUrl, `/#token=${secretToken}&companyId=co-test`)
      assert.deepEqual(receivedTokens, [`#token=${secretToken}&companyId=co-test`])

      // Also exercise the catch branch when replaceState throws.
      throwOnReplaceState = true
      appUrlOpenHandler!({ url: `cumora://auth#token=${secretToken}_err` })
      await new Promise((resolve) => setImmediate(resolve))

      for (const line of logged) {
        assert.equal(
          line.includes(secretToken),
          false,
          `expected OAuth session token to be absent from console output, got: ${line}`,
        )
      }
    } finally {
      logMock.mock.restore()
      warnMock.mock.restore()
      Object.assign(globalThis, {
        window: prevWindow,
        webkit: prevWebkit,
        Capacitor: prevCapacitor,
        document: prevDocument,
        location: prevLocation,
        history: prevHistory,
        CustomEvent: prevCustomEvent,
      })
    }
  })

  it('iOS Swift delegates and WebAuthPlugin never pass raw URLs to NSLog', () => {
    for (const rel of [
      'ios/App/App/AppDelegate.swift',
      'ios/App/App/SceneDelegate.swift',
      'ios/App/App/WebAuthPlugin.swift',
    ]) {
      const source = readFileSync(`${ROOT}/${rel}`, 'utf8')
      const logLines = source.split('\n').filter((line) => line.includes('NSLog('))
      for (const line of logLines) {
        assert.equal(
          /absoluteString|callbackUrl/i.test(line),
          false,
          `${rel} must not pass full URLs or callbackUrl to NSLog: ${line.trim()}`,
        )
      }
    }
  })
})

describe('Stale-token 401 session protection', () => {
  let server: ViteDevServer
  let auth: typeof import('../src/stores/auth')['useAuth']
  let clientHttp: typeof import('../src/api/client')['http']
  let adminApi: typeof import('../src/admin/api')
  const storageDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const originalFetch = globalThis.fetch

  before(async () => {
    const store = new Map<string, string>()
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => { store.set(k, v) },
        removeItem: (k: string) => { store.delete(k) },
      },
    })
    server = await createServer({
      configFile: false,
      root: ROOT,
      resolve: { alias: { '@': `${ROOT}/src` } },
      server: { middlewareMode: true, watch: null },
      appType: 'custom',
    })
    auth = (await server.ssrLoadModule('/src/stores/auth.ts')).useAuth
    clientHttp = (await server.ssrLoadModule('/src/api/client.ts')).http
    adminApi = await server.ssrLoadModule('/src/admin/api.ts') as typeof import('../src/admin/api')
  })

  after(async () => {
    globalThis.fetch = originalFetch
    await server?.close()
    if (storageDescriptor) Object.defineProperty(globalThis, 'localStorage', storageDescriptor)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  })

  it('does not sign out a newer session when an in-flight request from an older token returns 401', async () => {
    let releaseStale!: () => void
    const staleGate = new Promise<void>((resolve) => { releaseStale = resolve })

    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const authHeader = (init?.headers as Record<string, string> | undefined)?.authorization
      if (authHeader === 'Bearer token-stale') {
        await staleGate
        return new Response(JSON.stringify({ error: 'expired session' }), {
          status: 401,
          headers: { 'content-type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch

    auth.setState({ token: 'token-stale', user: { id: 'u1', email: 'a@test', name: 'Alice' } })
    const inFlight = clientHttp('/conversations')

    // User completes a fresh sign-in while the old request is still in flight.
    auth.setState({ token: 'token-fresh', user: { id: 'u1', email: 'a@test', name: 'Alice' } })
    releaseStale()

    await assert.rejects(inFlight, /401/)
    assert.equal(auth.getState().token, 'token-fresh', 'stale 401 must not wipe the newer session token')
  })

  it('does not sign out a newer session when an unauthenticated request or stale admin request returns 401', async () => {
    let releaseUnauthed!: () => void
    const unauthedGate = new Promise<void>((resolve) => { releaseUnauthed = resolve })

    globalThis.fetch = (async () => {
      await unauthedGate
      return new Response(JSON.stringify({ error: 'unauthorized' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch

    auth.setState({ token: null, user: null })
    const unauthedReq = clientHttp('/conversations')
    auth.setState({ token: 'token-fresh-2', user: { id: 'u2', email: 'b@test', name: 'Bob' } })
    releaseUnauthed()

    await assert.rejects(unauthedReq, /401/)
    assert.equal(auth.getState().token, 'token-fresh-2')

    // Admin client: stale 401 must also preserve a newer session.
    let releaseAdmin!: () => void
    const adminGate = new Promise<void>((resolve) => { releaseAdmin = resolve })
    globalThis.fetch = (async () => {
      await adminGate
      return new Response(JSON.stringify({ error: 'unauthorized' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch

    auth.setState({ token: 'admin-old', user: { id: 'u2', email: 'b@test', name: 'Bob' } })
    const adminReq = adminApi.adminApi.me()
    auth.setState({ token: 'admin-new', user: { id: 'u2', email: 'b@test', name: 'Bob' } })
    releaseAdmin()

    await assert.rejects(adminReq, /signed out/)
    assert.equal(auth.getState().token, 'admin-new')
  })

  it('still clears the active session when the current token receives a 401', async () => {
    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ error: 'session revoked' }), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      })) as typeof fetch

    auth.setState({ token: 'token-current', user: { id: 'u3', email: 'c@test', name: 'Carol' } })
    await assert.rejects(clientHttp('/conversations'), /401/)
    assert.equal(auth.getState().token, null, 'a 401 for the active token must clear the session')
  })
})
