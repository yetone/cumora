// The transcript must not move by itself. Each test drives the chat screen of
// a production build against a fake server and records, once per painted
// frame, where its rows are: at the newest message the view stays at the
// newest message, and while the person reads, the row they read stays put.
import type { Locator, Page } from '@playwright/test'
import { AGENTS, MERMAID, engineFailure, longReply, quoteOf } from './fake-data'
import { sleep } from './fake-server'
import { CHAT, ROOM, SHORT, THREAD, expect, note, test, type Room } from './harness'

const say = (room: Room, n: number, text: (i: number) => string, author = 'p-jordan', gapMs = 700) => async () => {
  for (let i = 0; i < n; i++) {
    room.server.addMessage(ROOM, author, text(i))
    await sleep(gapMs)
  }
}

/** Three agents answering at once, each at its own pace. */
const threeReplies = (room: Room, seed: number) => () => Promise.all([
  room.server.stream(ROOM, 'a-atlas', longReply(seed), { intervalMs: 25, seed }),
  sleep(400).then(() => room.server.stream(ROOM, 'a-nova', longReply(seed + 1), { intervalMs: 40, seed: seed + 1 })),
  sleep(800).then(() => room.server.stream(ROOM, 'a-sage', longReply(seed + 2), { intervalMs: 55, seed: seed + 2 })),
])

/** Tool calls, a thought, then the answer streaming in. */
const agentAtWork = (room: Room, seed: number) => async () => {
  for (let i = 0; i < 4; i++) {
    room.server.addMessage(ROOM, 'a-orion', '', { kind: 'tool', tool: { name: 'read_file', arg: `src/file${i}.ts`, status: 'done', detail: 'Read 120 lines.' } })
    await sleep(400)
  }
  room.server.addMessage(ROOM, 'a-orion', '', { kind: 'thought', body: 'Comparing the two approaches before I answer.' })
  await sleep(400)
  await room.server.stream(ROOM, 'a-orion', longReply(seed), { intervalMs: 40, seed })
}

/** A long line of one agent's failures, opened, with three messages under it. */
async function openFailureLine(room: Room) {
  for (let i = 0; i < 30; i++) room.server.addMessage(ROOM, 'a-atlas', engineFailure(`timeout ${i}`), { kind: 'system' })
  const below = [0, 1, 2].map((i) => room.server.addMessage(ROOM, 'p-jordan', `Back after the outage, ${i + 1}.`))
  await room.settle()
  await room.page.locator(`${CHAT.scroller} .nx-run__pill`).last().click()
  await room.settle()
  return { below, close: room.page.locator(`${CHAT.scroller} .nx-run .nx-run__action`).last() }
}

/** Presses a quote as a person does: a finger taps it, which starts a new
 *  touch, and a mouse clicks its lower edge, which the row's hover toolbar
 *  leaves uncovered. */
async function pressQuote(quote: Locator, touch: boolean) {
  if (touch) return quote.tap()
  const box = await quote.boundingBox()
  if (!box) throw new Error('the quote is not on screen')
  await quote.click({ position: { x: box.width / 2, y: box.height - 4 } })
}

const still = (m: { maxOff: number; lostFrames?: number }) => {
  expect(m.maxOff, 'pixels the view moved by itself').toBeLessThanOrEqual(1)
  expect(m.lostFrames ?? 0, 'frames the row being read was gone from the page').toBe(0)
}

/** The newest row of a room opened at its end sits right above the composer. */
const atComposer = (m: { frames: number; framesOff: number; endGap: number | null }) => {
  expect(m.frames, 'frames recorded').toBeGreaterThan(0)
  expect(m.framesOff, 'frames drawn before the newest row was in its place').toBe(0)
  expect(m.endGap, 'pixels between the newest row and the composer').toBeGreaterThanOrEqual(0)
  expect(m.endGap, 'pixels between the newest row and the composer').toBeLessThanOrEqual(16)
}

test.describe('opening a room', () => {
  test.use({ recordOpen: true })

  test('a long room shows its newest message from the first frame', async ({ room }) => {
    await room.open(ROOM)
    const m = note(await room.opened())
    atComposer(m)
    expect(m.endDist).toBeLessThanOrEqual(1)
  })

  test('a short room shows its rows above the composer from the first frame', async ({ room }) => {
    await room.open(SHORT)
    atComposer(note(await room.opened()))
  })
})

