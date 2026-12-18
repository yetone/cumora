import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, test } from 'node:test'
import type { Response } from 'express'
import { attachComputerControlStream, closeComputerControlStreams } from '../agents/computer/control-bus.js'
import { attachWakeStream, closeWakeStreams, listLocalSubscribedAgents } from '../agents/runtime/wake-bus.js'
import { teardownAll } from './_helpers.js'

after(async () => { await teardownAll() })

test('[integration] closing the server ends the daemons streams and their connections', async () => {
  const agentId = `agent-shutdown-${randomUUID()}`
  const computerId = `computer-shutdown-${randomUUID()}`
  const server = createServer((req, res) => {
    const stream = res as unknown as Response
    void (req.url === '/wake' ? attachWakeStream(agentId, stream) : attachComputerControlStream(computerId, stream))
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  const open = async (path: string) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`)
    const reader = res.body?.getReader()
    assert.ok(reader)
    await reader.read()
    return reader
  }
  const untilEnd = async (reader: ReadableStreamDefaultReader<Uint8Array>) => {
    for (;;) if ((await reader.read()).done) return
  }
  const wake = await open('/wake')
  const control = await open('/control')
  assert.ok(listLocalSubscribedAgents().includes(agentId))

  const closed = new Promise<void>((resolve) => server.close(() => resolve()))
  let timer: NodeJS.Timeout | undefined
  try {
    closeWakeStreams()
    closeComputerControlStreams()
    await Promise.all([untilEnd(wake), untilEnd(control)])
    const reconnects = await Promise.allSettled([open('/wake'), open('/control')])
    assert.deepEqual(
      reconnects.map((r) => r.status), ['rejected', 'rejected'],
      'a daemon reconnected to a server that is shutting down',
    )
    const stuck = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('a daemon connection kept server.close() waiting')), 3_000)
    })
    await Promise.race([closed, stuck])
  } finally {
    clearTimeout(timer)
    server.closeAllConnections()
  }
  assert.ok(!listLocalSubscribedAgents().includes(agentId))
})
