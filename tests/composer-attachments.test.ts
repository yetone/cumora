import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  canRetry,
  descriptorsToRuntime,
  fitSelection,
  markAttachmentFailed,
  markAttachmentUploaded,
  readyAttachments,
  reconcileRuntimeWithDraft,
  runtimeToDescriptors,
} from '../src/lib/composerAttachments'
import type { ApiAttachment } from '../src/api/client'

const uploaded = (name: string, size = 1): ApiAttachment => ({
  name,
  kind: 'file',
  url: `/files/${name}`,
  key: `attachments/${name}`,
  mime: 'text/plain',
  size,
})

describe('composer attachment lifecycle', () => {
  it('keeps a failed upload isolated while its siblings remain sendable', () => {
    const [first, second] = descriptorsToRuntime([uploaded('first.txt'), uploaded('second.txt')])
    const failed = markAttachmentFailed([first, second], first.id, 'offline')

    assert.equal(failed[0].state, 'error')
    assert.deepEqual(readyAttachments(failed), [second.attachment])
    assert.deepEqual(runtimeToDescriptors(failed), [{
      name: 'second.txt', kind: 'file', url: '/files/second.txt',
      key: 'attachments/second.txt', mime: 'text/plain', size: 1,
    }])
  })

  it('preserves list order when an upload succeeds', () => {
    const [first, second] = descriptorsToRuntime([uploaded('first.txt'), uploaded('second.txt')])
    const next = markAttachmentUploaded([first, second], first.id, uploaded('first-final.txt'))
    assert.deepEqual(readyAttachments(next).map((attachment) => attachment.name), ['first-final.txt', 'second.txt'])
  })

  it('rehydrates persisted attachments in their stored order', () => {
    const restored = reconcileRuntimeWithDraft(undefined, [uploaded('a.txt'), uploaded('b.txt')])
    assert.deepEqual(restored.map((item) => item.name), ['a.txt', 'b.txt'])
  })
})

describe('picking files under the message limits', () => {
  const MiB = 1024 * 1024
  const pick = (name: string, size: number) => new File([new Uint8Array(size)], name, { type: 'text/plain' })

  it('adds what fits, in order, and says why the first file left out stayed out', () => {
    const big = fitSelection([], [pick('a', 10 * MiB), pick('huge', 26 * MiB), pick('b', 10 * MiB), pick('c', 10 * MiB)])
    assert.deepEqual(big.incoming.map((it) => it.name), ['a', 'b'])
    assert.equal(big.skip, 'file-too-large')

    const total = fitSelection([], [pick('a', 20 * MiB), pick('b', 10 * MiB)])
    assert.deepEqual(total.incoming.map((it) => it.name), ['a'])
    assert.equal(total.skip, 'total-too-large')
  })

  it('counts failed rows toward the file limit but not toward the total', () => {
    const [lost] = fitSelection([], [pick('lost', 24 * MiB)]).incoming
    const failed = markAttachmentFailed([lost], lost.id, 'offline')
    const fifteen = Array.from({ length: 15 }, (_, i) => descriptorsToRuntime([uploaded(`f${i}`)])[0])
    const next = fitSelection([...fifteen, ...failed], [pick('one more', 1)])
    assert.deepEqual(next.incoming, [])
    assert.equal(next.skip, 'too-many-files')
    assert.equal(fitSelection(failed, [pick('room', 10 * MiB)]).skip, null)
  })

  it('retries a failed file only while the message stays under its total', () => {
    const [ready] = fitSelection([], [pick('ready', 20 * MiB)]).incoming
    const [lost] = fitSelection([], [pick('lost', 10 * MiB)]).incoming
    const [failed] = markAttachmentFailed([lost], lost.id, 'offline')
    assert.equal(canRetry([ready, failed], failed.id), false)
    assert.equal(canRetry([failed], failed.id), true)
  })
})