test.describe('at the newest message, the view stays at it', () => {
  test('when messages arrive', async ({ room }) => {
    await room.open(ROOM)
    still(note(await room.pinned(say(room, 5, (i) => `New message number ${i + 1}, a little longer so it may wrap onto a second line on a phone.`))))
  })

  test('when messages arrive in a room shorter than the screen', async ({ room }) => {
    await room.open(SHORT)
    still(note(await room.pinned(async () => {
      for (let i = 0; i < 3; i++) {
        room.server.addMessage(SHORT, AGENTS[i], `Reply ${i + 1} in a short room.`)
        await sleep(700)
      }
    })))
  })

  test('when a reply streams in', async ({ room }) => {
    await room.open(ROOM)
    still(note(await room.pinned(() => room.server.stream(ROOM, 'a-atlas', longReply(11), { intervalMs: 40, seed: 3 }))))
  })

  test('when a reply streams in fast', async ({ room }) => {
    await room.open(ROOM)
    still(note(await room.pinned(() => room.server.stream(ROOM, 'a-nova', longReply(13), { intervalMs: 8, seed: 5 }))))
  })

  test('when three agents answer at once', async ({ room }) => {
    await room.open(ROOM)
    still(note(await room.pinned(threeReplies(room, 21))))
  })

  test('when an agent works: tool calls, a thought, an answer', async ({ room }) => {
    await room.open(ROOM)
    still(note(await room.pinned(agentAtWork(room, 31))))
  })

  test('when the newest row comes back under a new key, taller', async ({ room, page }) => {
    await room.open(ROOM)
    // One agent's failures in a row draw as one line, keyed by the newest failure.
    // A short reason keeps its pill on one line; a long one, cut to fit, takes a second.
    for (let i = 0; i < 3; i++) room.server.addMessage(ROOM, 'a-atlas', engineFailure(`e${i}`), { kind: 'system' })
    await room.settle()
    const line = page.locator(`${CHAT.scroller} .nx-run`).last()
    const short = await line.evaluate((el) => el.getBoundingClientRect().height)
    still(note(await room.pinned(async () => {
      room.server.addMessage(ROOM, 'a-atlas', engineFailure(`the provider answered with an error ${'that goes on '.repeat(12)}past the width of a desktop window`), { kind: 'system' })
      await sleep(700)
      room.server.addMessage(ROOM, 'p-jordan', 'Back after the outage.')
    })))
    expect(await line.evaluate((el) => el.getBoundingClientRect().height), 'the height of the line').toBeGreaterThan(short)
  })

  test('when rows grow late: reactions and a diagram', async ({ room }) => {
    await room.open(ROOM)
    const newest = room.server.room(ROOM).messages.at(-1)!
    still(note(await room.pinned(async () => {
      room.server.react(ROOM, newest.id, [{ emoji: '👍', count: 1, users: ['p-jordan'] }])
      await sleep(500)
      room.server.addMessage(ROOM, 'a-sage', `Here is the flow:\n\n${MERMAID}`)
      await sleep(2500)
      room.server.react(ROOM, newest.id, [{ emoji: '👍', count: 2, users: ['p-jordan', 'p-me'] }, { emoji: '🎉', count: 1, users: ['p-jordan'] }])
    })))
  })

  test('when the composer grows and shrinks', async ({ room, page }) => {
    await room.open(ROOM)
    await page.click('.nx-composer__input')
    await room.settle()
    still(note(await room.pinned(async () => {
      for (let i = 0; i < 4; i++) {
        await page.keyboard.type(`Line ${i + 1} of a draft`)
        await page.keyboard.press('Shift+Enter')
        await sleep(300)
      }
      for (let i = 0; i < 4; i++) {
        await page.keyboard.press('Backspace')
        await page.keyboard.down('Shift')
        await page.keyboard.press('Home')
        await page.keyboard.up('Shift')
        await page.keyboard.press('Backspace')
        await page.keyboard.press('Backspace')
        await sleep(300)
      }
    })))
  })

  test('when the window is resized', async ({ room, page }) => {
    await room.open(ROOM)
    const vp = page.viewportSize()!
    still(note(await room.pinned(async () => {
      await page.setViewportSize({ width: vp.width, height: Math.round(vp.height * 0.7) })
      await sleep(600)
      await page.setViewportSize(vp)
      await sleep(600)
    })))
  })

  test('when the keyboard shrinks the page (Android)', async ({ room, page }) => {
    await room.open(ROOM)
    await page.click('.nx-composer__input')
    await room.settle()
    const vp = page.viewportSize()!
    still(note(await room.pinned(async () => {
      await page.setViewportSize({ width: vp.width, height: Math.round(vp.height * 0.58) })
      await sleep(800)
      await page.setViewportSize(vp)
      await sleep(800)
    })))
  })

  test('when the keyboard lifts the composer (iOS)', async ({ room, page }) => {
    await room.open(ROOM)
    still(note(await room.pinned(async () => {
      // What lib/native.ts does when Capacitor's keyboard opens and closes.
      await page.evaluate(() => {
        document.documentElement.style.setProperty('--kb-height', '320px')
        document.body.classList.add('native-ios', 'keyboard-open')
      })
      await sleep(800)
      await page.evaluate(() => {
        document.body.classList.remove('keyboard-open')
        document.documentElement.style.setProperty('--kb-height', '0px')
      })
      await sleep(800)
    })))
  })

  test('when messages arrive while the person\'s message is on its way', async ({ room, page }) => {
    await room.open(ROOM)
    await page.click('.nx-composer__input')
    await page.keyboard.type('A message that takes a while to reach the server.')
    room.server.holdSends()
    await page.keyboard.press('Enter')
    await room.settle()
    expect(room.server.heldSends(), 'the send the server holds').toBe(1)
    // Each lands before the message on its way, which stays last until sent.
    still(note(await room.pinned(say(room, 3, (i) => `An answer that comes in first, number ${i + 1}.`, 'a-atlas'))))
    room.server.releaseSends()
  })

  test('when a reply streams in while the person\'s message is on its way', async ({ room, page }) => {
    await room.open(ROOM)
    await page.click('.nx-composer__input')
    await page.keyboard.type('A message that takes a while to reach the server.')
    room.server.holdSends()
    await page.keyboard.press('Enter')
    await room.settle()
    expect(room.server.heldSends(), 'the send the server holds').toBe(1)
    // The reply streams in above the message on its way, where it lands when done.
    still(note(await room.pinned(() => room.server.stream(ROOM, 'a-atlas', longReply(17), { intervalMs: 25, seed: 17 }))))
    room.server.releaseSends()
  })

  test('when the person sends while a reply streams in', async ({ room, page }) => {
    await room.open(ROOM)
    await page.click('.nx-composer__input')
    await room.settle()
    const sent = 'Sent while the reply is still coming in.'
    const marker = 'A reply that started first.'
    // Counts the frames that draw the person's message above the reply, which
    // took its place in the room when it started.
    await page.evaluate(({ scroller, sent, marker }) => {
      const w = window as unknown as { aboveReply: number; counting: boolean }
      w.aboveReply = 0
      w.counting = true
      const tick = () => {
        let mine: number | null = null
        let reply: number | null = null
        for (const row of document.querySelectorAll(`${scroller} [data-index]`)) {
          const text = row.textContent ?? ''
          if (text.includes(sent)) mine = row.getBoundingClientRect().top
          else if (text.includes(marker)) reply = row.getBoundingClientRect().top
        }
        if (mine !== null && reply !== null && mine < reply) w.aboveReply++
        if (w.counting) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    }, { scroller: CHAT.scroller, sent, marker })
    still(note(await room.pinned(async () => {
      const reply = room.server.stream(ROOM, 'a-atlas', `${marker}\n\n${longReply(19)}\n\n${longReply(20)}`, { intervalMs: 30, seed: 19 })
      await sleep(1500)
      await page.keyboard.type(sent)
      await page.keyboard.press('Enter')
      // The server's echo of the sent message lands while the reply still streams in.
      await expect.poll(() => room.server.room(ROOM).messages.some((m) => m.body === sent), { message: 'the server has the sent message' }).toBe(true)
      await sleep(300)
      await expect(page.locator(`${CHAT.scroller} .nx-msg--live`), 'the reply still streaming after the echo').toHaveCount(1)
      await reply
    })))
    const above = await page.evaluate(() => {
      const w = window as unknown as { aboveReply: number; counting: boolean }
      w.counting = false
      return w.aboveReply
    })
    expect(above, 'frames that drew the message sent last above the reply').toBe(0)
  })

  test('when the person dismisses a failed send after the composer grew', async ({ room, page }) => {
    await room.open(ROOM)
    /** How far above the composer the newest row ends. */
    const gap = () => page.evaluate((s) => {
      const bottoms = [...document.querySelectorAll(`${s.scroller} [data-index]`)].map((row) => row.getBoundingClientRect().bottom)
      return document.querySelector(s.composer)!.getBoundingClientRect().top - Math.max(...bottoms)
    }, CHAT)
    const before = await gap()
    room.server.failNextSend()
    await page.click('.nx-composer__input')
    await page.keyboard.type('A message the server turns down.')
    await page.keyboard.press('Enter')
    const dismiss = page.locator(CHAT.scroller).getByRole('button', { name: 'Dismiss' })
    await expect(dismiss, 'the failed send').toHaveCount(1)
    // A taller composer than when the row under the failed send was the newest.
    for (const line of ['Three', 'more', 'lines']) {
      await page.keyboard.press('Shift+Enter')
      await page.keyboard.type(line)
    }
    await room.settle()
    await dismiss.click()
    await room.settle()
    const m = note({ maxOff: Math.round(Math.abs((await gap()) - before) * 10) / 10 })
    expect(m.maxOff, 'pixels the newest row ended up off its place above the composer').toBeLessThanOrEqual(1)
  })

  test('when a long failure line above it closes', async ({ room, page }) => {
    await room.open(ROOM)
    const { close } = await openFailureLine(room)
    await expect(close, 'the control under the open line').toBeInViewport()
    still(note(await room.pinned(() => close.click())))
    await expect(page.locator(`${CHAT.scroller} .nx-run__list`), 'the line closed').toHaveCount(0)
  })

  test('when the person sends a message and an agent answers', async ({ room, page }) => {
    await room.open(ROOM)
    await page.click('.nx-composer__input')
    await room.settle()
    still(note(await room.pinned(async () => {
      await page.keyboard.type('Sending a message from the composer, long enough to take a few lines on a phone.')
      // Sent in the frames after a new line grew the composer, while the list
      // still counts the scroll that kept the newest row above it.
      await page.keyboard.press('Shift+Enter')
      await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
      await page.keyboard.press('Enter')
      await sleep(600)
      await room.server.stream(ROOM, 'a-nova', 'Got it, thanks. I will take a look and come back with a short summary.', { intervalMs: 40, seed: 15 })
    })))
  })

  test('in a thread', async ({ room, page }) => {
    const root = room.server.room(ROOM).messages.at(-3)!
    for (let i = 0; i < 12; i++) room.server.addMessage(ROOM, i % 2 ? 'a-atlas' : 'p-jordan', `Thread reply ${i + 1}. ${'More words to make it wrap. '.repeat(i % 3)}`, quoteOf(root))
    await room.open(ROOM, { query: `?peek=thread:${root.id}` })
    await page.waitForSelector(`${THREAD.scroller} .nx-msg`)
    await room.settle(THREAD)
    await room.userScroll(4000, THREAD)
    still(note(await room.pinned(async () => {
      for (let i = 0; i < 4; i++) {
        room.server.addMessage(ROOM, 'a-nova', `Live thread reply ${i + 1}.`, quoteOf(root))
        await sleep(600)
      }
    }, THREAD)))
  })

  test('in a thread, the message it answers stays drawn far above the view', async ({ room, page }) => {
    const root = room.server.room(ROOM).messages.at(-3)!
    for (let i = 0; i < 40; i++) room.server.addMessage(ROOM, i % 2 ? 'a-atlas' : 'p-jordan', `Thread reply ${i + 1}. ${'More words to make it wrap. '.repeat(1 + (i % 3))}`, quoteOf(root))
    await room.open(ROOM, { query: `?peek=thread:${root.id}` })
    await page.waitForSelector(`${THREAD.scroller} .nx-msg`)
    await room.settle(THREAD)
    await room.userScroll(8000, THREAD)
    // Past the rows the list draws above the view, so only `keep` holds it there.
    const above = await page.evaluate((s) => {
      const lead = document.querySelector(`${s.scroller} [data-index="0"]`)
      return lead ? document.querySelector(s.scroller)!.getBoundingClientRect().top - lead.getBoundingClientRect().bottom : null
    }, THREAD)
    expect(above, 'pixels from the message the thread answers to the top of the view').toBeGreaterThan(2000)
  })
})

test.describe('while the person reads, the row they read stays put', () => {
  test('when messages arrive', async ({ room, page }) => {
    await room.open(ROOM)
    const m = note(await room.reading(say(room, 5, (i) => `New message number ${i + 1} while reading.`), { scrollBy: room.screens(1.5) }))
    still(m)
    expect(m.toLatestShown, 'the button to the newest message').toBe(true)
    await expect(page.locator('.nx-to-latest[data-count]'), 'the count of new messages').toBeVisible()
  })

  test('after scrolling up only a little', async ({ room }) => {
    await room.open(ROOM)
    const m = note(await room.reading(say(room, 3, (i) => `New message number ${i + 1} after a nudge.`), { scrollBy: -40 }))
    still(m)
    expect(m.toLatestShown, 'the button to the newest message').toBe(true)
  })

  test('when a reply streams in below', async ({ room }) => {
    await room.open(ROOM)
    still(note(await room.reading(() => room.server.stream(ROOM, 'a-atlas', longReply(12), { intervalMs: 40, seed: 4 }), { scrollBy: room.screens(1.5) })))
  })

  test('when three agents answer below', async ({ room }) => {
    await room.open(ROOM)
    still(note(await room.reading(threeReplies(room, 24), { scrollBy: room.screens(1.5) })))
  })

  test('when an agent works below', async ({ room }) => {
    await room.open(ROOM)
    still(note(await room.reading(agentAtWork(room, 32), { scrollBy: room.screens(1.5) })))
  })

  test('when rows above it grow late', async ({ room, page }) => {
    await room.open(ROOM)
    await room.userScroll(room.screens(2))
    // Rows above the view that are drawn but out of sight.
    const above = await page.evaluate((s) => {
      const top = document.querySelector(s.scroller)!.getBoundingClientRect().top
      return [...document.querySelectorAll(`${s.scroller} .nx-msg[id^="m-"]`)].filter((el) => el.getBoundingClientRect().bottom < top).map((el) => el.id.slice(2)).slice(-4)
    }, CHAT)
    still(note(await room.reading(async () => {
      for (const id of above) {
        room.server.react(ROOM, id, [{ emoji: '👀', count: 1, users: ['p-jordan'] }])
        await sleep(400)
      }
      room.server.addMessage(ROOM, 'a-sage', `Below the fold:\n\n${MERMAID}`)
      await sleep(2000)
    })))
  })

  // An older page changes the top of the row that was first: its day chip
  // moves up to the older messages of that day. Read with that row across the
  // top of the view, wholly above it, and at the very top of the room.
  for (const place of ['across the top', 'above the view', 'at the very top'] as const) {
    test(`when older messages load above it, the first row ${place}`, async ({ room, page }) => {
      await room.open(ROOM)
      room.server.holdOlder()
      await room.toTopUntil(() => room.server.heldOlder() > 0)
      expect(room.server.heldOlder(), 'the older page the list asked for').toBeGreaterThan(0)
      const firstId = await page.locator(`${CHAT.scroller} [data-index] [id^="m-"]`).first().getAttribute('id')
      const firstRow = page.locator(`${CHAT.scroller} [data-index]`, { has: page.locator(`#${firstId}`) })
      room.server.sameDayBefore(ROOM, firstId!.slice(2))
      await expect(firstRow.locator('.nx-day'), 'the day chip on the first row').toHaveCount(1)
      // Against the scroller's top edge, which the header covers.
      await room.userScroll(await page.evaluate(({ s, id, place }) => {
        const sc = document.querySelector(s.scroller)!
        const top = sc.getBoundingClientRect().top
        const row = document.getElementById(id)!.closest('[data-index]')!.getBoundingClientRect()
        if (place === 'at the very top') return -sc.scrollTop - 200
        return Math.round((place === 'above the view' ? row.bottom + 40 : (row.top + row.bottom) / 2) - top)
      }, { s: CHAT, id: firstId!, place }))
      still(note(await room.reading(async () => {
        room.server.releaseOlder()
        await sleep(300)
      })))
      await expect(firstRow, 'the row that was first, still drawn').toHaveCount(1)
      await expect(firstRow.locator('.nx-day'), 'the day chip moved up to the older messages').toHaveCount(0)
    })
  }

  test('when an older page adds one short row, the page above it loads too', async ({ room, page }) => {
    // The page before the newest is one agent's run of steps, drawn as one short row.
    const msgs = room.server.room(ROOM).messages
    room.server.workRun(ROOM, msgs.length - 160, msgs.length - 80)
    await room.open(ROOM)
    room.server.holdOlder()
    await room.toTopUntil(() => room.server.heldOlder() > 0)
    expect(room.server.heldOlder(), 'the page of the run').toBe(1)
    room.server.releaseOlder()
    room.server.holdOlder()
    await expect(page.locator(`${CHAT.scroller} [data-index="0"] .nx-work`), 'the run, drawn as the first row').toHaveCount(1)
    await expect.poll(() => room.server.heldOlder(), { message: 'the page above the run', timeout: 10_000 }).toBe(2)
    room.server.releaseOlder()
  })

  test('when an older page fails and Try again loads it, the page above it loads too', async ({ room, page }) => {
    const msgs = room.server.room(ROOM).messages
    room.server.workRun(ROOM, msgs.length - 160, msgs.length - 80)
    await room.open(ROOM)
    room.server.failNextOlder()
    const retry = page.locator(`${CHAT.scroller} button`, { hasText: 'Try again' })
    await room.toTopUntil(() => retry.isVisible())
    await expect(retry, 'the control that asks for the failed page again').toBeVisible()
    room.server.holdOlder()
    await retry.click()
    await expect.poll(() => room.server.heldOlder(), { message: 'the page of the run, asked again' }).toBe(1)
    room.server.releaseOlder()
    room.server.holdOlder()
    await expect(page.locator(`${CHAT.scroller} [data-index="0"] .nx-work`), 'the run, drawn as the first row').toHaveCount(1)
    await expect.poll(() => room.server.heldOlder(), { message: 'the page above the run', timeout: 10_000 }).toBe(2)
    room.server.releaseOlder()
  })

  test('when they tap a quote while an older page is on its way, the jump still lands', async ({ room, page, isMobile }) => {
    // The second message of the newest page quotes one far above.
    const msgs = room.server.room(ROOM).messages
    const target = msgs[40]
    const quoting = msgs[msgs.length - 79]
    Object.assign(quoting, quoteOf(target))
    await room.open(ROOM)
    room.server.holdOlder()
    await room.toTopUntil(() => room.server.heldOlder() > 0)
    expect(room.server.heldOlder(), 'the older page on its way').toBe(1)
    await pressQuote(page.locator(`#m-${quoting.id} .nx-quote`), isMobile)
    room.server.releaseOlder()
    await page.waitForSelector(`#m-${target.id}.nx-flash`, { timeout: 20_000 })
    await expect(page.locator(`${CHAT.scroller} button`, { hasText: 'Try again' }), 'a page that failed').toHaveCount(0)
  })

  test('when a long failure line above it closes', async ({ room, page }) => {
    await room.open(ROOM)
    const { below, close } = await openFailureLine(room)
    await room.userScroll(-150)
    await expect(close, 'the control under the open line').toBeInViewport()
    const read = `m-${below[0].id}`
    await expect(page.locator(`#${read}`), 'the row under the line').toBeInViewport()
    still(note(await room.reading(() => close.click(), { anchor: read })))
    await expect(page.locator(`${CHAT.scroller} .nx-run__list`), 'the line closed').toHaveCount(0)
  })

  test('while a mouse selects text and a reply streams in', async ({ room, page, isMobile }) => {
    test.skip(isMobile, 'selecting with a mouse')
    await room.open(ROOM)
    const target = await page.evaluate((s) => {
      const sc = document.querySelector(s.scroller)!
      const comp = document.querySelector(s.composer)!.getBoundingClientRect().top
      const el = [...sc.querySelectorAll('.nx-msg[id^="m-"] .nx-bubble__text')].findLast((x) => {
        const r = x.getBoundingClientRect()
        return r.bottom < comp - 20 && r.top > sc.getBoundingClientRect().top + 80 && r.width > 120
      })
      if (!el) return null
      const r = el.getBoundingClientRect()
      return { id: el.closest('.nx-msg')!.id, x: r.left + 4, y: r.top + 8, w: Math.min(r.width - 8, 220) }
    }, CHAT)
    expect(target, 'text in view to select').not.toBeNull()
    await page.mouse.move(target!.x, target!.y)
    await page.mouse.down()
    await page.mouse.move(target!.x + target!.w, target!.y, { steps: 6 })
    const m = note(await room.jump(() => room.server.stream(ROOM, 'a-atlas', longReply(41), { intervalMs: 40, seed: 14 }), 800))
    await page.mouse.up()
    expect(m.framesMoving, 'frames the view moved during the selection').toBe(0)
  })
})

/** Where a row sits against the part of the scroller the header and the composer leave free. */
const placeOf = (room: Room, id: string) => room.page.evaluate(({ id, s }) => {
  const r = document.getElementById(id)!.getBoundingClientRect()
  const top = document.querySelector(s.scroller)!.getBoundingClientRect().top + s.headerPx
  const bottom = document.querySelector(s.composer)!.getBoundingClientRect().top
  return { top: r.top - top, bottom: bottom - r.bottom, height: r.height }
}, { id, s: CHAT })

for (const motion of ['no-preference', 'reduce'] as const) {
  test.describe(`jumps the person asks for (${motion === 'reduce' ? 'reduced motion' : 'motion'})`, () => {
    test.use({ reducedMotion: motion })
    const glide = (m: { framesMoving: number; reversals: number }) => {
      expect(m.reversals, 'times the jump changed direction').toBe(0)
      if (motion === 'reduce') expect(m.framesMoving, 'frames a jump without motion takes').toBeLessThanOrEqual(1)
    }

    test('the button to the newest message', async ({ room, page }) => {
      await room.open(ROOM)
      await room.userScroll(room.screens(3))
      room.server.addMessage(ROOM, 'p-jordan', 'A message to bring the button up.')
      await expect(page.locator('.nx-to-latest[data-show]')).toBeVisible()
      const m = note(await room.jump(() => page.click('.nx-to-latest')))
      glide(m)
      expect(m.endDist, 'pixels left below the view').toBeLessThanOrEqual(1)
    })

    test('a quoted message far above', async ({ room, page, isMobile }) => {
      await room.open(ROOM)
      const target = room.server.room(ROOM).messages[40]
      room.server.addMessage(ROOM, 'p-jordan', 'Replying to something from long ago.', quoteOf(target))
      await room.settle()
      // Watched from the click until the quoted message flashes, which it does
      // once the jump has settled: fourteen older pages come in before it.
      const m = note(await room.jump(async () => {
        await pressQuote(page.locator(`${CHAT.scroller} .nx-quote`).last(), isMobile)
        await page.waitForSelector(`#m-${target.id}.nx-flash`, { timeout: 20_000 })
      }, 300))
      glide(m)
      expect(m.framesMoving, 'frames the jump moved the view').toBeGreaterThan(0)
      const place = await placeOf(room, `m-${target.id}`)
      expect(place.top + place.height / 2, 'the quoted message in the middle of the free part').toBeGreaterThan(0)
      expect(place.bottom + place.height / 2, 'the quoted message in the middle of the free part').toBeGreaterThan(0)
    })

    test('sending while scrolled up brings the newest message into view', async ({ room, page }) => {
      await room.open(ROOM)
      await room.userScroll(room.screens(2))
      await page.click('.nx-composer__input')
      await page.keyboard.type('A message sent while reading older ones.')
      const m = note(await room.jump(() => page.keyboard.press('Enter')))
      glide(m)
      expect(m.endDist, 'pixels left below the view').toBeLessThanOrEqual(1)
    })

    // Less than a screen from the end, but farther than the list draws rows
    // below the view: the sent row is not drawn when the jump starts.
    test('sending from less than a screen above the end', async ({ room, page }) => {
      await room.open(ROOM)
      await room.userScroll(Math.round(room.screens(1) * 0.7))
      await page.click('.nx-composer__input')
      await page.keyboard.type('A message sent from just above the end.')
      const m = note(await room.jump(() => page.keyboard.press('Enter')))
      glide(m)
      expect(m.endDist, 'pixels left below the view').toBeLessThanOrEqual(1)
    })

    test('sending a reply while scrolled up', async ({ room, page }) => {
      await room.open(ROOM)
      await room.userScroll(room.screens(2))
      // The reply button of a row's toolbar, pressed without a pointer: the
      // toolbar shows only under a mouse, and a phone opens the same reply
      // from the row's menu.
      await page.locator(`${CHAT.scroller} .nx-msg__tools [aria-label="Reply"]`).first().dispatchEvent('click')
      await expect(page.locator('.nx-composer__chips'), 'the reply shown over the composer').toBeVisible()
      await page.click('.nx-composer__input')
      await page.keyboard.type('A reply sent while reading older ones.')
      const m = note(await room.jump(() => page.keyboard.press('Enter')))
      glide(m)
      expect(m.endDist, 'pixels left below the view').toBeLessThanOrEqual(1)
    })

    // A file over the limit is left out with a notice, which stays for 4.5 s
    // and which a send does not clear: the composer keeps its height.
    test('sending while the notice of a file left out is up', async ({ room, page }) => {
      await room.open(ROOM)
      await page.evaluate((composer) => {
        const input = document.querySelector<HTMLInputElement>(`${composer} input[type="file"]`)
        if (!input) throw new Error('no file input')
        const picked = new DataTransfer()
        picked.items.add(new File([new Uint8Array(25 * 1024 * 1024 + 1)], 'big.bin'))
        input.files = picked.files
        input.dispatchEvent(new Event('change', { bubbles: true }))
      }, CHAT.composer)
      const notice = page.locator(`${CHAT.composer} .nx-composer__chip--error`)
      await expect(notice, 'the notice over the composer').toBeVisible()
      await page.click('.nx-composer__input')
      await page.keyboard.type('A message sent under the notice.')
      const m = note(await room.jump(() => page.keyboard.press('Enter'), 600))
      glide(m)
      await expect(notice, 'the notice after the send').toBeVisible()
      const sent = await page.locator(`${CHAT.scroller} .nx-msg`, { hasText: 'A message sent under the notice.' }).last().boundingBox()
      const composer = await page.locator(CHAT.composer).boundingBox()
      expect(sent!.y + sent!.height - composer!.y, 'pixels of the sent message under the composer').toBeLessThanOrEqual(0)
    })

    // Without motion the jump has landed before the message comes, which is
    // the view following at the end.
    if (motion === 'no-preference') {
      test('a message that arrives while the view goes to the newest message', async ({ room, page }) => {
        await room.open(ROOM)
        await room.userScroll(Math.round(room.screens(1) * 0.8))
        await expect(page.locator('.nx-to-latest[data-show]')).toBeVisible()
        const m = note(await room.jump(async () => {
          await page.click('.nx-to-latest')
          room.server.addMessage(ROOM, 'p-jordan', 'A message that arrives on the way.')
        }))
        glide(m)
        expect(m.endDist, 'pixels left below the view').toBeLessThanOrEqual(1)
      })
    }
  })
}

// A streaming reply shows that it is still being written: a caret after its
// last line of text, in whatever block that line is.
const ENDINGS = {
  'a paragraph': 'A reply that ends in a paragraph.',
  'a heading': 'Intro.\n\n## A heading',
  'a list': 'Intro.\n\n- one\n- two',
  'a list of paragraphs': 'Intro.\n\n- one\n\n- two',
  'a quote': 'Intro.\n\n> a quoted line',
  'a code block': 'Intro.\n\n```ts\nconst a = 1',
  'a table': 'Intro.\n\n| a | b |\n|---|---|\n| 1 | 2',
  'a list in a list': 'Intro.\n\n- one\n  - two',
  'a list in a quote': 'Intro.\n\n> - a quoted item',
  'a code block in a list': 'Intro.\n\n1. one\n\n   ```ts\n   const a = 1',
  'a code block in a quote': 'Intro.\n\n> ```ts\n> const a = 1',
  'a list in a list of paragraphs': 'Intro.\n\n- one\n\n  - two\n\n- three\n\n  - four',
  'a footnote': 'Intro.[^1]\n\n[^1]: a note',
  'a diagram that does not parse yet': 'Intro.\n\n```mermaid\ngraph TD\n  A[',
}
// Endings drawn as a block of their own, with no line of text for the caret:
// what each ends in, and a selector that finds it once it is drawn. The
// paragraph before them fills the bubble's width, which a picture's box takes.
const WIDE = 'A first paragraph long enough to fill the width of its bubble, in a desktop window and on a phone alike, so the reply is as wide as it gets.'
const BARE_ENDINGS = {
  'a picture': ['![A chart](/uploads/img-1.svg)', '.nx-md__img'],
  'a linked picture': ['[![A chart](/uploads/img-1.svg)](https://example.com/chart)', 'a .nx-md__img'],
  'a picture in a list': ['- one\n- ![A chart](/uploads/img-1.svg)', 'li .nx-md__img'],
  'a rule': ['---', 'hr'],
}

/** Streams a reply and reads it with all of it drawn, while the stream waits
 *  to end: its carets and its height then, and its height as the final row.
 *  `mark` is a word of the text; `drawn` finds what the text ends in. Both
 *  heights are read with the pictures loaded: a picture's box is as wide as
 *  its bubble, which widens when the picture loads. */
async function streamedReply(room: Room, page: Page, text: string, mark: string, drawn?: string) {
  let read!: () => void
  const reply = room.server.stream(ROOM, 'a-atlas', text, { endAfter: new Promise<void>((done) => { read = done }) })
  const body = (live: boolean) => page.waitForFunction(({ scroller, live, mark, drawn }) => {
    if (!live && document.querySelector('.nx-msg--live')) return null
    const md = [...document.querySelectorAll(`${scroller} ${live ? '.nx-msg--live ' : ''}.nx-md`)].filter((el) => el.textContent?.includes(mark)).at(-1)
    if (!md || (drawn && !md.querySelector(drawn)) || ![...md.querySelectorAll('img')].every((img) => img.complete)) return null
    return {
      carets: [md, ...md.querySelectorAll('*')].filter((el) => getComputedStyle(el, '::after').animationName === 'nx-breathe').length,
      height: md.getBoundingClientRect().height,
    }
  }, { scroller: CHAT.scroller, live, mark, drawn }).then((found) => found.jsonValue())
  const live = await body(true)
  read()
  await reply
  const final = await body(false)
  return { carets: live?.carets, height: live?.height ?? Number.NaN, final: final?.height }
}

test('a streaming reply ends in one caret, whatever block its text ends in', async ({ room, page }) => {
  await room.open(ROOM)
  for (const [ending, text] of Object.entries(ENDINGS)) {
    const mark = `end${ending.replace(/\W/g, '')}`
    const reply = await streamedReply(room, page, `${text} ${mark}`, mark)
    expect(reply.carets, `carets after ${ending}`).toBe(1)
    expect(reply.final, `height of the reply after ${ending}, once the caret is gone`).toBeCloseTo(reply.height, 1)
  }
  // A mention is a box drawn in the line: the caret follows it on that line.
  const reply = await streamedReply(room, page, 'Intro endamention @a-nova', 'endamention', '.nx-mention')
  expect(reply.carets, 'carets after a mention').toBe(1)
  expect(reply.final, 'height of the reply after a mention, once the caret is gone').toBeCloseTo(reply.height, 1)
})

test('a streaming reply that ends in no line of text has no caret', async ({ room, page }) => {
  await room.open(ROOM)
  for (const [ending, [tail, drawn]] of Object.entries(BARE_ENDINGS)) {
    const mark = `end${ending.replace(/\W/g, '')}`
    const reply = await streamedReply(room, page, `${WIDE} ${mark}\n\n${tail}`, mark, drawn)
    expect(reply.carets, `carets after ${ending}`).toBe(0)
    expect(reply.final, `height of the reply after ${ending}`).toBeCloseTo(reply.height, 1)
  }
  // A diagram is drawn from each part of its source that parses. The mark is
  // its last label, so the one read is the one drawn from the whole source.
  const diagram = ['```mermaid', 'graph TD', '  A[Draft] --> B[endadiagram]', '```'].join('\n')
  const reply = await streamedReply(room, page, `${WIDE}\n\n${diagram}`, 'endadiagram', '.nx-mermaid:not([aria-busy]) svg')
  expect(reply.carets, 'carets after a diagram').toBe(0)
  expect(reply.final, 'height of the reply after a diagram').toBeCloseTo(reply.height, 1)
})

// The newest row is drawn wherever the view is, so that it is measured as it
// comes in. It is not seen there: it enters when it comes into the view.
test('a message that came while reading older ones enters when it comes into view', async ({ room, page }) => {
  await room.open(ROOM)
  await room.userScroll(room.screens(3))
  room.server.addMessage(ROOM, 'p-jordan', 'A message that came while reading.')
  await expect(page.locator('.nx-to-latest[data-count]'), 'the count of new messages').toBeVisible()
  // Longer than the entrance takes.
  await sleep(1200)
  await page.click('.nx-to-latest')
  await expect.poll(() => page.evaluate((scroller) => {
    const row = [...document.querySelectorAll(`${scroller} .nx-msg`)].find((el) => el.textContent?.includes('A message that came while reading.'))
    return !!row && row.getBoundingClientRect().top < window.innerHeight
      && row.getAnimations({ subtree: true }).some((entrance) => entrance.playState === 'running')
  }, CHAT.scroller), { message: 'the message entering, in the view', intervals: [50], timeout: 3000 }).toBe(true)
})

// Its day chip is then not next to the rows in view.
test('the floating day stays the day in view when the newest message starts a new day', async ({ room, page }) => {
  await room.open(ROOM)
  const chips = page.locator(`${CHAT.scroller} .nx-day`)
  await room.userScroll(room.screens(6))
  for (let i = 0; i < 10 && await chips.count() > 0; i++) await room.userScroll(room.screens(2))
  await expect(chips, 'day chips drawn around the view').toHaveCount(0)
  const float = page.locator('.nx-day-float span')
  const day = await float.textContent()
  expect(day, 'the day of the rows in view').toBeTruthy()
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString()
  room.server.addMessage(ROOM, 'p-jordan', 'The first message of the next day.', { at: tomorrow, createdAt: tomorrow })
  await expect(chips, 'the day chip of the newest row').toHaveCount(1)
  await sleep(300)
  expect(await float.textContent(), 'the floating day').toBe(day)
})

// The newest row is drawn wherever the view is, so that it is measured as it
// comes in. It is not seen there: it enters when it comes into the view.
test('a message that came while reading older ones enters when it comes into view', async ({ room, page }) => {
  await room.open(ROOM)
  await room.userScroll(room.screens(3))
  room.server.addMessage(ROOM, 'p-jordan', 'A message that came while reading.')
  await expect(page.locator('.nx-to-latest[data-count]'), 'the count of new messages').toBeVisible()
  // Longer than the entrance takes.
  await sleep(1200)
  await page.click('.nx-to-latest')
  await expect.poll(() => page.evaluate((scroller) => {
    const row = [...document.querySelectorAll(`${scroller} .nx-msg`)].find((el) => el.textContent?.includes('A message that came while reading.'))
    return !!row && row.getBoundingClientRect().top < window.innerHeight
      && row.getAnimations({ subtree: true }).some((entrance) => entrance.playState === 'running')
  }, CHAT.scroller), { message: 'the message entering, in the view', intervals: [50], timeout: 3000 }).toBe(true)
})

// Its day chip is then not next to the rows in view.
test('the floating day stays the day in view when the newest message starts a new day', async ({ room, page }) => {
  await room.open(ROOM)
  const chips = page.locator(`${CHAT.scroller} .nx-day`)
  await room.userScroll(room.screens(6))
  for (let i = 0; i < 10 && await chips.count() > 0; i++) await room.userScroll(room.screens(2))
  await expect(chips, 'day chips drawn around the view').toHaveCount(0)
  const float = page.locator('.nx-day-float span')
  const day = await float.textContent()
  expect(day, 'the day of the rows in view').toBeTruthy()
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString()
  room.server.addMessage(ROOM, 'p-jordan', 'The first message of the next day.', { at: tomorrow, createdAt: tomorrow })
  await expect(chips, 'the day chip of the newest row').toHaveCount(1)
  await sleep(300)
  expect(await float.textContent(), 'the floating day').toBe(day)
})
