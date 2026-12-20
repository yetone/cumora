import type { AgentCreateInput, AgentInput } from '@/api/client'
import type { Computer, Conversation, EngineId, Participant, Status } from '@/types'

export type AgentState = Status | 'offline' | 'departed'

/** Status as the team sees it: an off-boarded agent, or one whose own
 *  computer is offline, has no current status (`usePresence` in ui/Avatar). */
export function agentState(p: Participant, host: Computer | undefined): AgentState {
  if (p.departedAt) return 'departed'
  if (host && host.kind !== 'cloud' && host.status !== 'online') return 'offline'
  return p.status
}

export const isLive = (s: AgentState): boolean => s === 'working' || s === 'thinking'
export const isBusy = (s: AgentState): boolean => isLive(s) || s === 'waiting'

export type Filter = 'all' | 'working' | 'idle' | 'departed'
const FILTERS: Filter[] = ['all', 'working', 'idle', 'departed']

export function parseFilter(raw: string | null): Filter {
  return FILTERS.includes(raw as Filter) ? raw as Filter : 'all'
}

export interface Team { agents: Participant[]; busy: Set<string>; former: Participant[]; humans: Participant[] }

/** Active agents by name (and which of them are busy), off-boarded agents
 *  newest first, and the viewer's human teammates by name. */
export function teamOf(people: Participant[], hosts: Record<string, Computer>, me: string | null): Team {
  const out: Team = { agents: [], busy: new Set<string>(), former: [], humans: [] }
  for (const p of [...people].sort((a, b) => a.name.localeCompare(b.name))) {
    if (p.kind === 'human') {
      if (p.id !== me && !p.departedAt) out.humans.push(p)
    } else if (p.departedAt) {
      out.former.push(p)
    } else {
      out.agents.push(p)
      if (isBusy(agentState(p, p.computerId ? hosts[p.computerId] : undefined))) out.busy.add(p.id)
    }
  }
  out.former.sort((a, b) => (b.departedAt ?? '').localeCompare(a.departedAt ?? ''))
  return out
}

/** The rows a filter other than All shows. */
export function agentsFor(team: Team, filter: Exclude<Filter, 'all'>): Participant[] {
  if (filter === 'working') return team.agents.filter((p) => team.busy.has(p.id))
  if (filter === 'idle') return team.agents.filter((p) => !team.busy.has(p.id))
  return team.former
}

/** The viewer's 1:1 room with `id`, if the list holds one. */
export function directRoomWith(list: Conversation[], me: string, id: string): string | null {
  return list.find((c) => c.kind === 'direct' && c.members.includes(me) && c.members.includes(id))?.id ?? null
}

/**
 * The engine an agent runs: Cumora Cloud runs the managed engine; a
 * computer's agent follows that computer's first engine unless it pinned
 * another (a provider profile pins Claude Code). `null` while the agent's
 * computer is not loaded, so nothing guesses "cloud".
 */
export function engineOf(p: Participant, host: Computer | undefined): { id: EngineId; inherited: boolean } | null {
  if (!host) return p.computerId ? null : { id: 'managed', inherited: false }
  if (host.kind === 'cloud') return { id: 'managed', inherited: false }
  const advertised = host.availableEngines
  const pinned: EngineId | null = p.providerProfile ? 'claude' : p.engine && p.engine !== 'managed' ? p.engine : null
  // The official server omits `engineInherit`; there an engine equal to the
  // computer default counts as following it.
  const inherited = !pinned || p.engineInherit === true
    || (p.engineInherit === undefined && !p.providerProfile && pinned === advertised[0])
  const id = inherited ? advertised[0] ?? pinned : pinned
  return id ? { id, inherited } : null
}

/** The model an unpinned agent gets: its provider profile's, else the
 *  computer's per-engine default, else what the engine's CLI reports. */
export function defaultModelOf(p: Participant, host: Computer | undefined, engine: EngineId): string | null {
  if (!host) return null
  const detected = host.detectedEngines?.find((e) => e.id === engine)
  if (p.providerProfile) return detected?.providerProfiles?.find((x) => x.id === p.providerProfile)?.model ?? null
  return host.engineDefaults?.[engine]?.model ?? detected?.modelCatalog?.defaultModel ?? null
}

export function providerLabel(p: Participant, host: Computer | undefined): string | null {
  if (!p.providerProfile) return null
  const profiles = host?.detectedEngines?.find((e) => e.id === 'claude')?.providerProfiles
  return profiles?.find((x) => x.id === p.providerProfile)?.label ?? p.providerProfile
}

export const INHERIT_ENGINE = '__inherit__'

/** The editor's engine choice for a saved agent. The official server omits
 *  `engineInherit`: there a stored engine other than the computer default
 *  means the agent pinned it. */
export function initialEngineChoice(agent: Participant | null, computer: Pick<Computer, 'kind' | 'availableEngines'> | undefined): string {
  if (!agent || !computer || computer.kind === 'cloud') return INHERIT_ENGINE
  if (agent.providerProfile) return 'claude'
  const advertised = computer.availableEngines
  const engine = agent.engine
  if (!engine || engine === 'managed' || !advertised.includes(engine)) return INHERIT_ENGINE
  if (agent.engineInherit === true) return INHERIT_ENGINE
  if (agent.engineInherit === false) return engine
  return engine === advertised[0] ? INHERIT_ENGINE : engine
}

