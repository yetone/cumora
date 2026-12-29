/**
 * An agent's settings never drop what a person typed. Every way out of the
 * dialog asks first, and a save under way takes no more edits, because it
 * closes the dialog when it is done.
 */
import { apiParticipants } from './fake-data'
import { expect, SHORT, test } from './harness'

const AGENT = 'a-atlas'

test('an agent\'s settings ask before unsaved edits go, and take none while they save', async ({ page, room }) => {
  let name = 'Atlas'
  let finishSave = () => {}
  const saving = new Promise<void>((resolve) => { finishSave = resolve })
  await page.route('**/api/auth/me', async (route) => {
    const response = await route.fetch()
    const me = await response.json()
    me.companies[0].role = 'owner'
    await route.fulfill({ response, json: me })
  })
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
