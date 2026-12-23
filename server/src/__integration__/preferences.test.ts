/**
 * An older phone or desktop app saves by sending the whole copy it read when
 * it started. That must not take away a key saved since on another device.
 */
import assert from 'node:assert/strict'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import { buildApiTestApp, ensureSchemaOnce, resetAllTables, seedCompanyWithAgent, seedUserMembership, teardownAll } from './_helpers.js'

const ME = 'u-prefs'
let server: Server
let url: string

before(async () => {
  await ensureSchemaOnce()
  await resetAllTables()
  const { companyId } = await seedCompanyWithAgent()
  await seedUserMembership(ME, companyId)
  server = (await buildApiTestApp(ME)).listen(0)
  url = `http://localhost:${(server.address() as AddressInfo).port}/api/me/preferences`
})
after(() => teardownAll(server))

const read = async () => (await fetch(url)).json()
const save = (prefs: unknown) => fetch(url, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(prefs) })

test('[integration] a save keeps the keys it does not carry', async () => {
  await save({ rail: ['chats'], 'notify.messages': true })
  await save({ rail: ['docs'], 'notify.messages': true, chatLayout: { pinOrder: ['a'] } })
  // An app that started before chatLayout was saved.
  assert.equal((await save({ rail: ['mail'], 'notify.messages': false })).status, 200)
  assert.deepEqual(await read(), { rail: ['mail'], 'notify.messages': false, chatLayout: { pinOrder: ['a'] } })
})

test('[integration] a list is refused instead of joining the stored object', async () => {
  const before = await read()
  assert.equal((await save([1])).status, 400)
  assert.deepEqual(await read(), before)
})