/** Intercepts leaving an editor with unsaved changes: runs `proceed` at once
 *  when clean, or asks inline and runs `proceed` after the user confirms. */
export type LeaveGuard = (proceed: () => void) => void

export interface AgentForm {
  name: string
  role: string
  systemPrompt: string
  bio: string
  avatarBg: string
  avatarUrl: string | null
  model: string
  fastModel: string
  /** What the form shows: on only where the engine and model support it. */
  nativeFastMode: boolean
  providerProfile: string
  engineChoice: string
  computerId: string
}

/** Whether the form has unsaved edits relative to `agent`, or non-empty draft
 *  values when creating a new agent. */
export function isFormDirty(
  agent: Participant | null,
  form: AgentForm,
  computers: Record<string, Computer>,
  defaultComputerId: string | undefined,
): boolean {
  if (!agent) {
    return Boolean(
      form.name.trim()
      || form.role.trim()
      || form.systemPrompt.trim()
      || form.bio.trim()
      || form.model.trim()
      || form.fastModel.trim()
      || form.providerProfile
      || form.nativeFastMode,
    )
  }
  const host = agent.computerId ? computers[agent.computerId] : undefined
  const savedComputer = agent.computerId ?? defaultComputerId ?? ''
  const savedEngine = initialEngineChoice(agent, host)
  return (
    form.name !== agent.name
    || form.role !== (agent.role ?? '')
    || form.systemPrompt !== (agent.systemPrompt ?? '')
    || form.bio !== (agent.bio ?? '')
    || form.avatarBg !== agent.avatarBg
    || form.avatarUrl !== (agent.avatarUrl ?? null)
    || form.computerId !== savedComputer
    || form.engineChoice !== savedEngine
    || form.providerProfile !== (agent.providerProfile ?? '')
    || form.model !== (agent.model ?? '')
    || form.fastModel !== (agent.fastModel ?? '')
    || form.nativeFastMode !== Boolean(agent.nativeFastMode)
  )
}

export interface Assignment {
  computerId: string
  engine: EngineId | undefined
  inherit: boolean
  model: string | null
  fastModel: string | null
  providerProfile: string | null
  nativeFastMode: boolean
}

export type SavePlan =
  | { kind: 'create'; input: AgentCreateInput; pin: EngineId | null }
  | { kind: 'edit'; id: string; update: AgentInput; assign: Assignment | null; pin: EngineId | null }

/**
 * The requests that save the editor. A new agent and its placement are one
 * request. An edit updates the profile, and moves the agent only when its
 * computer, engine, inherit flag or provider changed; then the move writes
 * the model pins in the same server update, so the profile update leaves
 * them out. `pin` is the engine the server must report back.
 */
export function savePlan(
  agent: Participant | null,
  form: AgentForm,
  computers: Record<string, Computer>,
  cloudId: string | undefined,
  requestId: string,
): SavePlan {
  const target = form.computerId || cloudId
  const current = agent?.computerId ?? cloudId
  const targetComputer = target ? computers[target] : undefined
  const byoa = !!targetComputer && targetComputer.kind !== 'cloud'
  const inherit = !form.providerProfile && form.engineChoice === INHERIT_ENGINE
  const pinned: EngineId | undefined = form.providerProfile ? 'claude' : inherit ? undefined : form.engineChoice as EngineId
  const pin = byoa && pinned ? pinned : null
  const model = form.model.trim() || null
  const fastModel = form.fastModel.trim() || null
  const payload: AgentInput = {
    name: form.name,
    role: form.role,
    systemPrompt: form.systemPrompt,
    bio: form.bio,
    avatarBg: form.avatarBg,
    model,
    fastModel,
    nativeFastMode: form.nativeFastMode,
  }
  if (!agent) {
    return {
      kind: 'create',
      input: {
        ...payload,
        requestId,
        computerId: target || null,
        providerProfile: form.providerProfile || null,
        engine: byoa ? pinned : undefined,
        inherit: byoa ? inherit : false,
      },
      pin,
    }
  }
  const savedChoice = initialEngineChoice(agent, targetComputer)
  const inheritChanged = byoa && inherit !== (savedChoice === INHERIT_ENGINE)
  const engineChanged = byoa && !inherit && pinned !== (agent.engine ?? null)
  const moved = Boolean(target && (target !== current || inheritChanged || engineChanged || form.providerProfile !== (agent.providerProfile ?? '')))
  const update: AgentInput = moved ? { ...payload, model: undefined, fastModel: undefined, nativeFastMode: undefined } : payload
  if ((agent.avatarUrl ?? null) !== form.avatarUrl) update.avatarUrl = form.avatarUrl
  return {
    kind: 'edit',
    id: agent.id,
    update,
    assign: moved && target ? {
      computerId: target,
      engine: byoa ? pinned : undefined,
      inherit: byoa ? inherit : false,
      model,
      fastModel,
      providerProfile: form.providerProfile || null,
      nativeFastMode: form.nativeFastMode,
    } : null,
    pin,
  }
}
