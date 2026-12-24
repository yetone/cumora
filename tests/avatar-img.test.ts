/**
 * What happens to an avatar's picture that does not load (src/lib/avatarCache.ts).
 * The mistakes worth catching: a failed <img> that stays on screen or comes back
 * for every retry, a second avatar of the same picture that tries it in sight
 * again, a picture that stays away after the network is back, and retries for
 * pictures that nothing shows. There is no DOM in the test runner, so plain
 * objects stand in for the window, the document and the pictures.
 */
import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { avatarImgFailed, failAvatarImg, wakeAvatarImgs, watchAvatarImg } from '../src/lib/avatarCache'

/** Every picture a retry asked for, in order. */
const asked: string[] = []
const loads = new Set<string>()
const listeners: Record<string, () => void> = {}
const page = { visibilityState: 'visible' }

class Probe {
  onload?: () => void
  onerror?: () => void
  referrerPolicy = ''
  set src(url: string) {
    assert.equal(this.referrerPolicy, 'no-referrer', 'a retry must not tell another host where the app runs')
    asked.push(url)
    if (loads.has(url)) this.onload?.()
    else this.onerror?.()
  }
}
const listen = (type: string, fn: () => void) => { listeners[type] = fn }
Object.assign(globalThis, {
  Image: Probe,
  window: { addEventListener: listen },
  document: { addEventListener: listen, get visibilityState() { return page.visibilityState } },
})

const url = (name: string) => `https://cumora.test/uploads/avatars/${name}.webp`
const askedFor = (src: string) => asked.filter((one) => one === src).length
const clock = (t: TestContext) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  return (ms: number) => t.mock.timers.tick(ms)
}

test('a picture that fails gives way at once, in every avatar that shows it', (t) => {
  clock(t)
  const src = url('gone')
  const told: string[] = []
  watchAvatarImg(src, () => told.push('row'))
  watchAvatarImg(src, () => told.push('header'))
  assert.equal(avatarImgFailed(src), false)

  failAvatarImg(src)
  assert.equal(avatarImgFailed(src), true)
  assert.deepEqual(told, ['row', 'header'])

  // The header's own <img> fails a moment later: nothing new to say.
  failAvatarImg(src)
  assert.deepEqual(told, ['row', 'header'])
  assert.equal(avatarImgFailed(url('fine')), false)
})

test('it is tried again three times, later each time, and then left until the app wakes', (t) => {
  const tick = clock(t)
  const src = url('down')
  let told = 0
  watchAvatarImg(src, () => { told++ })
  failAvatarImg(src)

  tick(499)
  assert.equal(askedFor(src), 0)
  tick(1)
  assert.equal(askedFor(src), 1)
  tick(1000)
  assert.equal(askedFor(src), 2)
  tick(1500)
  assert.equal(askedFor(src), 3)
  tick(60_000)
  assert.equal(askedFor(src), 3)
  assert.equal(told, 1, 'a retry that fails changes nothing on screen')

  // A tab that goes to the background wakes nothing.
  page.visibilityState = 'hidden'
  listeners.visibilitychange()
  tick(60_000)
  assert.equal(askedFor(src), 3)

  page.visibilityState = 'visible'
  listeners.visibilitychange()
  tick(500)
  assert.equal(askedFor(src), 4)
  // The server answers again while that round of retries runs: no second round beside it.
  wakeAvatarImgs()
  tick(500)
  assert.equal(askedFor(src), 4)

  // The network is back, and so is the picture, with the retry that was due next.
  loads.add(src)
  listeners.online()
  tick(1000)
  assert.equal(avatarImgFailed(src), false)
  assert.equal(told, 2)
  tick(60_000)
  assert.equal(askedFor(src), 5, 'a picture that loaded is not asked for again')
})

test('a failed picture that no avatar shows waits for one, and is then tried out of sight', (t) => {
  const tick = clock(t)
  const src = url('left')
  const unwatch = watchAvatarImg(src, () => {})
  failAvatarImg(src)
  for (const wait of [500, 1000, 1500]) tick(wait)
  assert.equal(askedFor(src), 3)

  unwatch()
  listeners.online()
  tick(60_000)
  assert.equal(askedFor(src), 3, 'the app woke, and nothing shows the picture')

  // A row with it scrolls into view. It starts without the picture.
  watchAvatarImg(src, () => {})
  assert.equal(avatarImgFailed(src), true)
  tick(500)
  assert.equal(askedFor(src), 4)

  // A second row of it mounts while that retry is under way: no retries of its own.
  watchAvatarImg(src, () => {})
  for (const wait of [1000, 1500, 60_000]) tick(wait)
  assert.equal(askedFor(src), 6)
})
