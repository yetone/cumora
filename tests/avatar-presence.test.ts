/**
 * Avatar presence rules: thinking spins a primary arc, working breathes an
 * emerald ring, waiting keeps an amber ring, online humans keep an emerald
 * ring, and idle agents stay borderless.
 */
import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { hasStaticRing, presenceOf } from '../src/app/ui/avatarPresence'
import type { Computer, Participant } from '../src/types'

const person = (id: string, extra: Partial<Participant> = {}): Participant =>
  ({ id, name: id, kind: 'agent', status: 'avail', initial: id[0], avatarBg: '#000', ...extra })
const host = (kind: Computer['kind'], status: Computer['status']): Pick<Computer, 'kind' | 'status'> =>
  ({ kind, status })

describe('avatar presence', () => {
  it('distinguishes thinking, working, waiting, and idle agents', () => {
    assert.equal(presenceOf(person('nova', { status: 'thinking' }), 'me', undefined), 'thinking')
    assert.equal(presenceOf(person('iris', { status: 'working' }), 'me', undefined), 'working')
    assert.equal(presenceOf(person('atlas', { status: 'waiting' }), 'me', undefined), 'waiting')
    assert.equal(presenceOf(person('bram', { status: 'avail' }), 'me', undefined), 'avail')
    assert.equal(presenceOf(person('kael', { status: 'resting' }), 'me', undefined), 'off')
    assert.equal(presenceOf(undefined, 'me', undefined), 'off')
  })

  it('drops idle rings on agents while keeping waiting and online human rings', () => {
    assert.equal(hasStaticRing('avail', 'agent'), false)
    assert.equal(hasStaticRing('thinking', 'agent'), false)
    assert.equal(hasStaticRing('working', 'agent'), false)
    assert.equal(hasStaticRing('off', 'agent'), false)
    assert.equal(hasStaticRing('waiting', 'agent'), true)
    assert.equal(hasStaticRing('avail', 'human'), true)
    assert.equal(hasStaticRing('waiting', 'human'), true)
    assert.equal(hasStaticRing('off', 'human'), false)
  })

  it('treats agents on offline BYOA hosts as off and keeps cloud hosts and self intact', () => {
    assert.equal(presenceOf(person('nova', { status: 'thinking', computerId: 'mac' }), 'me', host('local', 'offline')), 'off')
    assert.equal(presenceOf(person('iris', { status: 'working', computerId: 'vps' }), 'me', host('vps', 'busy')), 'off')
    assert.equal(presenceOf(person('nova', { status: 'thinking', computerId: 'mac' }), 'me', host('local', 'online')), 'thinking')
    assert.equal(presenceOf(person('nova', { status: 'working', computerId: 'cloud' }), 'me', host('cloud', 'offline')), 'working')
    assert.equal(presenceOf(person('me', { kind: 'human', status: 'resting' }), 'me', undefined), 'avail')
  })
})
