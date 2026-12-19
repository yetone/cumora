/**
 * Mail names people by the addresses the server stores. Two things are easy
 * to break without any screen looking wrong: who a mailbox row says a thread
 * is with, which must never be a name an outsider wrote, and who a reply
 * will reach, which must match the set the server mails
 * (replyInEmailConversation).
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { counterpart, displayOf, parseMailbox, replyAudience, shownName, type NameOf } from '../src/app/sections/mail/model'

const roster = new Map([['riley@cumora.test', 'Riley'], ['bram@cumora.test', 'Bram']])
const nameOf: NameOf = (addr) => roster.get(addr)

describe('mail addresses', () => {
  it('reads a name and an address, quoted, bracketed or bare', () => {
    assert.deepEqual(parseMailbox('Pat Example <Pat@Example.org>'), { name: 'Pat Example', addr: 'pat@example.org' })
    assert.deepEqual(parseMailbox('"Doe, Jane" <jane@example.org>'), { name: 'Doe, Jane', addr: 'jane@example.org' })
    assert.deepEqual(parseMailbox('<sam@example.org>'), { name: null, addr: 'sam@example.org' })
    assert.deepEqual(parseMailbox(' sam@example.org '), { name: null, addr: 'sam@example.org' })
  })

  it('never shows a name that imitates an address in place of the real one', () => {
    assert.equal(displayOf(parseMailbox('"ceo@corp.example" <x@evil.example>')), 'x@evil.example')
    assert.equal(displayOf(parseMailbox('Pat Example <pat@example.org>')), 'Pat Example')
  })

  it('lets only a participant name an address', () => {
    assert.equal(shownName('Anything <Riley@cumora.test>', nameOf), 'Riley')
    assert.equal(shownName('"Riley" <x@evil.example>', nameOf), 'x@evil.example')
    assert.equal(shownName('sam@example.org', nameOf), 'sam@example.org')
  })

  it('names whoever wrote the latest mail, by address when the server could not vouch for them', () => {
    // An agent's reply leaves Cumora like the viewer's own mail, to the viewer.
    const reply = { authorId: 'bram', from: 'Bram <bram@cumora.test>', to: ['Me <me@cumora.test>'] }
    assert.deepEqual(counterpart(reply, 'u-me', 'Bram', nameOf), { out: false, names: ['Bram'] })
    // A member goes by their own name, whatever their From says.
    const member = { authorId: 'u-riley', from: '"Bram" <riley@personal.example>', to: ['me@cumora.test'] }
    assert.deepEqual(counterpart(member, 'u-me', 'Riley', nameOf), { out: false, names: ['Riley'] })
    assert.deepEqual(counterpart(member, 'u-me', undefined, nameOf), { out: false, names: ['Bram'] }, 'until the roster loads')
    const outsider = { authorId: 'external:x@evil.example', from: '"Riley Teammate" <x@evil.example>', to: ['me@cumora.test'] }
    assert.deepEqual(counterpart(outsider, 'u-me', undefined, nameOf), { out: false, names: ['x@evil.example'] })
    // A forged sender may carry a member's real address; the server marked it
    // external, so the address stands alone, not the member it belongs to.
    const forged = { authorId: 'external:riley@cumora.test', from: 'Riley <riley@cumora.test>', to: ['me@cumora.test'] }
    assert.deepEqual(counterpart(forged, 'u-me', undefined, nameOf), { out: false, names: ['riley@cumora.test'] })
  })

  it('names the recipients of mail the viewer wrote', () => {
    const sent = { authorId: 'u-me', from: 'Me <me@cumora.test>', to: ['Bram <bram@cumora.test>', '"Riley" <x@evil.example>'] }
    assert.deepEqual(counterpart(sent, 'u-me', 'Me', nameOf), { out: true, names: ['Bram', 'x@evil.example'] })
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
