/**
 * Mail names people by the addresses the server stores. Two things are easy
 * to break without any screen looking wrong: who a mailbox row says a thread
 * is with, and who a reply will reach, which must match the set the server
 * mails (replyInEmailConversation).
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { counterpart, parseMailbox, replyAudience, shownName } from '../src/app/sections/mail/model'

describe('mail addresses', () => {
  it('reads a name and an address, quoted, bracketed or bare', () => {
    assert.deepEqual(parseMailbox('Pat Example <Pat@Example.org>'), { name: 'Pat Example', addr: 'pat@example.org' })
    assert.deepEqual(parseMailbox('"Doe, Jane" <jane@example.org>'), { name: 'Doe, Jane', addr: 'jane@example.org' })
    assert.deepEqual(parseMailbox('<sam@example.org>'), { name: null, addr: 'sam@example.org' })
    assert.deepEqual(parseMailbox(' sam@example.org '), { name: null, addr: 'sam@example.org' })
    assert.equal(shownName('sam@example.org'), 'sam@example.org')
  })

  it('never shows a name that imitates an address in place of the real one', () => {
    assert.equal(shownName('"ceo@corp.example" <x@evil.example>'), 'x@evil.example')
    assert.equal(shownName('Pat Example <pat@example.org>'), 'Pat Example')
  })

  it('names the sender of mail that came in and the recipients of mail that went out', () => {
    assert.deepEqual(counterpart({ direction: 'in', from: 'Pat <pat@example.org>', to: ['me@cumora.test'] }), { out: false, names: ['Pat'] })
    assert.deepEqual(
      counterpart({ direction: 'out', from: 'Me <me@cumora.test>', to: ['Pat <pat@example.org>', 'sam@example.org'] }),
      { out: true, names: ['Pat', 'sam@example.org'] },
    )
  })

  it('replies to everyone on the latest mail but the replier, once each', () => {
    const received = {
      from: 'Pat <pat@example.org>',
      to: ['Me <ME@cumora.test>', 'sam@example.org'],
      cc: ['pat@example.org', 'Lee <lee@example.org>'],
    }
    assert.deepEqual(replyAudience(received, ['me@cumora.test']).map((p) => p.addr), ['pat@example.org', 'sam@example.org', 'lee@example.org'])
    // A follow-up to the replier's own mail reaches the people it went to;
    // the sign-in email on it is the replier too.
    const sent = { from: 'Me <me@cumora.test>', to: ['pat@example.org'], cc: ['me@personal.example'] }
    assert.deepEqual(replyAudience(sent, ['me@cumora.test', 'me@personal.example']).map((p) => p.addr), ['pat@example.org'])
  })
})
