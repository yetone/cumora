/**
 * GET /api/conversations/:id/files lists a room's chat and mail attachments,
 * newest message first, paged by message and filtered by kind.
 */
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { after, before, beforeEach, test } from 'node:test'
import { grantAttachment } from '../attachments/grants.js'
import { pool } from '../db/pool.js'
import {
  buildApiTestApp, ensureSchemaOnce, resetAllTables, seedUserMembership, teardownAll,
} from './_helpers.js'

const USER_ID = 'u-room-files'
const OTHER_ID = 'u-room-files-other'
const COMPANY_ID = 'c-room-files'
const ROOM_ID = 'g-room-files'
const OTHER_ROOM_ID = 'g-room-files-other'
let server: Server
let baseUrl = ''

interface FilesPage {
  messageId: string
  sequence: number
  from: string | null
  files: Array<{ name: string; kind: string; url?: string; size?: number }>
}

before(async () => {
  await ensureSchemaOnce()
  const app = await buildApiTestApp(USER_ID)
  await new Promise<void>((resolve) => {
    server = createServer(app).listen(0, '127.0.0.1', () => {
      const address = server.address()
      assert.ok(address && typeof address !== 'string')
      baseUrl = `http://127.0.0.1:${address.port}`
      resolve()
    })
  })
})

beforeEach(async () => {
  await resetAllTables()
  await pool.query(
    `INSERT INTO companies (id, name, slug, owner_user_id) VALUES ($1, 'Room files', 'room-files', $2)`,
    [COMPANY_ID, USER_ID],
  )
  await seedUserMembership(USER_ID, COMPANY_ID)
  await seedUserMembership(OTHER_ID, COMPANY_ID)
  await pool.query(
    `INSERT INTO conversations (id, kind, title, members, company_id) VALUES
       ($1, 'group', 'Room files', $2::jsonb, $4),
       ($3, 'group', 'Not mine', $5::jsonb, $4)`,
    [ROOM_ID, JSON.stringify([USER_ID, OTHER_ID]), OTHER_ROOM_ID, COMPANY_ID, JSON.stringify([OTHER_ID])],
  )
  const message = (id: string, sequence: number, kind: string, attachments: unknown[] | null) => pool.query(
    `INSERT INTO messages (id, conversation_id, author_id, kind, body, sequence, attachments, company_id)
     VALUES ($1, $2, $3, $4, '', $5, $6::jsonb, $7)`,
    [id, ROOM_ID, OTHER_ID, kind, sequence, attachments && JSON.stringify(attachments), COMPANY_ID],
  )
  await message('m1', 1, 'text', null)
  await message('m2', 2, 'text', [
    { name: 'a.png', kind: 'img', url: '/uploads/a.png', mime: 'image/png' },
    { name: 'b.csv', kind: 'file', url: '/uploads/b.csv', mime: 'text/csv', size: 14 },
  ])
  await message('m3', 3, 'email', null)
  await pool.query(
    `INSERT INTO email_messages (message_id, conversation_id, company_id, direction, transport_status, subject, from_addr, to_addrs)
     VALUES ('m3', $1, $2, 'in', 'received', 'Photos', 'Ada <ada@example.com>', '[]'::jsonb)`,
    [ROOM_ID, COMPANY_ID],
  )
  await pool.query(
    `INSERT INTO email_attachments (id, message_id, conversation_id, company_id, filename, mime_type, size_bytes, storage_key, truncated, created_at) VALUES
       ('ea1', 'm3', $1, $2, 'photo.jpg', 'image/jpeg', 2048, 'email-attachments/photo.jpg', false, NOW() - INTERVAL '1 second'),
       ('ea2', 'm3', $1, $2, 'big.zip', 'application/zip', 99999999, NULL, true, NOW())`,
    [ROOM_ID, COMPANY_ID],
  )
  await grantAttachment(pool, COMPANY_ID, 'email-attachments/photo.jpg')
  await message('m4', 4, 'text', [{ name: 'c.png', kind: 'img', url: '/uploads/c.png', mime: 'image/png' }])
})

after(async () => { await teardownAll(server) })

async function get(path: string): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${baseUrl}/api${path}`, { headers: { 'x-company-id': COMPANY_ID } })
  return { status: res.status, body: await res.json() }
}

const names = (pages: FilesPage[]) => pages.map((p) => [p.messageId, p.files.map((f) => f.name)])

test('[integration] room files list chat and mail attachments, newest message first', async () => {
  const { status, body } = await get(`/conversations/${ROOM_ID}/files`)
  assert.equal(status, 200)
  const pages = body as FilesPage[]
  assert.deepEqual(names(pages), [['m4', ['c.png']], ['m3', ['photo.jpg', 'big.zip']], ['m2', ['a.png', 'b.csv']]])
  const [photo, zip] = pages[1].files
  assert.equal(pages[1].from, 'Ada <ada@example.com>')
  assert.equal(photo.kind, 'img')
  assert.ok(photo.url)
  assert.equal(photo.size, 2048)
  assert.equal(zip.kind, 'file')
  assert.equal(zip.url, undefined)
})

test('[integration] room files filter by kind and page by message', async () => {
  const photos = await get(`/conversations/${ROOM_ID}/files?kind=photos`)
  assert.deepEqual(names(photos.body as FilesPage[]), [['m4', ['c.png']], ['m3', ['photo.jpg']], ['m2', ['a.png']]])
  const files = await get(`/conversations/${ROOM_ID}/files?kind=files`)
  assert.deepEqual(names(files.body as FilesPage[]), [['m3', ['big.zip']], ['m2', ['b.csv']]])
  const page = await get(`/conversations/${ROOM_ID}/files?before=4&limit=1`)
  assert.deepEqual(names(page.body as FilesPage[]), [['m3', ['photo.jpg', 'big.zip']]])
  assert.equal((await get(`/conversations/${ROOM_ID}/files?kind=videos`)).status, 400)
})

test('[integration] room files stay closed to someone outside the room', async () => {
  assert.equal((await get(`/conversations/${OTHER_ROOM_ID}/files`)).status, 404)
})
