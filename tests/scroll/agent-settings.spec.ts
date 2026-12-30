/**
 * An agent's settings never drop what a person typed. Every way out of the
 * dialog asks first, and a save under way takes no more edits, because it
 * closes the dialog when it is done. The avatar's preview is where a browser can
 * show what a mascot plays.
 */
import type { Page } from '@playwright/test'
import { apiParticipants } from './fake-data'
import { expect, SHORT, test } from './harness'

const AGENT = 'a-atlas'

async function asOwner(page: Page) {
  await page.route('**/api/auth/me', async (route) => {
    const response = await route.fetch()
    const me = await response.json()
    me.companies[0].role = 'owner'
    await route.fulfill({ response, json: me })
  })
}

test('an agent\'s settings ask before unsaved edits go, and take none while they save', async ({ page, room }) => {
  let name = 'Atlas'
  let finishSave = () => {}
  const saving = new Promise<void>((resolve) => { finishSave = resolve })
  await asOwner(page)
  await page.route('**/api/participants', (route) => route.fulfill({
    json: apiParticipants().map((p) => (p.id === AGENT ? { ...p, name, systemPrompt: 'Be brief.' } : p)),
  }))
  await page.route(`**/api/agents/${AGENT}`, async (route) => {
    await saving
    name = 'Atlas Two'
    await route.fulfill({ json: { ok: true } })
  })

  await room.open(SHORT, { query: `?peek=agent:${AGENT}` })
  await page.getByRole('button', { name: 'Atlas settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Atlas settings' })
  const field = dialog.getByLabel('Name', { exact: true })
  await field.fill('Atlas Two')
  const waysOut = {
    Escape: () => page.keyboard.press('Escape'),
    close: () => dialog.getByRole('button', { name: 'Close' }).click(),
    'a click outside': () => page.mouse.click(8, 8),
    Cancel: () => dialog.getByRole('button', { name: 'Cancel' }).click(),
  }
  for (const [way, leave] of Object.entries(waysOut)) {
    await leave()
    await expect(dialog.getByText('Discard your unsaved changes?'), way).toBeVisible()
    await expect(field, way).toHaveValue('Atlas Two')
    await dialog.getByRole('button', { name: 'Keep editing' }).click()
  }

  const at = (await field.boundingBox())!
  await dialog.getByRole('button', { name: 'Save changes' }).click()
  await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2)
  await page.keyboard.type(' and more')
  await expect(field).toHaveValue('Atlas Two')
  finishSave()
  await expect(page.getByRole('dialog', { name: /Atlas/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: 'Atlas Two settings' })).toBeVisible()
})

test('a thinking agent shows three dots and nothing of its cloud, and then the cloud again', async ({ page, room }) => {
  await asOwner(page)
  await page.route('**/api/participants', (route) => route.fulfill({
    json: apiParticipants().map((p) => (p.kind === 'agent' ? { ...p, avatarKind: 'mascot' } : p)),
  }))
  await room.open(SHORT, { query: `?peek=agent:${AGENT}` })
  await page.getByRole('button', { name: 'Atlas settings' }).click()
  const dialog = page.getByRole('dialog', { name: 'Atlas settings' })
  const avatar = dialog.locator('.nx-agents-look__msg .nx-mascot-avatar')
  const dots = avatar.locator('[data-part="dots"] > circle')
  const drawn = avatar.locator(':is(path, ellipse, circle, rect):visible')
  const play = async (moment: string) => {
    await dialog.getByRole('button', { name: moment }).click()
    // The click may scroll the preview away, and an avatar off screen is not drawn.
    await avatar.scrollIntoViewIfNeeded()
  }
  const spaceBesideName = () => avatar.evaluate((svg) => {
    const [box, name] = [svg, svg.closest('.nx-agents-look__msg')!.querySelector('b')!].map((node) => node.getBoundingClientRect())
    return [box.width, box.height, name.x - box.x, name.y - box.y].map(Math.round)
  })

  await play('Available')
  const space = await spaceBesideName()
  await play('Thinking')
  await expect(drawn).toHaveCount(3)
  await expect(dots.filter({ visible: true })).toHaveCount(3)
  expect(await spaceBesideName(), 'the dots take the space of the cloud').toEqual(space)
  const [ink, text] = await avatar.evaluate((svg) => [getComputedStyle(svg).color, getComputedStyle(document.body).color])
  expect(ink, 'the dots have the color of text').toBe(text)

  await play('Available')
  await expect(dots.filter({ visible: true })).toHaveCount(0)
  expect(await drawn.count()).toBeGreaterThan(3)
})

test('among overlapping faces the next one covers none of the dots', async ({ page, room, isMobile }) => {
  await page.route('**/api/participants', (route) => route.fulfill({
    json: apiParticipants().map((p) => (p.kind === 'agent' ? { ...p, avatarKind: 'mascot', status: 'thinking' } : p)),
  }))
  await room.open(SHORT)
  // The search shows the smallest stack.
  if (!isMobile) {
    await page.keyboard.press('ControlOrMeta+k')
    await page.keyboard.type('Quick')
  }
  const first = page.locator(`${isMobile ? '.nx-pill' : '.nx-palette__item'} .nx-avatar-stack > :first-child [data-part="dots"]`)
  await expect(first).toBeVisible()
  const spare = await first.evaluate((dots) => {
    const next = dots.closest('.nx-avatar')!.nextElementSibling!.getBoundingClientRect()
    const RING = 2
    return next.left - RING - Math.max(...[...dots.children].map((dot) => dot.getBoundingClientRect().right))
  })
  expect(spare).toBeGreaterThan(-0.25)
})
