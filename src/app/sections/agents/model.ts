import type { AgentCreateInput, AgentInput } from '@/api/client'
import { catalogTrust, resolveModelLabel } from '@/lib/engine-model-choices'
import type { Computer, Conversation, EngineId, Participant, Status } from '@/types'
import { mascotOf, sameMascot, type AvatarKind, type Mascot } from '../../../../shared/mascot'

export type AgentState = Status | 'offline' | 'departed'

/** Status as the team sees it: an off-boarded agent, or one whose own
 *  computer is offline, has no current status (`usePresence` in ui/Avatar). */
export function agentState(p: Participant, host: Computer | undefined): AgentState {
  if (p.departedAt) return 'departed'
  if (host && host.kind !== 'cloud' && host.status !== 'online') return 'offline'
  return p.status
}

/** Owners and admins change an agent that still works here. */
export const canEditAgent = (p: Pick<Participant, 'kind' | 'departedAt'>, admin: boolean): boolean =>
  admin && p.kind === 'agent' && !p.departedAt

export const isLive = (s: AgentState): boolean => s === 'working' || s === 'thinking'
export const isBusy = (s: AgentState): boolean => isLive(s) || s === 'waiting'

/** Fired agents, most recently fired first, then by name. */
export function departedAgentsOf(people: Iterable<Participant>): Participant[] {
  const out: Participant[] = []
  for (const p of people) {
    if (p.kind === 'agent' && p.departedAt) out.push(p)
  }
  out.sort((a, b) => (b.departedAt ?? '').localeCompare(a.departedAt ?? '') || a.name.localeCompare(b.name))
  return out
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

/** Display label for a stored model id on an agent, resolving against the
 *  host engine's reported catalog unless the agent uses a provider profile. */
export function modelLabelOf(p: Participant, host: Computer | undefined, engine: EngineId, modelId: string): string {
  if (p.providerProfile) return modelId
  const catalog = host?.detectedEngines?.find((e) => e.id === engine)?.modelCatalog
  return resolveModelLabel(catalog, modelId)
}

/** Display label for the model an unpinned agent inherits. */
export function defaultModelLabelOf(p: Participant, host: Computer | undefined, engine: EngineId): string | null {
  if (!host) return null
  const detected = host.detectedEngines?.find((e) => e.id === engine)
  if (p.providerProfile) return detected?.providerProfiles?.find((x) => x.id === p.providerProfile)?.model ?? null
  const catalog = detected?.modelCatalog
  const pinned = host.engineDefaults?.[engine]?.model
  if (pinned) return resolveModelLabel(catalog, pinned)
  if (catalogTrust(catalog) !== 'reported') return catalog?.defaultModel ?? null
  if (catalog?.defaultModel) return resolveModelLabel(catalog, catalog.defaultModel)
  return catalog?.defaultModelLabel ?? null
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
  avatar: AvatarPick
  model: string
  fastModel: string
  /** What the form shows: on only where the engine and model support it. */
  nativeFastMode: boolean
  providerProfile: string
  engineChoice: string
  computerId: string
}

/** A server from before mascots has only portraits. It sends nobody's
 *  `avatarKind`; a server with mascots sends it for everyone, null for a person. */
export function hasMascots(people: Iterable<Participant>): boolean {
  return [...people].some((p) => p.avatarKind !== undefined)
}

/** A server from before `portraitUrl` keeps the portrait in `avatarUrl`. */
export const portraitOf = (agent: Participant): string | null =>
  agent.portraitUrl === undefined ? agent.avatarUrl ?? null : agent.portraitUrl

const kindOf = (agent: Participant | null): AvatarKind => agent?.avatarKind ?? 'portrait'

/** What somebody picked in the avatar field. A teammate or the agent itself can
 *  change the avatar while the form is open: the form follows them in what
 *  nobody picked, and a save leaves that out. */
export interface AvatarPick {
  kind: AvatarKind | null
  mascot: Mascot | null
}
const pickedKind = ({ kind, mascot }: AvatarPick): AvatarKind | null => kind ?? (mascot && 'mascot')

export const avatarShown = (agent: Participant | null, pick: AvatarPick): { kind: AvatarKind; mascot: Mascot } => ({
  kind: pickedKind(pick) ?? kindOf(agent),
  mascot: pick.mascot ?? mascotOf(agent ?? { id: '' }),
})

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
  const avatar = avatarShown(agent, form.avatar)
  return (
    form.name !== agent.name
    || form.role !== (agent.role ?? '')
    || form.systemPrompt !== (agent.systemPrompt ?? '')
    || form.bio !== (agent.bio ?? '')
    || avatar.kind !== kindOf(agent)
    || !sameMascot(avatar.mascot, mascotOf(agent))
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
    avatarKind: pickedKind(form.avatar) ?? undefined,
    mascot: form.avatar.mascot ?? undefined,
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
