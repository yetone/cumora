/**
 * Agent roster helpers and editor rules: fired agents sorting, engine
 * resolution, which 1:1 room Message opens, and which requests a save sends. A
 * save that sends the model pins in the wrong request clears them when the move
 * fails, and one that skips the move drops an engine switch on the same
 * computer.
 */
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'
import {
  agentState, avatarShown, defaultModelLabelOf, departedAgentsOf, directRoomWith, engineOf, hasMascots, INHERIT_ENGINE, initialEngineChoice, isFormDirty, modelLabelOf, portraitOf, savePlan, type AgentForm, type AvatarPick,
} from '../src/app/sections/agents/model'
import type { Mascot } from '../shared/mascot'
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
const MASCOT: Mascot = { color: 'blue', props: ['tie'], weather: null }
const RED: Mascot = { ...MASCOT, color: 'red' }
const form = (extra: Partial<AgentForm> = {}): AgentForm => ({
  name: 'Saga', role: '', systemPrompt: 'You write.', bio: '', avatar: { kind: null, mascot: null },
  model: '', fastModel: '', nativeFastMode: false, providerProfile: '', engineChoice: INHERIT_ENGINE, computerId: 'cloud', ...extra,
})

describe('departed agents and state', () => {
  it('lists only fired agents newest first, tie-breaking by name, excluding active agents and departed humans', () => {
    const fired = departedAgentsOf([
      person('active', { status: 'working' }),
      person('older', { name: 'Alpha', departedAt: '2025-01-01T00:00:00Z' }),
      person('same-b', { name: 'Zeta', departedAt: '2026-06-01T12:00:00Z' }),
      person('same-a', { name: 'Beta', departedAt: '2026-06-01T12:00:00Z' }),
      person('newest', { name: 'Nova', departedAt: '2026-12-01T09:30:00Z' }),
      person('human-gone', { kind: 'human', departedAt: '2026-12-10T00:00:00Z' }),
      person('human-live', { kind: 'human' }),
    ])
    assert.deepEqual(fired.map((p) => p.id), ['newest', 'same-a', 'same-b', 'older'])
  })

  it('reports offline when an active agent runs on an offline computer and departed once fired', () => {
    assert.equal(agentState(person('rex', { status: 'working', computerId: 'vps' }), hosts.vps), 'offline')
    assert.equal(agentState(person('old', { status: 'working', departedAt: '2026-01-01T00:00:00Z' }), hosts.mbp), 'departed')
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

  it('resolves display labels for pinned and inherited models from a reported catalog', () => {
    const reportedHost = computer('mbp', {
      engineDefaults: { claude: { model: 'opus[1m]' } },
      detectedEngines: [{
        id: 'claude',
        bin: 'claude',
        path: '/usr/local/bin/claude',
        modelCatalog: {
          models: [
            { id: 'opus', label: 'Opus 5.5', resolvedModel: 'claude-opus-5-5', recommendedFor: ['big'] },
            { id: 'haiku', label: 'Haiku 5.5', resolvedModel: 'claude-haiku-5-5', recommendedFor: ['small'] },
          ],
          defaultModel: 'opus',
          defaultFastModel: 'haiku',
          supportsCustom: true,
          fastModelScope: 'agent',
          source: 'protocol',
          trustedModels: true,
        },
        providerProfiles: [{ id: 'p1', label: 'Work', model: 'work/big', fastModel: 'work/small' }],
      }],
    })
    const plain = person('a', { computerId: 'mbp', engine: 'claude' })
    assert.equal(modelLabelOf(plain, reportedHost, 'claude', 'opus'), 'Opus 5.5')
    assert.equal(modelLabelOf(plain, reportedHost, 'claude', 'opus[1m]'), 'Opus 5.5 (1M context)')
    assert.equal(modelLabelOf(plain, reportedHost, 'claude', 'haiku'), 'Haiku 5.5')
    assert.equal(defaultModelLabelOf(plain, reportedHost, 'claude'), 'Opus 5.5 (1M context)')
    // Provider profile models stay in the profile's own namespace.
    const profiled = person('b', { computerId: 'mbp', engine: 'claude', providerProfile: 'p1' })
    assert.equal(modelLabelOf(profiled, reportedHost, 'claude', 'opus'), 'opus')
    assert.equal(defaultModelLabelOf(profiled, reportedHost, 'claude'), 'work/big')
  })
})

describe('save', () => {
  it('creates a cloud agent with its placement and its avatar in one request', () => {
    const plan = savePlan(null, form({ model: '  gpt-5.5 ', avatar: { kind: 'portrait', mascot: MASCOT } }), hosts, 'cloud', 'req-1')
    assert.equal(plan.kind, 'create')
    if (plan.kind !== 'create') return
    assert.equal(plan.input.requestId, 'req-1')
    assert.equal(plan.input.computerId, 'cloud')
    assert.equal(plan.input.model, 'gpt-5.5')
    assert.deepEqual([plan.input.avatarKind, plan.input.mascot], ['portrait', MASCOT])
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
    const agent = person('a', { computerId: 'mbp', engine: 'claude', model: 'opus' })
    const plan = savePlan(agent, form({ computerId: 'mbp', model: 'sonnet' }), hosts, 'cloud', 'r')
    assert.equal(plan.kind, 'edit')
    if (plan.kind !== 'edit') return
    assert.equal(plan.assign, null)
    assert.equal(plan.update.model, 'sonnet')
  })

  it('sends an avatar only when it was picked, so that a new name does not undo what a teammate chose', () => {
    const sent = (avatar: AvatarPick) => {
      const plan = savePlan(person('a', { avatarKind: 'mascot', mascot: MASCOT }), form({ name: 'Renamed', avatar }), hosts, 'cloud', 'r')
      return plan.kind === 'edit' && [plan.update.avatarKind, plan.update.mascot]
    }
    assert.deepEqual(sent({ kind: null, mascot: null }), [undefined, undefined])
    assert.deepEqual(sent({ kind: 'mascot', mascot: null }), ['mascot', undefined], 'a teammate may just have chosen the portrait')
    assert.deepEqual(sent({ kind: null, mascot: RED }), ['mascot', RED])
    assert.deepEqual(sent({ kind: 'portrait', mascot: RED }), ['portrait', RED])
  })

  it('follows an agent that draws itself a portrait meanwhile, until somebody picks an avatar', () => {
    const agent = person('a', { avatarKind: 'portrait', mascot: MASCOT })
    assert.deepEqual(avatarShown(agent, { kind: null, mascot: null }), { kind: 'portrait', mascot: MASCOT })
    assert.deepEqual(avatarShown(agent, { kind: null, mascot: RED }), { kind: 'mascot', mascot: RED })
    assert.deepEqual(avatarShown(agent, { kind: 'portrait', mascot: RED }), { kind: 'portrait', mascot: RED })
  })

  it('has a portrait drawn without showing it, which the save does', async () => {
    // The server shows a new portrait to everyone unless it is told not to.
    const source = await readFile(new URL('../src/api/client.ts', import.meta.url), 'utf8')
    assert.match(source, /\/avatar\/generate`, \{ method: 'POST', body: JSON\.stringify\(\{ show: false \}\) \}/)
  })

  it('offers only portraits on a server from before mascots', () => {
    const agent = person('a', { avatarUrl: 'u' })
    const me = person('me', { kind: 'human' })
    const rosters = [[agent, me], [me], [agent, person('b', { avatarKind: 'mascot' })], [{ ...me, avatarKind: null }]]
    assert.deepEqual(rosters.map(hasMascots), [false, false, true, true])
    assert.equal(avatarShown(agent, { kind: null, mascot: null }).kind, 'portrait')
  })

  it('finds the portrait an agent keeps while it shows its mascot, also on a server that sends it as the picture', () => {
    assert.equal(portraitOf(person('a', { avatarKind: 'mascot', avatarUrl: null, portraitUrl: 'p' })), 'p')
    assert.equal(portraitOf(person('a', { avatarKind: 'mascot', avatarUrl: null, portraitUrl: null })), null)
    assert.equal(portraitOf(person('a', { avatarKind: 'mascot', avatarUrl: 'p' })), 'p')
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

  it('moves the agent when only the provider changes', () => {
    const agent = person('a', { computerId: 'mbp', engine: 'claude' })
    const plan = savePlan(agent, form({ computerId: 'mbp', providerProfile: 'p1', engineChoice: 'claude' }), hosts, 'cloud', 'r')
    assert.equal(plan.kind, 'edit')
    if (plan.kind !== 'edit') return
    assert.equal(plan.assign?.providerProfile, 'p1')
    assert.equal(plan.assign?.engine, 'claude')
  })
})

describe('inline edit dirty detection', () => {
  it('stays clean when form matches an existing agent and detects edits on every field', () => {
    const agent = person('nova', {
      name: 'Nova',
      role: 'Product Manager',
      systemPrompt: 'You ship products.',
      bio: 'Sharp prioritization.',
      avatarKind: 'portrait',
      mascot: MASCOT,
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
      computerId: 'mbp',
      engineChoice: INHERIT_ENGINE,
      providerProfile: '',
      model: 'opus',
      fastModel: 'haiku',
      nativeFastMode: true,
    })
    assert.equal(isFormDirty(agent, baseline, hosts, 'cloud'), false)
    assert.equal(isFormDirty(agent, { ...baseline, avatar: { kind: 'portrait', mascot: MASCOT } }, hosts, 'cloud'), false, 'picked what it has')
    const mutations: Array<Partial<AgentForm>> = [
      { name: 'Nova 2' },
      { role: 'PM' },
      { systemPrompt: 'You ship faster.' },
      { bio: 'Clear prioritization.' },
      { avatar: { kind: 'mascot', mascot: null } },
      { avatar: { kind: 'portrait', mascot: RED } },
      { avatar: { kind: 'portrait', mascot: { ...MASCOT, weather: 'sun' } } },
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
    const cloudAgent = person('saga', { name: 'Saga', systemPrompt: 'You write.' })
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
