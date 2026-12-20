/**
 * The Agents section's rules that no screen shows going wrong: who lands in
 * which filter, which engine an agent runs, which 1:1 room Message opens, and
 * which requests a save sends. A save that sends the model pins in the wrong
 * request clears them when the move fails, and one that skips the move drops
 * an engine switch on the same computer.
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'
import {
  agentsFor, agentState, directRoomWith, engineOf, INHERIT_ENGINE, initialEngineChoice, isFormDirty, parseFilter, savePlan, teamOf, type AgentForm,
} from '../src/app/sections/agents/model'
import type { Computer, Conversation, Participant } from '../src/types'

const person = (id: string, extra: Partial<Participant> = {}): Participant =>
  ({ id, name: id, kind: 'agent', status: 'avail', initial: id[0], avatarBg: '#000', ...extra })
const computer = (id: string, extra: Partial<Computer> = {}): Computer =>
  ({ id, name: id, kind: 'local', status: 'online', availableEngines: ['claude', 'codex'], ...extra })
const hosts: Record<string, Computer> = {
  cloud: computer('cloud', { kind: 'cloud', availableEngines: [] }),
  mbp: computer('mbp'),
  vps: computer('vps', { kind: 'vps', status: 'offline' }),
}
const form = (extra: Partial<AgentForm> = {}): AgentForm => ({
  name: 'Saga', role: '', systemPrompt: 'You write.', bio: '', avatarBg: '#FFB088', avatarUrl: null,
  model: '', fastModel: '', nativeFastMode: false, providerProfile: '', engineChoice: INHERIT_ENGINE, computerId: 'cloud', ...extra,
})

describe('team and filters', () => {
  const team = teamOf([
    person('zed', { status: 'working' }),
    person('amy', { status: 'waiting' }),
    person('rex', { status: 'working', computerId: 'vps' }),
    person('old', { departedAt: '2026-01-01T00:00:00Z' }),
    person('older', { departedAt: '2025-01-01T00:00:00Z' }),
    person('me', { kind: 'human' }),
    person('ann', { kind: 'human' }),
    person('gone', { kind: 'human', departedAt: '2026-01-01T00:00:00Z' }),
  ], hosts, 'me')

  it('groups agents by name and counts waiting as busy but an offline computer as idle', () => {
    assert.deepEqual(team.agents.map((p) => p.id), ['amy', 'rex', 'zed'])
    assert.deepEqual([...team.busy].sort(), ['amy', 'zed'])
    assert.equal(agentState(team.agents[1], hosts.vps), 'offline')
    assert.deepEqual(agentsFor(team, 'working').map((p) => p.id), ['amy', 'zed'])
    assert.deepEqual(agentsFor(team, 'idle').map((p) => p.id), ['rex'])
  })

  it('lists former agents newest first and leaves out the viewer and departed people', () => {
    assert.deepEqual(agentsFor(team, 'departed').map((p) => p.id), ['old', 'older'])
    assert.deepEqual(team.humans.map((p) => p.id), ['ann'])
  })

  it('reads an unknown filter as All', () => {
    assert.equal(parseFilter('nope'), 'all')
    assert.equal(parseFilter(null), 'all')
    assert.equal(parseFilter('departed'), 'departed')
  })
})

describe('Message', () => {
  const rooms = [
    { id: 'g', kind: 'group', members: ['me', 'bram'] },
    { id: 'other', kind: 'direct', members: ['ann', 'bram'] },
    { id: 'mine', kind: 'direct', members: ['me', 'bram'] },
  ] as Conversation[]

  it('opens only a 1:1 room that holds both the viewer and the agent', () => {
    assert.equal(directRoomWith(rooms, 'me', 'bram'), 'mine')
    assert.equal(directRoomWith(rooms.slice(0, 2), 'me', 'bram'), null)
  })

  it('creates the room when the viewer has none', async () => {
    // The server makes an agent's 1:1 only for whoever hired it, so every
    // other member gets a dead button unless Message falls back to openDirect.
    const source = await readFile(new URL('../src/app/sections/agents/shared.tsx', import.meta.url), 'utf8')
    const handler = source.slice(source.indexOf('directRoomWith(useConversations'), source.indexOf('const rehire'))
    assert.match(handler, /api\.openDirect\(/)
  })
})

describe('engine', () => {
  it('runs a cloud agent on the managed engine and waits for an unloaded computer', () => {
    assert.deepEqual(engineOf(person('a'), undefined), { id: 'managed', inherited: false })
    assert.equal(engineOf(person('a', { computerId: 'x' }), undefined), null)
  })

  it('reads an engine equal to the computer default as following it when the server omits engineInherit', () => {
    assert.deepEqual(engineOf(person('a', { computerId: 'mbp', engine: 'claude' }), hosts.mbp), { id: 'claude', inherited: true })
    assert.deepEqual(engineOf(person('a', { computerId: 'mbp', engine: 'codex' }), hosts.mbp), { id: 'codex', inherited: false })
    assert.equal(initialEngineChoice(person('a', { computerId: 'mbp', engine: 'claude' }), hosts.mbp), INHERIT_ENGINE)
    assert.equal(initialEngineChoice(person('a', { computerId: 'mbp', engine: 'codex' }), hosts.mbp), 'codex')
  })

  it('pins Claude Code for a provider profile', () => {
    assert.deepEqual(engineOf(person('a', { computerId: 'mbp', engine: 'codex', providerProfile: 'p1' }), hosts.mbp), { id: 'claude', inherited: false })
    assert.equal(initialEngineChoice(person('a', { computerId: 'mbp', providerProfile: 'p1' }), hosts.mbp), 'claude')
  })
})

describe('save', () => {
  it('creates a cloud agent with its placement in one request', () => {
    const plan = savePlan(null, form({ model: '  gpt-5.5 ' }), hosts, 'cloud', 'req-1')
    assert.equal(plan.kind, 'create')
    if (plan.kind !== 'create') return
    assert.equal(plan.input.requestId, 'req-1')
    assert.equal(plan.input.computerId, 'cloud')
    assert.equal(plan.input.model, 'gpt-5.5')
    assert.equal(plan.input.engine, undefined)
    assert.equal(plan.input.inherit, false)
    assert.equal(plan.pin, null)
  })

  it('asks the server to confirm an engine pinned on a computer', () => {
    const plan = savePlan(null, form({ computerId: 'mbp', engineChoice: 'codex' }), hosts, 'cloud', 'r')
    assert.equal(plan.kind === 'create' && plan.input.engine, 'codex')
    assert.equal(plan.pin, 'codex')
  })

  it('keeps a plain edit to one request with the model pins in it', () => {
    const agent = person('a', { computerId: 'mbp', engine: 'claude', model: 'opus', avatarUrl: 'u' })
    const plan = savePlan(agent, form({ computerId: 'mbp', model: 'sonnet', avatarUrl: 'u' }), hosts, 'cloud', 'r')
    assert.equal(plan.kind, 'edit')
    if (plan.kind !== 'edit') return
    assert.equal(plan.assign, null)
    assert.equal(plan.update.model, 'sonnet')
    assert.equal('avatarUrl' in plan.update, false)
  })

  it('moves the pins into the move request when the computer or engine changes', () => {
    const agent = person('a', { computerId: 'mbp', engine: 'claude', nativeFastMode: true })
    for (const change of [{ computerId: 'vps' }, { computerId: 'mbp', engineChoice: 'codex' }]) {
      const plan = savePlan(agent, form({ model: 'gpt-5-codex', nativeFastMode: true, ...change }), hosts, 'cloud', 'r')
      assert.equal(plan.kind, 'edit')
      if (plan.kind !== 'edit') return
      assert.equal(plan.update.model, undefined)
      assert.equal(plan.update.nativeFastMode, undefined)
      assert.equal(plan.assign?.computerId, change.computerId)
      assert.equal(plan.assign?.model, 'gpt-5-codex')
      assert.equal(plan.assign?.nativeFastMode, true)
    }
  })

  it('moves the agent when only the provider changes, and sends a cleared portrait', () => {
    const agent = person('a', { computerId: 'mbp', engine: 'claude', avatarUrl: 'u' })
    const plan = savePlan(agent, form({ computerId: 'mbp', providerProfile: 'p1', engineChoice: 'claude' }), hosts, 'cloud', 'r')
    assert.equal(plan.kind, 'edit')
    if (plan.kind !== 'edit') return
    assert.equal(plan.assign?.providerProfile, 'p1')
    assert.equal(plan.assign?.engine, 'claude')
    assert.equal(plan.update.avatarUrl, null)
  })
})

describe('inline edit dirty detection', () => {
  it('stays clean when form matches an existing agent and detects edits on every field', () => {
    const agent = person('nova', {
      name: 'Nova',
      role: 'Product Manager',
      systemPrompt: 'You ship products.',
      bio: 'Sharp prioritization.',
      avatarBg: '#FFB088',
      avatarUrl: 'https://example.test/nova.png',
      computerId: 'mbp',
      engine: 'claude',
      providerProfile: '',
      model: 'opus',
      fastModel: 'haiku',
      nativeFastMode: true,
    })
    const baseline = form({
      name: 'Nova',
      role: 'Product Manager',
      systemPrompt: 'You ship products.',
      bio: 'Sharp prioritization.',
      avatarBg: '#FFB088',
      avatarUrl: 'https://example.test/nova.png',
      computerId: 'mbp',
      engineChoice: INHERIT_ENGINE,
      providerProfile: '',
      model: 'opus',
      fastModel: 'haiku',
      nativeFastMode: true,
    })
    assert.equal(isFormDirty(agent, baseline, hosts, 'cloud'), false)
    const mutations: Array<Partial<AgentForm>> = [
      { name: 'Nova 2' },
      { role: 'PM' },
      { systemPrompt: 'You ship faster.' },
      { bio: 'Clear prioritization.' },
      { avatarBg: '#7C5CFF' },
      { avatarUrl: null },
      { computerId: 'vps' },
      { engineChoice: 'codex' },
      { providerProfile: 'p1' },
      { model: 'sonnet' },
      { fastModel: '' },
      { nativeFastMode: false },
    ]
    for (const patch of mutations) {
      assert.equal(isFormDirty(agent, { ...baseline, ...patch }, hosts, 'cloud'), true, JSON.stringify(patch))
    }
  })

  it('tracks cloud defaults without false dirty state and checks blank create drafts', () => {
    const cloudAgent = person('saga', { name: 'Saga', systemPrompt: 'You write.', avatarBg: '#FFB088' })
    assert.equal(isFormDirty(cloudAgent, form(), hosts, 'cloud'), false)
    assert.equal(isFormDirty(null, form({ name: '   ', systemPrompt: '' }), hosts, 'cloud'), false)
    assert.equal(isFormDirty(null, form({ name: 'Herald', systemPrompt: '' }), hosts, 'cloud'), true)
  })

  it('keeps agent profile and inline editing free of dialogs and Agents-section dialog routes', async () => {
    const profileSource = await readFile(new URL('../src/app/sections/agents/Profile.tsx', import.meta.url), 'utf8')
    const editorSource = await readFile(new URL('../src/app/sections/agents/Editor.tsx', import.meta.url), 'utf8')
    assert.doesNotMatch(profileSource, /dialogHref|OffboardDialog|ConfirmDialog|<Dialog\b/)
    assert.doesNotMatch(editorSource, /ConfirmDialog|<Dialog\b/)
  })
})
