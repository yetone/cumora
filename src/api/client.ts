import { getActiveCompanyId, getAuthToken, useAuth } from '@/stores/auth'
import type { EngineUpdate } from '../../shared/engine-update'
import type { GithubAuthJob } from '../../shared/github-auth'
import type { AttachmentDescriptor } from '../../shared/attachments'
import type { HostInfo } from '../../shared/host-info'
import type { AvatarKind, Mascot } from '../../shared/mascot'
import type { ToolKind } from '../../shared/toolKind'
import type { AgentRequestStyle } from '../../shared/agentChange'
import type { CodingPublishAction, CodingSession, CodingStopMode, CodingTimeouts, CodingWorkSummary } from '../../shared/coding'
import type {
  BoardCardComment, BoardCardLookup, BoardSnapshot, BoardSummary,
  CalendarDispatch, CalendarEvent, CalendarEventKind, CalendarEventStatus,
  CalendarReminderChannel, ComputerKind, ComputerStatus, DetectedEngine,
  EngineDefaultsMap, EngineId, Message, RecurrenceRule, Status,
  AskPick, PublicAsk,
} from '@/types'

const DEVTOOLS_KEY = 'cumora.devtools.enabled'
const SERVER_URL_KEY = 'cumora.serverUrl'

// Vite's relative proxy keeps browser requests same-origin, but the pairing
// command runs outside the browser and must address the API directly.
const DEV_API_TARGET = import.meta.env.DEV
  ? (import.meta.env.VITE_CUMORA_DEV_API_TARGET as string | undefined)?.replace(/\/+$/, '')
  : undefined

/** The build's own server: the origin in use when no override is set. */
export const BUILD_SERVER_ORIGIN = ((import.meta.env.VITE_CUMORA_API_BASE as string | undefined) ?? '').replace(/\/+$/, '')

/** The runtime override from the sign-in screen's server switch, if any. */
export function getServerOverride(): string | null {
  if (typeof localStorage === 'undefined') return null
  return localStorage.getItem(SERVER_URL_KEY)?.replace(/\/+$/, '') || null
}

/** Resolve the API base. Three layers, highest priority first:
 *    1. localStorage['cumora.serverUrl'] — runtime override, settable
 *       from the dev console: `localStorage.setItem('cumora.serverUrl',
 *       'https://api.cumora.ai')`. Lets a packaged build switch between
 *       prod and a custom endpoint without rebuilding.
 *    2. import.meta.env.VITE_CUMORA_API_BASE — baked at build time,
 *       e.g. .env.production points it at https://api.cumora.ai.
 *    3. '' — falls back to relative URLs, which work in Vite dev (the
 *       proxy rewrites /api → CUMORA_DEV_API_TARGET) and in any same-
 *       origin static deploy.
 *  Values should be the origin only, with NO trailing slash and NO
 *  `/api` suffix — the suffix is added on use, so `http(...)` and the
 *  WS / ws-ticket paths stay consistent. */
function resolveServerOrigin(): string {
  return getServerOverride() ?? BUILD_SERVER_ORIGIN
}

const SERVER_ORIGIN = resolveServerOrigin()
const API = `${SERVER_ORIGIN}/api`

/** Public getter for UI surfaces (the sign-in screen, Settings). Returns the
 *  origin actually in use this session — same value `http()` and the WS
 *  client are built against. Empty string means "relative URLs, going
 *  through the Vite proxy or same-origin." */
export function getServerOrigin(): string {
  return SERVER_ORIGIN
}

/** Origin to embed in a local computer pairing command.
 * In Vite dev the browser uses a relative proxy, so SERVER_ORIGIN is empty;
 * the daemon still needs the API target rather than the renderer origin. */
export function getPairingServerOrigin(): string {
  return SERVER_ORIGIN || DEV_API_TARGET || ''
}

/** Persist a new server origin override and clear the existing session.
 *  We don't try to hot-swap the in-memory API/WS — anything pending against
 *  the old origin would race or fail in confusing ways. Callers should
 *  follow up with `location.reload()` so the whole app boots fresh against
 *  the new origin. Pass `null` to drop the override entirely (revert to
 *  build-time default). */
export function setServerOrigin(origin: string | null): void {
  if (origin == null || origin.trim() === '') {
    localStorage.removeItem(SERVER_URL_KEY)
  } else {
    localStorage.setItem(SERVER_URL_KEY, origin.trim().replace(/\/+$/, ''))
  }
  // Auth token is server-scoped — DELETE here so a reload lands on the sign-in screen
  // instead of probing /auth/me against the new origin with a stale token.
  useAuth.getState().clear()
}

/** WS origin (ws:// or wss://) derived from the resolved server origin.
 *  When SERVER_ORIGIN is empty (Vite dev, same-origin static deploy),
 *  fall back to the page's location so the existing relative path
 *  (`/ws`) still works through the proxy. */
function wsOrigin(): string {
  if (SERVER_ORIGIN) return SERVER_ORIGIN.replace(/^http/, 'ws')
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`
}

export function getDevModeEnabled(): boolean {
  if (typeof localStorage === 'undefined') return false
  return localStorage.getItem(DEVTOOLS_KEY) === '1'
}

export function setDevModeEnabled(enabled: boolean): void {
  if (typeof localStorage === 'undefined') return
  if (enabled) localStorage.setItem(DEVTOOLS_KEY, '1')
  else localStorage.removeItem(DEVTOOLS_KEY)
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly body?: unknown) {
    super(message)
    this.name = 'ApiError'
  }
}

function hasExplicitAuthorizationHeader(headers: HeadersInit | undefined): boolean {
  if (!headers) return false
  if (headers instanceof Headers) return headers.has('authorization')
  if (Array.isArray(headers)) return headers.some(([key]) => key.toLowerCase() === 'authorization')
  return Object.keys(headers).some((key) => key.toLowerCase() === 'authorization')
}

export async function http<T>(path: string, init?: RequestInit): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  const token = getAuthToken()
  const usedStoreToken = token !== null && !hasExplicitAuthorizationHeader(init?.headers)
  if (token) headers.authorization = `Bearer ${token}`
  const company = getActiveCompanyId()
  if (company) headers['x-company-id'] = company
  if (getDevModeEnabled()) headers['x-cumora-dev-mode'] = '1'
  const res = await fetch(`${API}${path}`, {
    headers: { ...headers, ...(init?.headers ?? {}) },
    ...init,
  })
  // Auto-clear session on 401 only when this request carried the token that is
  // STILL active; a late 401 from an older or unauthenticated request must not
  // sign out a newer session established while fetch was in flight.
  if (res.status === 401 && !path.startsWith('/auth/') && usedStoreToken && getAuthToken() === token) {
    useAuth.getState().clear()
  }
  if (!res.ok) {
    // Surface the server's actual error message — most endpoints return a
    // JSON body like `{error: "..."}` on failure. Falls back to a body text
    // snippet if it isn't JSON, then to status only as last resort.
    let detail: string | null = null
    let body: unknown
    try {
      const text = await res.text()
      if (text) {
        try {
          body = JSON.parse(text)
          const j = body as { error?: string; message?: string }
          detail = j.error ?? j.message ?? text.slice(0, 200)
        } catch { detail = text.slice(0, 200) }
      }
    } catch { /* ignore */ }
    throw new ApiError(detail ? `${detail} (${res.status})` : `${res.status} ${res.statusText}`, res.status, body)
  }
  return res.json() as Promise<T>
}

export interface ApiMessage extends Message {
  sequence: number
  /** Older reads and WS frames still carry the singular column value. */
  attachments?: readonly AttachmentDescriptor[]
  reactions?: Array<{ emoji: string; count: number; mine?: boolean; users?: string[] }>
}

/** A room's open question cards after a change: `members` counts the ones
 *  every member sees, `deciders` adds the ones only owners and admins decide,
 *  each `first` is the message id of the oldest card its count holds, and
 *  `times` say when each of its cards was asked, oldest first. */
export interface OpenAsks {
  members: number
  deciders: number
  firstMember: string | null
  firstDecider: string | null
  /** Absent from older servers. */
  memberTimes?: readonly string[]
  deciderTimes?: readonly string[]
}

export interface ApiConversation {
  id: string
  kind: 'group' | 'direct' | 'whisper' | 'email'
  title: string
  subtitle: string | null
  topic: string | null
  members: string[]
  pinned: boolean
  muted: boolean
  /** ISO timestamp when the mute auto-expires; null if muted forever or not muted. */
  mutedUntil: string | null
  tag: string | null
  pulledBy: { agentId: string; at: string; reason: string } | null
  projectId: string | null
  projectName: string | null
  projectColor: string | null
  createdAt: string
  updatedAt: string
  unreadCount: number
  /** The unread messages that @-mention the viewer (`shared/mentions.ts`). */
  unreadMentions: number
  /** The room's open question cards the viewer can act on: `ask.updated`'s
   *  `open.deciders` for owners and admins, `open.members` for everyone else. */
  openAsks: number
  /** How many of them only an approval or a rejection closes: agent requests and
   *  coding approvals. 0 for a member, who cannot decide them. Absent from older servers. */
  openRequests?: number
  /** The message id of the oldest card `openAsks` counts; null when it is 0. */
  firstOpenAsk: string | null
  /** When each card `openAsks` counts was asked, oldest first. Absent from older servers. */
  openAskTimes?: readonly string[]
  lastMessage: {
    id: string
    authorId: string
    kind: string
    body: string
    tool?: unknown
    attachment?: AttachmentDescriptor | readonly AttachmentDescriptor[] | null
    createdAt: string
  } | null
  /** An email thread's latest mail, which its mailbox row names. Null in
   *  other rooms and in a thread with no mail yet. */
  lastEmail: { authorId: string; from: string; to: string[] } | null
}

export interface ApiQuotaWindow {
  usedUsd: number
  limitUsd: number | null
  windowStart: string | null
}

export interface ApiQuotaSnapshot {
  groupId: number
  groupName: string | null
  status: string
  expiresAt: string | null
  daily: ApiQuotaWindow
  weekly: ApiQuotaWindow
  monthly: ApiQuotaWindow
}

export interface ApiQuotaResponse {
  configured: boolean
  snapshot: ApiQuotaSnapshot | null
  error?: string
}

export interface ApiProject {
  id: string
  name: string
  description: string
  color: string | null
  status: 'active' | 'archived'
  createdAt: string
  archivedAt: string | null
  conversationCount: number
}

export interface ApiParticipant {
  id: string
  kind: 'agent' | 'human'
  name: string
  role: string | null
  initial: string
  avatarBg: string
  avatarUrl?: string | null
  portraitUrl?: string | null
  avatarKind?: AvatarKind | null
  mascot?: Mascot | null
  status: Status
  statusUpdatedAt?: string
  bio: string | null
  tools: string[] | null
  systemPrompt?: string | null
  model?: string | null
  email?: string | null
  departedAt?: string | null
  computerId?: string | null
  engine?: string | null
  engineInherit?: boolean | null
  providerProfile?: string | null
  fastModel?: string | null
  nativeFastMode?: boolean
}

/** A Computer (agent host) as returned by GET /api/computers. */
export interface ApiComputer {
  id: string
  company_id: string
  owner_user_id: string | null
  name: string
  kind: ComputerKind
  available_engines: EngineId[]
  detected_engines?: DetectedEngine[]
  engines_detected_at?: string | null
  status: ComputerStatus
  last_seen_at: string | null
  paired_at: string | null
  /** Daemon version this computer is running (null for cloud / a pre-version daemon). */
  daemon_version?: string | null
  /** True = daemon runs under the --install-service supervisor; false = a
   *  manually-run foreground command; null = cloud / an old daemon that
   *  doesn't report it. Drives run-mode-specific update instructions. */
  daemon_supervised?: boolean | null
  unsandboxed_enabled?: boolean
  unsandboxed_active?: boolean
  network_enabled?: boolean
  network_active?: boolean
  coding_idle_timeout_sec?: number | null
  coding_max_runtime_sec?: number | null
  /** Newest published cumora daemon version, for the upgrade banner. */
  latest_daemon_version?: string | null
  /** True when this BYOA daemon is behind the latest version → show upgrade banner. */
  daemon_outdated?: boolean
  /** Per-engine default model settings. */
  engine_defaults?: EngineDefaultsMap
  /** The machine as its daemon last described it. The server leaves out the
   *  account, home and addresses for anyone but owners and admins (`restricted`). */
  host_info?: HostInfo | null
}

/** Universal-search response. The backend ranks results inside each bucket;
 *  the frontend renders them in this declared order (participants → rooms →
 *  groups → messages), matching the product priority. */
export interface ApiSearchResults {
  participants: Array<{
    id: string
    kind: 'agent' | 'human'
    name: string
    role: string | null
    initial: string
    avatarBg: string
    avatarUrl: string | null
    avatarKind?: AvatarKind | null
    mascot?: Mascot | null
    status: Status
    bio: string | null
  }>
  rooms: Array<{
    id: string
    kind: 'direct' | 'whisper'
    title: string
    members: string[]
    projectName: string | null
  }>
  groups: Array<{
    id: string
    kind: 'group'
    title: string
    members: string[]
    projectName: string | null
  }>
  messages: Array<{
    id: string
    conversationId: string
    conversationTitle: string
    conversationKind: 'group' | 'direct' | 'whisper'
    authorId: string
    authorName: string | null
    snippet: string
    createdAt: string
  }>
}

export interface AgentInput {
  id?: string
  name?: string
  role?: string
  systemPrompt?: string
  bio?: string
  initial?: string
  /** A new agent gets a random mascot unless one of these says otherwise. */
  avatarKind?: AvatarKind
  mascot?: Mascot
  /** per-agent big-brain model override; null clears it (use system default) */
  model?: string | null
  /** per-agent small-brain (fast) model override; null clears it */
  fastModel?: string | null
  /** Native provider speed setting, independent of either model choice. */
  nativeFastMode?: boolean
  tools?: string[]
}

export interface AgentCreateInput extends AgentInput {
  providerProfile?: string | null
  /** Stable for the lifetime of one create form so ambiguous retries replay. */
  requestId: string
  /** Initial host placement is committed atomically with the Agent row. */
  computerId?: string | null
  engine?: EngineId
  inherit?: boolean
}

export interface ApiAttachment {
  url: string
  name: string
  kind: 'img' | 'pdf' | 'file' | 'fig'
  mime?: string
  size?: number
  /** Object-storage key, present when the file lives in R2. */
  key?: string
}

/** A message in a room's file list, with the files it carries that match the asked kind. */
export interface ApiRoomFiles {
  messageId: string
  sequence: number
  authorId: string
  createdAt: string
  /** A mail's From line; its sender may have no participant. */
  from: string | null
  files: AttachmentDescriptor[]
}

export type RoomFileKind = 'all' | 'photos' | 'files'

export interface UploadCapabilities {
  mode: 'local' | 'r2'
  presignSupported: boolean
  maxBytes: number
  allowedMimes: string[]
}

interface PresignResponse {
  uploadUrl: string
  publicUrl: string
  key: string
  name: string
  mime: string
  size: number
  kind: 'img' | 'file'
}

/** A peek-view entry — either a 1-on-1 direct chat or a multi-agent
 *  group, where every member is an agent. "Whisper" is the frontend tab
 *  name; on the server these are just regular conversations the user
 *  isn't a member of (so they don't show up in /conversations, but the
 *  peek tab lets the user eavesdrop). */
export interface ApiWhisper {
  id: string
  kind: 'direct' | 'group'
  title: string
  members: string[]
  /** Convenience accessors for the 1-on-1 case — null for groups. */
  agentA: string | null
  agentB: string | null
  about: string | null
  createdAt: string
  updatedAt: string
  msgCount: number
}

export interface ApiWhisperMessage {
  id: string
  conversationId: string
  authorId: string
  kind: string
  body: string
  sequence: number
  tool?: { name: string; arg: string; status: string; detail: string; icon?: string } | null
  createdAt: string
}

export interface ApiAutonomy {
  userId: string
  agentId: string
  threshold: number
  pulled: number
  led: number
  dissolved: number
}

export type ApiAgentRunStatus = 'running' | 'completed' | 'failed' | 'skipped' | 'stalled'
export type ApiAgentEventLevel = 'debug' | 'info' | 'warn' | 'error'

export interface ApiAgentRun {
  id: string
  agentId: string
  agentName: string
  agentRole: string | null
  agentAvatarUrl: string | null
  companyId: string
  status: ApiAgentRunStatus
  stage: string | null
  summary: string | null
  error: string | null
  trigger: Record<string, unknown>
  inputMessageIds: string[]
  inboxCount: number
  toolCallCount: number
  tokenCount: number
  fingerprint: string | null
  startedAt: string
  updatedAt: string
  finishedAt: string | null
  durationMs: number
}

// ── Triage cost-effectiveness ledger ──
export type ApiTriageSource = 'cloud' | 'byoa-claude' | 'byoa-codex' | 'byoa-grok' | 'byoa-cursor' | 'byoa-opencode' | 'byoa-pi' | 'byoa-gemini' | 'byoa-qwen' | 'byoa-antigravity' | 'byoa-zcode' | 'byoa-maka' | 'byoa-omp'

export interface ApiTriageAgentRow {
  agentId: string
  agentName: string
  triageCount: number
  skipCount: number
  wakeCount: number
  triageCostUsd: number
  triageOverheadUsd: number
  turnCount: number
  avgTurnCostUsd: number
  turnCacheHitRate: number
  estimatedNetSavingsUsd: number
}

export interface ApiTriageLedgerRow {
  id: string
  agentId: string
  agentName: string
  source: ApiTriageSource
  model: string | null
  actionable: boolean
  reason: string | null
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  costUsd: number
  costEstimated: boolean
  measured: boolean
  estSavingUsd: number | null
  createdAt: string
}

export interface ApiTriageUnitPrice {
  role: 'triage' | 'turn'
  model: string
  inPer1M: number
  cachedInPer1M: number
  outPer1M: number
  estimated: boolean
}

export interface ApiTriagePriceRow {
  model: string
  inPer1M: number
  cachedInPer1M: number
  cacheWritePer1M: number
  outPer1M: number
  estimated: boolean
}

/** One row of `GET /agents/observability/wakes`. Group and direct are kept
 *  apart deliberately: a DM legitimately answers far more often, so averaging
 *  the two hides the number that matters. */
export interface ApiSilentWakeBucket {
  conversationKind: string
  runs: number
  silentRuns: number
  silentRate: number
  silentSpendUsd: number
}

export interface ApiTurnsPerMessageBucket {
  conversationKind: string
  messages: number
  turns: number
  avgTurns: number
  medianTurns: number
  hist: { turns: string; messages: number }[]
}

export interface ApiWakeEconomics {
  sinceHours: number
  buckets: ApiSilentWakeBucket[]
  /** The RATIOS are measured either way; only the dollar column is modelled. */
  costEstimated: boolean
  /** Fan-out width per human message. Room-wide: not scoped by the agentId
   *  filter, because width is a property of the room, not of one agent. */
  turnsPerMessage: ApiTurnsPerMessageBucket[]
}

export interface ApiTriageEconomics {
  sinceHours: number
  triageCount: number
  triageSkipCount: number
  triageWakeCount: number
  triageMeasuredCount: number
  triageCostUsd: number
  triageOverheadUsd: number
  triageInputTokens: number
  triageCachedInputTokens: number
  triageOutputTokens: number
  turnCount: number
  turnCostUsd: number
  avgTurnCostUsd: number
  turnCacheHitRate: number
  estimatedAvoidedUsd: number
  estimatedNetSavingsUsd: number
  costEstimated: boolean
  byoaShare: number
  unitPrices: ApiTriageUnitPrice[]
  priceTable: ApiTriagePriceRow[]
  perAgent: ApiTriageAgentRow[]
  recent: ApiTriageLedgerRow[]
}

export interface ApiAgentEvent {
  id: string
  runId: string
  agentId: string
  kind: string
  level: ApiAgentEventLevel
  title: string
  data: Record<string, unknown>
  createdAt: string
}

export interface ApiConveneSession {
  id: string
  conversation_id: string
  title: string
  flair: string | null
  started_by: string
  started_at: string
  ended_at: string | null
  state: 'live' | 'ended'
}

export interface ApiConveneTranscript {
  id: string
  sessionId: string
  authorId: string
  kind: 'text' | 'thought' | 'tool' | 'decision'
  body: string
  sequence: number
  decision: { headline: string; body: string } | null
  createdAt: string
}

export interface ApiDevtoolsCapabilities {
  enabled: boolean
  canEnable: boolean
  localDev: boolean
  productionDevMode: boolean
  role: string
}

export interface ApiAgentWorkspaceFile {
  path: string
  size: number
  lineCount: number
  updatedAt: string
}

export interface ApiAgentWorkspaceFileContent extends ApiAgentWorkspaceFile {
  body: string
}

interface MeResponse {
  user: { id: string; email: string; name: string; emailVerified: boolean; providers: string[] }
  companies: Array<{ id: string; name: string; slug: string; role: string; tier?: string }>
  activeCompanyId: string | null
  serverCapabilities: ServerCapabilities
}

export interface ServerCapabilities {
  /** Whether the server can send outbound invitation / welcome emails.
   *  Driven by EMAIL_DOMAIN being set on the server. The invite modal
   *  hides the "Email this invite" checkbox when false. */
  invitationEmail: boolean
}

export type ApiInvitationStatus = 'active' | 'revoked' | 'expired' | 'consumed'

export interface ApiInvitation {
  /** Stable identifier (= server-side token_hash). Used by the revoke
   *  endpoint. The raw token itself is ONLY returned on create — never
   *  re-exposed. */
  id: string
  email: string | null
  role: 'member' | 'admin'
  note: string | null
  maxUses: number
  useCount: number
  createdAt: string
  expiresAt: string
  revokedAt: string | null
  lastAcceptedAt: string | null
  lastAcceptedBy: string | null
  invitedBy: string
  inviterName: string | null
  status: ApiInvitationStatus
}

/** Returned exactly ONCE from the create endpoint. Embeds the freshly-minted
 *  raw token + the public accept URL — the server keeps only the hash, so
 *  the UI must surface this immediately for the user to copy / send. */
export interface ApiInvitationWithToken {
  id: string
  token: string
  url: string
  email: string | null
  role: 'member' | 'admin'
  note: string | null
  maxUses: number
  useCount: number
  createdAt: string
  expiresAt: string
  status: 'active'
  /** Present when the inviter asked the server to send the invite email
   *  on their behalf (`sendEmail: true` in the create payload). Null when
   *  they did not. The UI uses this to render "email sent" /
   *  "email failed: <reason>" feedback alongside the copy-link card. */
  emailDelivery: ApiInvitationEmailDelivery | null
}

export interface ApiInvitationEmailDelivery {
  attempted: boolean
  ok: boolean
  error: string | null
  /** Set when the server deliberately didn't try — today only
   *  'no_email_config' (EMAIL_DOMAIN unset). Distinct from `error` so
   *  the UI can show a different message. */
  skipped: 'no_email_config' | null
}

export type WorkspaceRole = 'owner' | 'admin' | 'member'

export interface ApiWorkspaceMember {
  id: string
  name: string
  email: string
  avatarUrl: string | null
  role: WorkspaceRole
  joinedAt: string
}

export type ApiInvitationPreviewStatus =
  | 'valid' | 'revoked' | 'expired' | 'consumed'
  | 'wrong_email' | 'already_member' | 'not_found'

export interface ApiInvitationPreview {
  status: ApiInvitationPreviewStatus
  invitation?: {
    role: string
    email: string | null
    note: string | null
    expiresAt: string
    createdAt: string
    inviterName: string | null
    company: { id: string; name: string; slug: string }
    multiUse: boolean
  }
}

export interface ApiInvitationAccept {
  ok: true
  alreadyMember: boolean
  company: { id: string; name: string; slug: string; role: string }
}

export type ShippingFeatureStatus =
  | 'draft' | 'contract' | 'building' | 'verifying' | 'ready'
  | 'releasing' | 'watching' | 'learned' | 'paused' | 'archived'
export type ShippingVerificationStatus = 'pending' | 'running' | 'passed' | 'failed' | 'waived'

export interface ShippingFeatureSummary {
  id: string
  title: string
  status: ShippingFeatureStatus
  priority: 'critical' | 'high' | 'medium' | 'low'
  riskLevel: 'critical' | 'high' | 'medium' | 'low'
  releaseTarget: string | null
  builderIds: string[]
  projectId: string | null
  updatedAt: string
  requiredSquares: number
  passedSquares: number
  failedSquares: number
}

export interface ShippingInvariant {
  id: string
  title: string
  description: string
  kind: 'behavior' | 'architecture' | 'data' | 'security' | 'performance' | 'ux' | 'operability'
  required: boolean
  position: number
  createdBy: string
  createdAt: string
  updatedAt: string
}

export interface ShippingVerification {
  id: string
  invariantId: string | null
  title: string
  description: string
  method: 'user_path' | 'property' | 'trace' | 'data_reconciliation' | 'design_qa' | 'security' | 'performance' | 'release_note'
  required: boolean
  status: ShippingVerificationStatus
  ownerId: string | null
  verifiedById: string | null
  builderIds: string[]
  evidence: Array<Record<string, unknown>>
  notes: string
  position: number
  dueAt: string | null
  completedAt: string | null
  createdBy: string
  createdAt: string
  updatedAt: string
}

export interface ShippingRelease {
  id: string
  environment: 'development' | 'staging' | 'canary' | 'production'
  status: 'planned' | 'approved' | 'running' | 'succeeded' | 'failed' | 'rolled_back'
  version: string | null
  commitSha: string | null
  startedBy: string | null
  approvedBy: string | null
  releaseNotes: string
  rollbackPlan: string
  knownGaps: Array<Record<string, unknown>>
  baseline: Array<Record<string, unknown>>
  smokeEvidence: Array<Record<string, unknown>>
  readbackDueAt: string | null
  readbackStatus: 'pending' | 'passed' | 'failed' | 'overdue'
  readbackEvidence: Array<Record<string, unknown>>
  startedAt: string | null
  completedAt: string | null
  rolledBackAt: string | null
  rollbackReason: string | null
  createdAt: string
  updatedAt: string
}

export interface ShippingFriction {
  id: string
  featureId: string | null
  title: string
  description: string
  source: string
  severity: 'critical' | 'high' | 'medium' | 'low'
  frequency: 'once' | 'occasional' | 'frequent' | 'constant'
  status: 'open' | 'triaged' | 'planned' | 'resolved' | 'dismissed'
  occurrenceCount: number
  lastSeenAt: string
  evidence?: Array<Record<string, unknown>>
}

export interface ShippingRegression {
  id: string
  invariantId: string | null
  sourceVerificationId: string | null
  title: string
  kind: 'automated' | 'benchmark' | 'manual_replay' | 'monitor'
  command: string | null
  expected: string
  status: 'active' | 'passing' | 'failing' | 'disabled'
  lastResult: string
  lastEvidence: Array<Record<string, unknown>>
  lastRunAt: string | null
  createdBy: string
  createdAt: string
  updatedAt: string
}

export interface ShippingFeatureDetail extends Omit<ShippingFeatureSummary, 'requiredSquares' | 'passedSquares' | 'failedSquares'> {
  problem: string
  desiredOutcome: string
  contractSummary: string
  conversationId: string | null
  documentId: string | null
  boardCardId: string | null
  createdBy: string
  updatedBy: string
  createdAt: string
  archivedAt: string | null
  invariants: ShippingInvariant[]
  verifications: ShippingVerification[]
  releases: ShippingRelease[]
  frictions: ShippingFriction[]
  regressions: ShippingRegression[]
  events: Array<{ id: string; actorId: string | null; kind: string; data: Record<string, unknown>; createdAt: string }>
}

export interface ShippingOverview {
  features: ShippingFeatureSummary[]
  friction: ShippingFriction[]
  dueReadbacks: Array<{ id: string; featureId: string; featureTitle: string; readbackDueAt: string; readbackStatus: 'pending' | 'overdue' }>
}

/** Why the server refused an agent request's approve, reject or request read. */
export type AgentChangeCode =
  | 'wrong_kind' | 'too_long' | 'not_decider' | 'not_found' | 'decided'
  | 'rejected_while_applying' | 'changed' | 'no_computer' | 'gone' | 'editor_refused'

export interface AgentChangeRefusal {
  code: AgentChangeCode
  fields: string[]
}

/** The refusal in an error's body; null when the server sent no code (a dropped connection, a proxy's error page). */
export function refusalOf(e: unknown): AgentChangeRefusal | null {
  const body = e instanceof ApiError ? (e.body as Partial<AgentChangeRefusal> | undefined) : undefined
  return body?.code ? { code: body.code, fields: body.fields ?? [] } : null
}

/** Why the server refused a secret (`POST /api/asks/:messageId/secret`). */
export type SecretCode = 'wrong_kind' | 'empty' | 'too_long' | 'not_found' | 'decided' | 'agent_left' | 'secrets_disabled'

/** Every 409 carries the card as it stands. `lost`: the card was closed
 *  before this call (answered, dismissed or decided first). An agent
 *  request's 409 also says why (`refusal`): it lost (`decided`,
 *  `rejected_while_applying`), or nothing was applied and the card is still
 *  open (`changed`, `no_computer`). */
export interface AskOutcome {
  ask: PublicAsk
  lost: boolean
  refusal?: AgentChangeRefusal | null
}

async function askAction(messageId: string, action: 'answer' | 'dismiss' | 'approve' | 'reject' | 'secret', body: unknown): Promise<AskOutcome> {
  try {
    const res = await http<{ ask: PublicAsk }>(`/asks/${encodeURIComponent(messageId)}/${action}`, {
      method: 'POST',
      body: JSON.stringify(body),
    })
    return { ask: res.ask, lost: false }
  } catch (e) {
    if (!(e instanceof ApiError) || e.status !== 409) throw e
    const { ask } = e.body as { ask: PublicAsk }
    return { ask, lost: ask.answer !== null || ask.dismissed !== null, refusal: refusalOf(e) }
  }
}

export const api = {
  health: () => http<{ ok: boolean; ts: number }>('/health'),
  me: () => http<{ id: string; name: string; kind: string }>('/me'),
  /** Full-page redirect into the provider's consent screen. Use
   *  `window.location.assign(api.authStartUrl('google'))` rather than
   *  fetch — the browser needs to do the actual navigation so the
   *  callback can land back on AUTH_DONE_URL with the session token. */
  authStartUrl: (provider: 'google' | 'github' | 'gitlab', opts?: { inviteToken?: string | null; returnUrl?: string | null }) => {
    const params = new URLSearchParams()
    if (opts?.returnUrl) params.set('return', opts.returnUrl)
    if (opts?.inviteToken) params.set('invite', opts.inviteToken)
    const qs = params.toString()
    return `${API}/auth/start/${provider}${qs ? `?${qs}` : ''}`
  },
  authLogout: () =>
    http<{ ok: boolean }>('/auth/logout', { method: 'POST' }),
  /** Permanently delete the signed-in user's account. Soft-deletes
   *  the user row + clears PII + invalidates every session + drops
   *  OAuth linkages. After this call returns 200, the local Bearer
   *  token is invalid — caller should `useAuth.clear()` immediately. */
  deleteAccount: () =>
    http<{ ok: boolean }>('/me/account', { method: 'DELETE' }),
  /** Native Sign in with Apple — POST the identity_token JWT obtained
   *  from the iOS-native ASAuthorization flow. Server verifies the JWT
   *  against Apple's JWKS, find-or-creates the user, and returns a
   *  fresh session token. */
  authAppleNative: (input: { identityToken: string; name?: string | null; inviteToken?: string | null }) =>
    http<{ token: string; user: { id: string; email: string; displayName: string }; companyId: string | null }>('/auth/apple/native', {
      method: 'POST',
      body: JSON.stringify({
        identityToken: input.identityToken,
        name: input.name ?? null,
        inviteToken: input.inviteToken ?? null,
      }),
    }),
  authMe: () =>
    http<MeResponse>('/auth/me'),
  /** sub2api-backed quota snapshot for the signed-in user. `configured`
   *  is false on deployments that don't run a sub2api gateway; `snapshot`
   *  is null when the user has no active subscription (e.g. provisioning
   *  hasn't completed yet). Both states render as "unavailable" in the
   *  Usage tab rather than as errors. */
  getQuota: () =>
    http<ApiQuotaResponse>('/me/quota'),
  listCompanies: () =>
    http<Array<{ id: string; name: string; slug: string; createdAt: string; role: string }>>('/companies'),
  listProjects: () => http<ApiProject[]>('/projects'),
  getShippingOverview: () => http<ShippingOverview>('/shipping/overview'),
  getShippingFeature: (id: string) => http<ShippingFeatureDetail>(`/shipping/features/${encodeURIComponent(id)}`),
  createShippingFeature: (input: {
    title: string; problem?: string; desiredOutcome?: string; contractSummary?: string;
    priority?: string; riskLevel?: string; releaseTarget?: string | null; builderIds?: string[];
    projectId?: string | null; conversationId?: string | null; documentId?: string | null; boardCardId?: string | null;
  }) => http<ShippingFeatureDetail>('/shipping/features', { method: 'POST', body: JSON.stringify(input) }),
  updateShippingFeature: (id: string, input: Partial<{
    title: string; problem: string; desiredOutcome: string; contractSummary: string;
    priority: string; riskLevel: string; releaseTarget: string | null; builderIds: string[];
    projectId: string | null; conversationId: string | null; documentId: string | null; boardCardId: string | null;
  }>) => http<ShippingFeatureDetail>(`/shipping/features/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }),
  transitionShippingFeature: (id: string, status: ShippingFeatureStatus) =>
    http<ShippingFeatureDetail>(`/shipping/features/${encodeURIComponent(id)}/transition`, { method: 'POST', body: JSON.stringify({ status }) }),
  createShippingInvariant: (featureId: string, input: { title: string; description?: string; kind?: string; required?: boolean }) =>
    http<ShippingFeatureDetail>(`/shipping/features/${encodeURIComponent(featureId)}/invariants`, { method: 'POST', body: JSON.stringify(input) }),
  createShippingVerification: (featureId: string, input: {
    title: string; description?: string; method?: string; required?: boolean; invariantId?: string | null;
    ownerId?: string | null; builderIds?: string[]; dueAt?: string | null;
  }) => http<ShippingFeatureDetail>(`/shipping/features/${encodeURIComponent(featureId)}/verifications`, { method: 'POST', body: JSON.stringify(input) }),
  updateShippingVerification: (featureId: string, verificationId: string, input: Record<string, unknown>) =>
    http<ShippingFeatureDetail>(`/shipping/features/${encodeURIComponent(featureId)}/verifications/${encodeURIComponent(verificationId)}`, { method: 'PATCH', body: JSON.stringify(input) }),
  createShippingRelease: (featureId: string, input: {
    environment: string; version?: string; commitSha?: string; releaseNotes?: string; rollbackPlan?: string;
    knownGaps?: Array<Record<string, unknown>>; baseline?: Array<Record<string, unknown>>; readbackDueAt?: string | null;
  }) => http<ShippingFeatureDetail>(`/shipping/features/${encodeURIComponent(featureId)}/releases`, { method: 'POST', body: JSON.stringify(input) }),
  shippingReleaseAction: (featureId: string, releaseId: string, input: { action: string; evidence?: Array<Record<string, unknown>>; reason?: string }) =>
    http<ShippingFeatureDetail>(`/shipping/features/${encodeURIComponent(featureId)}/releases/${encodeURIComponent(releaseId)}/action`, { method: 'POST', body: JSON.stringify(input) }),
  createShippingFriction: (input: Record<string, unknown>) =>
    http<{ id: string }>('/shipping/friction', { method: 'POST', body: JSON.stringify(input) }),
  updateShippingFriction: (id: string, input: Record<string, unknown>) =>
    http<{ ok: boolean }>(`/shipping/friction/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(input) }),
  createShippingRegression: (featureId: string, input: Record<string, unknown>) =>
    http<ShippingFeatureDetail>(`/shipping/features/${encodeURIComponent(featureId)}/regressions`, { method: 'POST', body: JSON.stringify(input) }),
  updateShippingRegression: (featureId: string, regressionId: string, input: Record<string, unknown>) =>
    http<ShippingFeatureDetail>(`/shipping/features/${encodeURIComponent(featureId)}/regressions/${encodeURIComponent(regressionId)}`, { method: 'PATCH', body: JSON.stringify(input) }),
  createProject: (input: { name: string; description?: string; color?: string }) =>
    http<{ id: string; name: string; description: string; color: string | null; status: string }>('/projects', {
      method: 'POST', body: JSON.stringify(input),
    }),
  updateProject: (id: string, input: { name?: string; description?: string; color?: string | null }) =>
    http<{ ok: boolean }>(`/projects/${encodeURIComponent(id)}`, {
      method: 'PUT', body: JSON.stringify(input),
    }),
  archiveProject: (id: string, archive = true) =>
    http<{ ok: boolean; status: string }>(`/projects/${encodeURIComponent(id)}/archive`, {
      method: 'POST', body: JSON.stringify({ archive }),
    }),
  attachProject: (conversationId: string, projectId: string | null) =>
    http<{ ok: boolean; projectId: string | null }>(`/conversations/${encodeURIComponent(conversationId)}/project`, {
      method: 'POST', body: JSON.stringify({ projectId }),
    }),
  createCompany: (name: string) =>
    http<{ id: string; name: string; slug: string; role: string }>('/companies', {
      method: 'POST', body: JSON.stringify({ name }),
    }),
  listWorkspaceMembers: (companyId: string) =>
    http<ApiWorkspaceMember[]>(`/companies/${encodeURIComponent(companyId)}/members`),
  updateWorkspaceMemberRole: (companyId: string, userId: string, role: 'member' | 'admin') =>
    http<{ ok: true; member: ApiWorkspaceMember }>(
      `/companies/${encodeURIComponent(companyId)}/members/${encodeURIComponent(userId)}`,
      { method: 'PATCH', body: JSON.stringify({ role }) },
    ),
  removeWorkspaceMember: (companyId: string, userId: string) =>
    http<{ ok: true }>(
      `/companies/${encodeURIComponent(companyId)}/members/${encodeURIComponent(userId)}`,
      { method: 'DELETE' },
    ),
  deleteCompany: (companyId: string, confirmation: string) =>
    http<{ ok: true; nextCompanyId: string }>(`/companies/${encodeURIComponent(companyId)}`, {
      method: 'DELETE', body: JSON.stringify({ confirmation }),
    }),
  /** Owner/admin-only: list every invitation (active + historical) for a
   *  company so the management UI can show recent activity. */
  listInvitations: (companyId: string) =>
    http<ApiInvitation[]>(`/companies/${encodeURIComponent(companyId)}/invitations`),
  /** Owner/admin-only: mint a fresh invite. Pass `email` for a single-use
   *  email-locked invite, omit (or set `multiUse: true`) for a shareable
   *  link. The returned `url` + `token` are the ONLY copy — the server
   *  stores just the hash. */
  createInvitation: (companyId: string, input: {
    email?: string | null
    role?: 'member' | 'admin'
    note?: string | null
    multiUse?: boolean
    maxUses?: number
    /** Ask the server to send the invitation email on the inviter's
     *  behalf. Ignored unless `email` is also set. Result reported back
     *  via `emailDelivery` on the response. */
    sendEmail?: boolean
  }) =>
    http<ApiInvitationWithToken>(`/companies/${encodeURIComponent(companyId)}/invitations`, {
      method: 'POST', body: JSON.stringify(input),
    }),
  /** Owner/admin-only: revoke an invitation by its id (= token hash). */
  revokeInvitation: (companyId: string, inviteId: string) =>
    http<{ ok: boolean; revoked: boolean }>(
      `/companies/${encodeURIComponent(companyId)}/invitations/${encodeURIComponent(inviteId)}`,
      { method: 'DELETE' },
    ),
  /** Public: preview an invitation by its raw token. Returns the company
   *  + inviter so the accept screen can show "<X> invited you to <Y>"
   *  before the visitor signs in. When the caller IS signed in, the status
   *  also reflects `already_member` / `wrong_email`. */
  previewInvitation: (token: string) =>
    http<ApiInvitationPreview>(`/invitations/${encodeURIComponent(token)}`),
  /** Auth required: redeem an invitation. Joins the caller to the target
   *  company + adds them as a participant + opens their DMs.
   *  Idempotent — calling twice with the same valid token returns
   *  `alreadyMember: true` on the second hit instead of incrementing
   *  use_count. */
  acceptInvitation: (token: string) =>
    http<ApiInvitationAccept>(`/invitations/${encodeURIComponent(token)}/accept`, {
      method: 'POST', body: JSON.stringify({}),
    }),
  getParticipants: () => http<ApiParticipant[]>('/participants'),

  // ─── Computers (agent hosts: Cumora Cloud + BYOA) ───
  getComputers: () => http<ApiComputer[]>('/computers'),
  /** Start pairing a BYOA computer: returns a persistent token for the daemon.
   *  No computer is created until the daemon pairs and reports the machine's
   *  real hostname, so the UI just shows the command. */
  requestPairingCode: () =>
    http<{ code: string; expiresInSeconds: number | null }>(
      '/computers', { method: 'POST', body: '{}' }),
  /** Rotate the active workspace add-computer code. This POST is deliberately
   *  never retried: if its response is lost, requestPairingCode() reads back
   *  the server's current code without rotating it again. */
  rotatePairingCode: () =>
    http<{ code: string; expiresInSeconds: null }>(
      '/computers/pairing-code/rotate', { method: 'POST' }),
  /** Revoke a paired computer (its device token + agent JWTs stop working). */
  deleteComputer: (id: string) =>
    http<{ ok: boolean }>(`/computers/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  /** Get a re-pair code to reconnect an existing computer (keeps its agents). */
  repairComputer: (id: string) =>
    http<{ code: string; expiresInSeconds: number | null }>(
      `/computers/${encodeURIComponent(id)}/repair`, { method: 'POST', body: '{}' }),
  /** Ask a paired computer to re-probe its local engine inventory + versions. */
  requestComputerEngineDetect: (id: string) =>
    http<{ ok: boolean }>(
      `/computers/${encodeURIComponent(id)}/detect`, { method: 'POST', body: '{}' }),
  /** Persist a computer-wide high-risk compatibility opt-in and signal its daemon. */
  setComputerUnsandboxedMode: (id: string, enabled: boolean) =>
    http<{ ok: boolean; delivered: boolean; supervised: boolean | null; active: boolean; online: boolean }>(
      `/computers/${encodeURIComponent(id)}/unsandboxed-mode`,
      { method: 'PUT', body: JSON.stringify({ enabled }) }),
  /** Persist a computer-wide sandboxed outbound-internet override and signal its daemon. */
  setComputerNetworkMode: (id: string, enabled: boolean) =>
    http<{ ok: boolean; delivered: boolean; supervised: boolean | null; active: boolean; online: boolean }>(
      `/computers/${encodeURIComponent(id)}/network-mode`,
      { method: 'PUT', body: JSON.stringify({ enabled }) }),
  /** Persist per-computer coding session inactivity and max-runtime timeout overrides. */
  setComputerCodingTimeouts: (id: string, timeouts: CodingTimeouts) =>
    http<{ ok: boolean; idleTimeoutSec: number | null; maxRuntimeSec: number | null }>(
      `/computers/${encodeURIComponent(id)}/coding-timeouts`,
      { method: 'PUT', body: JSON.stringify(timeouts) }),
  /** Start one update; its operation id distinguishes completion from scans. */
  updateComputerEngine: (id: string, engine: string) =>
    http<{ ok: boolean; updateId: string }>(
      `/computers/${encodeURIComponent(id)}/engine-update`,
      { method: 'POST', body: JSON.stringify({ engine }) }),
  getComputerEngineUpdate: (id: string, updateId: string) =>
    http<EngineUpdate>(`/computers/${encodeURIComponent(id)}/engine-updates/${encodeURIComponent(updateId)}`),
  /** Start a GitHub OAuth Device Flow sign-in on a paired computer. */
  startComputerGithubDeviceAuth: (id: string) =>
    http<{ ok: boolean; job: GithubAuthJob }>(
      `/computers/${encodeURIComponent(id)}/github-auth/device`,
      { method: 'POST', body: '{}' }),
  /** Deliver a one-time GitHub PAT to a paired computer for verification and local storage. */
  submitComputerGithubPat: (id: string, token: string) =>
    http<{ ok: boolean; job: GithubAuthJob }>(
      `/computers/${encodeURIComponent(id)}/github-auth/pat`,
      { method: 'POST', body: JSON.stringify({ token }) }),
  /** Disconnect the Cumora-managed GitHub account stored on a paired computer. */
  disconnectComputerGithubAuth: (id: string) =>
    http<{ ok: boolean; job: GithubAuthJob }>(
      `/computers/${encodeURIComponent(id)}/github-auth`,
      { method: 'DELETE' }),
  getComputerGithubAuthJob: (id: string, jobId: string) =>
    http<GithubAuthJob>(`/computers/${encodeURIComponent(id)}/github-auth/${encodeURIComponent(jobId)}`),
  cancelComputerGithubAuthJob: (id: string, jobId: string) =>
    http<{ ok: boolean }>(`/computers/${encodeURIComponent(id)}/github-auth/${encodeURIComponent(jobId)}`, { method: 'DELETE' }),
  /** Read per-engine default model settings for a computer. */
  getEngineDefaults: (id: string) =>
    http<{ defaults: EngineDefaultsMap }>(
      `/computers/${encodeURIComponent(id)}/engine-defaults`),
  /** Update per-engine default model settings for a computer. */
  updateEngineDefaults: (id: string, defaults: EngineDefaultsMap) =>
    http<{ ok: boolean; defaults: EngineDefaultsMap }>(
      `/computers/${encodeURIComponent(id)}/engine-defaults`,
      { method: 'PUT', body: JSON.stringify({ defaults }) }),
  /** Move an agent to a computer, choosing its engine (Cumora Cloud = managed). */
  assignAgentComputer: (
    agentId: string,
    computerId: string,
    engine?: EngineId,
    inherit?: boolean,
    model?: string | null,
    fastModel?: string | null,
    providerProfile?: string | null,
    nativeFastMode?: boolean,
  ) =>
    http<{ ok: boolean; kind: ComputerKind; engine: EngineId; inherit?: boolean }>(
      `/agents/${encodeURIComponent(agentId)}/computer`,
      { method: 'POST', body: JSON.stringify({ computerId, engine, inherit, model, fastModel, providerProfile, nativeFastMode }) }),
  createAgent: (input: AgentCreateInput) =>
    http<{
      id: string
      replayed: boolean
      kind?: ComputerKind
      engine?: EngineId
      inherit?: boolean
    }>('/agents', { method: 'POST', body: JSON.stringify(input) }),
  updateAgent: (id: string, input: AgentInput) =>
    http<{ ok: boolean }>(`/agents/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(input) }),
  /** Soft-delete: marks the agent as off-boarded. Memory + log preserved. */
  offboardAgent: (id: string) =>
    http<{ ok: boolean; departedAt: string }>(`/agents/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  rehireAgent: (id: string) =>
    http<{ ok: boolean }>(`/agents/${encodeURIComponent(id)}/rehire`, { method: 'POST' }),
  /** Draws the agent a portrait. The agent shows it only where its `avatarKind` says so. */
  generateAgentAvatar: (id: string) =>
    http<{ url: string }>(`/agents/${encodeURIComponent(id)}/avatar/generate`, { method: 'POST', body: JSON.stringify({ show: false }) }),
  getConversations: () => http<ApiConversation[]>('/conversations'),
  createGroup: (input: { title: string; members: string[]; subtitle?: string; projectId?: string | null }) =>
    http<{ id: string; members: string[]; projectId: string | null }>('/conversations', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  leaveConversation: (conversationId: string) =>
    http<{ ok: boolean; members: string[] }>(`/conversations/${encodeURIComponent(conversationId)}/leave`, {
      method: 'POST',
    }),
  openDirect: (otherId: string) =>
    http<{ id: string; created: boolean }>('/conversations/direct', {
      method: 'POST',
      body: JSON.stringify({ otherId }),
    }),
  setTopic: (conversationId: string, topic: string | null) =>
    http<{ ok: boolean; topic: string | null }>(`/conversations/${encodeURIComponent(conversationId)}/topic`, {
      method: 'POST',
      body: JSON.stringify({ topic }),
    }),
  setTitle: (conversationId: string, title: string) =>
    http<{ ok: boolean; title: string }>(`/conversations/${encodeURIComponent(conversationId)}/title`, {
      method: 'POST',
      body: JSON.stringify({ title }),
    }),
  togglePin: (conversationId: string, pinned?: boolean) =>
    http<{ ok: boolean; pinned: boolean }>(`/conversations/${encodeURIComponent(conversationId)}/pin`, {
      method: 'POST',
      body: JSON.stringify(pinned === undefined ? {} : { pinned }),
    }),
  /**
   * Mute/unmute. Pass `mute: false` to unmute; `mute: true` with an optional
   * `until` ISO string for a finite mute window (omit for "forever"). The
   * server validates `until` and rejects past timestamps.
   */
  /**
   * Register a push-notification device token. Called from src/lib/push.ts
   * after the user grants permission and Capacitor's `registration` event
   * fires with the APNs/FCM token. Idempotent server-side (upsert on
   * platform+token).
   */
  registerPushDevice: (input: {
    platform: 'ios' | 'android' | 'web'
    token: string
    appVersion?: string
    deviceModel?: string
  }) =>
    http<{ ok: boolean }>(`/push/register`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  /** Best-effort sign-out housekeeping. Soft-disables the token row so
   *  the server stops sending APNs but keeps the audit trail. */
  unregisterPushDevice: (input: { token: string }) =>
    http<{ ok: boolean }>(`/push/unregister`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  setMute: (conversationId: string, mute: boolean, until?: string | null) =>
    http<{ ok: boolean; muted: boolean; mutedUntil: string | null }>(
      `/conversations/${encodeURIComponent(conversationId)}/mute`,
      {
        method: 'POST',
        body: JSON.stringify({ mute, until: until ?? null }),
      },
    ),
  addMember: (conversationId: string, participantId: string) =>
    http<{ ok: boolean; members: string[]; alreadyIn?: boolean }>(`/conversations/${encodeURIComponent(conversationId)}/members`, {
      method: 'POST',
      body: JSON.stringify({ id: participantId }),
    }),
  getMessages: (
    conversationId: string,
    opts?: { before?: number; limit?: number },
  ) => {
    const qs = new URLSearchParams()
    if (opts?.before !== undefined) qs.set('before', String(opts.before))
    if (opts?.limit !== undefined) qs.set('limit', String(opts.limit))
    const q = qs.toString()
    return http<ApiMessage[]>(
      `/conversations/${encodeURIComponent(conversationId)}/messages${q ? `?${q}` : ''}`,
    )
  },
  /** A room's files, newest message first. Paged by message: `before` is the
   *  smallest sequence already held, and a page shorter than `limit` is the last. */
  getRoomFiles: (
    conversationId: string,
    opts: { kind: RoomFileKind; before?: number; limit?: number },
  ) => {
    const qs = new URLSearchParams({ kind: opts.kind })
    if (opts.before !== undefined) qs.set('before', String(opts.before))
    if (opts.limit !== undefined) qs.set('limit', String(opts.limit))
    return http<ApiRoomFiles[]>(`/conversations/${encodeURIComponent(conversationId)}/files?${qs}`)
  },
  /** All direct replies to a root message (i.e. messages whose quoted_message_id
   *  equals rootId). Used by the thread drawer. */
  getReplies: (conversationId: string, rootId: string) =>
    http<ApiMessage[]>(
      `/conversations/${encodeURIComponent(conversationId)}/messages/${encodeURIComponent(rootId)}/replies`,
    ),
  sendMessage: (
    conversationId: string,
    body: string,
    attachments?: readonly ApiAttachment[],
    quotedMessageId?: string | null,
    /** Optional client-supplied idempotency key (the optimistic bubble's
     *  tempId). The server persists it and returns the original message when
     *  the same send is retried. */
    clientId?: string | null,
  ) =>
    http<{ id: string; sequence: number }>(`/conversations/${encodeURIComponent(conversationId)}/messages`, {
      method: 'POST',
      body: JSON.stringify({
        body,
        attachments: attachments?.length ? attachments : undefined,
        quotedMessageId: quotedMessageId ?? undefined,
        clientId: clientId ?? undefined,
      }),
    }),
  /* ============== Polls ====================================================
   * createPoll → POST /api/polls (server creates a kind='poll' message + broadcasts).
   * castPollVote → POST /api/polls/:id/vote (replaces caller's existing picks).
   * closePoll  → POST /api/polls/:id/close (only the original author). */
  createPoll: (args: {
    conversationId: string
    question: string
    mode: 'single' | 'multi'
    options: string[]
    /** Minutes until the poll auto-closes. null / undefined ⇒ no expiration. */
    expiresInMinutes?: number | null
  }) =>
    http<{ messageId: string; sequence: number; poll: import('../types.js').PollPayload }>(
      '/polls',
      { method: 'POST', body: JSON.stringify(args) },
    ),
  castPollVote: (messageId: string, optionIds: string[]) =>
    http<{ tallies: import('../types.js').PollTally[]; poll: import('../types.js').PollPayload }>(
      `/polls/${encodeURIComponent(messageId)}/vote`,
      { method: 'POST', body: JSON.stringify({ optionIds }) },
    ),
  closePoll: (messageId: string) =>
    http<{ closed: boolean; poll: import('../types.js').PollPayload | null }>(
      `/polls/${encodeURIComponent(messageId)}/close`,
      { method: 'POST' },
    ),
  answerAsk: (messageId: string, pick: AskPick) => askAction(messageId, 'answer', pick),
  dismissAsk: (messageId: string) => askAction(messageId, 'dismiss', {}),
  /** Close a room's open cards asked no later than `through`, the time of the
   *  newest one the person saw: dismiss its questions and secret requests, and
   *  reject the requests the caller may decide. `failed` counts those left open. */
  closeAsks: (conversationId: string, through: string) =>
    http<{ open: OpenAsks; failed: number }>(`/conversations/${encodeURIComponent(conversationId)}/asks/close`, {
      method: 'POST',
      body: JSON.stringify({ through }),
    }),
  /** The style lines an agent request changes, for an owner or admin. */
  requestStyle: (messageId: string) => http<AgentRequestStyle>(`/asks/${encodeURIComponent(messageId)}/request`),
  approveAsk: (messageId: string) => askAction(messageId, 'approve', {}),
  rejectAsk: (messageId: string, reason: string) => askAction(messageId, 'reject', { reason }),
  sendSecret: (messageId: string, value: string) => askAction(messageId, 'secret', { value }),
  /** Send a brand-new email thread. Recipients are addresses or
   *  in-tenant participant ids; the server resolves either. `attachments`
   *  references files already uploaded via `api.uploadFile` (the same
   *  upload path chat attachments use) — we hand over the storage key so
   *  Resend can fetch the URL server-side. Returns the resulting
   *  messages.id + the thread's conversations.id so the caller can
   *  navigate to it on success. */
  sendEmail: (args: {
    to: string[]
    cc?: string[]
    subject: string
    body: string
    attachments?: Array<{ key: string; filename: string; mimeType: string; sizeBytes: number }>
  }) =>
    http<{ messageId: string; conversationId: string; transportStatus: string; mock?: boolean; error?: string | null }>(
      '/email/send',
      { method: 'POST', body: JSON.stringify(args) },
    ),
  /** The address the viewer's mail leaves from in the active workspace,
   *  where outside mail reaches them too. Null when the server has no mail
   *  domain. */
  emailAddress: () => http<{ address: string | null }>('/email/address'),
  /** An email's original HTML, sanitized by the server. Null when the mail
   *  had no HTML part. */
  fetchEmailHtml: async (messageId: string): Promise<string | null> => {
    const headers: Record<string, string> = {}
    const token = getAuthToken()
    if (token) headers.authorization = `Bearer ${token}`
    const company = getActiveCompanyId()
    if (company) headers['x-company-id'] = company
    if (getDevModeEnabled()) headers['x-cumora-dev-mode'] = '1'
    const res = await fetch(`${API}/email/${encodeURIComponent(messageId)}/html`, { headers })
    if (res.status === 204) return null
    if (!res.ok) throw new ApiError(`${res.status} ${res.statusText}`, res.status)
    return res.text()
  },
  /** Fetch upload-system capabilities. Cached on the client so repeat
   *  uploads in the same session don't re-probe the server. */
  uploadCapabilities: (() => {
    let cache: Promise<UploadCapabilities> | null = null
    return (): Promise<UploadCapabilities> => {
      // Cache the SUCCESSFUL probe only. If the request rejects (network
      // blip at boot, a transient 502, offline-then-online), drop the
      // cached promise so the next upload re-probes — otherwise a single
      // early failure poisons the cache and every subsequent image select
      // instantly throws "Failed to fetch" without ever hitting the wire,
      // until a full page reload.
      if (!cache) {
        cache = http<UploadCapabilities>('/uploads/capabilities').catch((err) => {
          cache = null
          throw err
        })
      }
      return cache
    }
  })(),
  /**
   * Upload a file using the best available path:
   *   - R2 mode → presign + direct browser PUT to R2 (no base64 round-trip,
   *               no server CPU spent decoding, big files work fine)
   *   - local   → POST /uploads with base64 body (only practical option
   *               when there's no presigned-PUT endpoint)
   *
   * Returns an ApiAttachment ready to drop into `sendMessage`.
   */
  uploadFile: async (file: File): Promise<ApiAttachment> => {
    const caps = await api.uploadCapabilities()
    if (caps.maxBytes && file.size > caps.maxBytes) {
      throw new Error(`file too large: ${Math.round(file.size / 1024 / 1024)}MB (max ${Math.round(caps.maxBytes / 1024 / 1024)}MB)`)
    }
    const mime = file.type || 'application/octet-stream'
    if (caps.allowedMimes.length && !caps.allowedMimes.includes(mime)) {
      throw new Error(`file type not allowed: ${mime}`)
    }

    if (caps.presignSupported) {
      // Step 1 — ask the server for a presigned PUT URL.
      const signed = await http<PresignResponse>('/uploads/presign', {
        method: 'POST',
        body: JSON.stringify({ name: file.name, mime, size: file.size }),
      })
      // Step 2 — PUT the raw bytes directly to R2. No auth header; the
      // presigned URL carries everything the bucket needs.
      const r = await fetch(signed.uploadUrl, {
        method: 'PUT',
        headers: { 'Content-Type': mime },
        body: file,
      })
      if (!r.ok) {
        const text = await r.text().catch(() => '')
        throw new Error(`R2 PUT failed: ${r.status} ${text.slice(0, 200)}`)
      }
      return {
        url: signed.publicUrl,
        key: signed.key,
        name: signed.name,
        mime: signed.mime,
        size: signed.size,
        kind: signed.kind === 'img' ? 'img' : 'file',
      }
    }

    // Local-storage fallback — base64 through the server.
    const buf = await file.arrayBuffer()
    const bytes = new Uint8Array(buf)
    let binary = ''
    const chunk = 0x8000
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunk))
    }
    const dataBase64 = btoa(binary)
    return http<ApiAttachment>('/uploads', {
      method: 'POST',
      body: JSON.stringify({ name: file.name, mime, dataBase64 }),
    })
  },
  refreshUploadUrl: (input: string | { url?: string; key?: string }) =>
    http<{ key: string; url: string }>('/uploads/refresh-url', {
      method: 'POST',
      body: JSON.stringify(typeof input === 'string' ? { url: input } : input),
    }),
  markRead: (conversationId: string) =>
    http<{ ok: boolean }>(`/conversations/${encodeURIComponent(conversationId)}/read`, {
      method: 'POST',
      body: JSON.stringify({}),
    }),
  /** Broadcast a typing indicator into a conversation. Callers should
   *  throttle to roughly one POST every few seconds while typing
   *  continues, then send a final `done:true` when the composer goes
   *  idle, blurs, or sends. */
  emitTyping: (conversationId: string, done: boolean) =>
    http<{ ok: boolean }>(`/conversations/${encodeURIComponent(conversationId)}/typing`, {
      method: 'POST',
      body: JSON.stringify({ done }),
    }),
  toggleReaction: (messageId: string, emoji: string) =>
    http<{ reactions: Array<{ emoji: string; count: number; mine?: boolean; users?: string[] }> }>(
      `/messages/${encodeURIComponent(messageId)}/reactions`,
      { method: 'POST', body: JSON.stringify({ emoji }) },
    ),
  /** "Whispers" is a frontend tab name — on the server these are just
   *  agent-to-agent direct conversations the user can peek at. */
  getWhispers: () => http<ApiWhisper[]>('/peek/agent-chats'),
  getWhisperMessages: (id: string) =>
    http<ApiWhisperMessage[]>(`/peek/agent-chats/${encodeURIComponent(id)}/messages`),
  startConvene: (conversationId: string, topic: string) =>
    http<ApiConveneSession>(`/conversations/${encodeURIComponent(conversationId)}/convene`, {
      method: 'POST',
      body: JSON.stringify({ topic }),
    }),
  getActiveConvene: (conversationId: string) =>
    http<ApiConveneSession | null>(`/conversations/${encodeURIComponent(conversationId)}/convene`),
  getConveneTranscript: (sessionId: string) =>
    http<ApiConveneTranscript[]>(`/convene/${encodeURIComponent(sessionId)}/transcript`),
  /** Browser sign-in providers this deployment has credentials for. Used to
   *  avoid rendering a button that can only 503. */
  authProviders: () => http<{ providers: string[] }>('/auth/providers'),
  getPreferences: () => http<Record<string, unknown>>('/me/preferences'),
  putPreferences: (prefs: Record<string, unknown>) =>
    http<{ ok: boolean }>('/me/preferences', { method: 'PUT', body: JSON.stringify(prefs) }),
  getAllAutonomy: () => http<ApiAutonomy[]>('/agents/autonomy'),
  putAutonomy: (agentId: string, threshold: number) =>
    http<{ ok: boolean; threshold: number }>(`/agents/${encodeURIComponent(agentId)}/autonomy`, {
      method: 'PUT',
      body: JSON.stringify({ threshold }),
    }),
  getAgentRuns: (filters?: { agentId?: string | null; status?: ApiAgentRunStatus | 'all'; limit?: number }) => {
    const q = new URLSearchParams()
    if (filters?.agentId) q.set('agentId', filters.agentId)
    if (filters?.status && filters.status !== 'all') q.set('status', filters.status)
    if (filters?.limit) q.set('limit', String(filters.limit))
    const suffix = q.toString() ? `?${q.toString()}` : ''
    return http<ApiAgentRun[]>(`/agents/observability/runs${suffix}`)
  },
  getAgentRunEvents: (runId: string) =>
    http<ApiAgentEvent[]>(`/agents/observability/runs/${encodeURIComponent(runId)}/events`),
  getTriageEconomics: (filters?: { agentId?: string | null; sinceHours?: number }) => {
    const q = new URLSearchParams()
    if (filters?.agentId) q.set('agentId', filters.agentId)
    if (filters?.sinceHours) q.set('sinceHours', String(filters.sinceHours))
    const suffix = q.toString() ? `?${q.toString()}` : ''
    return http<ApiTriageEconomics>(`/agents/observability/triage${suffix}`)
  },
  getWakeEconomics: (filters?: { agentId?: string | null; sinceHours?: number }) => {
    const q = new URLSearchParams()
    if (filters?.agentId) q.set('agentId', filters.agentId)
    if (filters?.sinceHours) q.set('sinceHours', String(filters.sinceHours))
    const suffix = q.toString() ? `?${q.toString()}` : ''
    return http<ApiWakeEconomics>(`/agents/observability/wakes${suffix}`)
  },
  getDevtoolsCapabilities: () => http<ApiDevtoolsCapabilities>('/devtools/capabilities'),
  listAgentWorkspace: (agentId: string) =>
    http<ApiAgentWorkspaceFile[]>(`/devtools/agent-workspace?agentId=${encodeURIComponent(agentId)}`),
  readAgentWorkspaceFile: (agentId: string, path: string) =>
    http<ApiAgentWorkspaceFileContent>(
      `/devtools/agent-workspace/file?agentId=${encodeURIComponent(agentId)}&path=${encodeURIComponent(path)}`,
    ),
  search: (q: string, signal?: AbortSignal) =>
    http<ApiSearchResults>(`/search?q=${encodeURIComponent(q)}`, { signal }),

  /* ============== Kanban boards ============== */
  listBoards: () => http<BoardSummary[]>('/boards'),
  getBoard: (id: string) => http<BoardSnapshot>(`/boards/${encodeURIComponent(id)}`),
  getBoardCard: (id: string) => http<BoardCardLookup>(`/cards/${encodeURIComponent(id)}`),
  createBoard: (input: { title: string; description?: string; requestId?: string }) =>
    http<{ id: string; replayed: boolean }>('/boards', { method: 'POST', body: JSON.stringify(input) }),
  updateBoard: (id: string, input: { title?: string; description?: string }) =>
    http<{ ok: boolean }>(`/boards/${encodeURIComponent(id)}`, {
      method: 'PATCH', body: JSON.stringify(input),
    }),
  deleteBoard: (id: string) =>
    http<{ ok: boolean }>(`/boards/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  addBoardColumn: (boardId: string, title: string) =>
    http<{ id: string; position: number }>(
      `/boards/${encodeURIComponent(boardId)}/columns`,
      { method: 'POST', body: JSON.stringify({ title }) },
    ),
  updateBoardColumn: (boardId: string, columnId: string, input: { title?: string; position?: number; kind?: 'todo' | 'doing' | 'done' | null }) =>
    http<{ ok: boolean }>(
      `/boards/${encodeURIComponent(boardId)}/columns/${encodeURIComponent(columnId)}`,
      { method: 'PATCH', body: JSON.stringify(input) },
    ),
  deleteBoardColumn: (boardId: string, columnId: string) =>
    http<{ ok: boolean }>(
      `/boards/${encodeURIComponent(boardId)}/columns/${encodeURIComponent(columnId)}`,
      { method: 'DELETE' },
    ),
  createCard: (boardId: string, input: {
    columnId: string; title: string; description?: string; assigneeId?: string | null; dueOn?: string | null
  }) =>
    http<{ id: string; position: number; mentions: string[] }>(
      `/boards/${encodeURIComponent(boardId)}/cards`,
      { method: 'POST', body: JSON.stringify(input) },
    ),
  updateCard: (boardId: string, cardId: string, input: {
    title?: string; description?: string; position?: number
    columnId?: string; assigneeId?: string | null; dueOn?: string | null
  }) =>
    http<{ ok: boolean; mentions?: string[] }>(
      `/boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}`,
      { method: 'PATCH', body: JSON.stringify(input) },
    ),
  deleteCard: (boardId: string, cardId: string) =>
    http<{ ok: boolean }>(
      `/boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}`,
      { method: 'DELETE' },
    ),
  listCardComments: (boardId: string, cardId: string) =>
    http<BoardCardComment[]>(
      `/boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}/comments`,
    ),
  addCardComment: (boardId: string, cardId: string, body: string) =>
    http<{ id: string; mentions: string[] }>(
      `/boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}/comments`,
      { method: 'POST', body: JSON.stringify({ body }) },
    ),
  deleteCardComment: (boardId: string, cardId: string, commentId: string) =>
    http<{ ok: boolean }>(
      `/boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}/comments/${encodeURIComponent(commentId)}`,
      { method: 'DELETE' },
    ),

  /* ============== Calendar ==============
   * Shared schedule used by both humans and agents. Events are scoped to the
   * active company; the server-side scheduler fires agent_task events at
   * their start time (+ recurrence) by posting a typed Calendar system dispatch
   * into the target conversation. */
  listCalendarEvents: (range?: { from?: string; to?: string }) => {
    const params = new URLSearchParams()
    if (range?.from) params.set('from', range.from)
    if (range?.to) params.set('to', range.to)
    const qs = params.toString()
    return http<{ events: CalendarEvent[] }>(`/calendar/events${qs ? `?${qs}` : ''}`)
  },
  getCalendarEvent: (id: string) =>
    http<{ event: CalendarEvent }>(`/calendar/events/${encodeURIComponent(id)}`),
  createCalendarEvent: (input: CalendarEventInput) =>
    http<{ event: CalendarEvent; replayed: boolean }>('/calendar/events', {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  updateCalendarEvent: (id: string, patch: Partial<CalendarEventInput> & { status?: CalendarEventStatus }) =>
    http<{ event: CalendarEvent }>(`/calendar/events/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  deleteCalendarEvent: (id: string) =>
    http<{ ok: boolean }>(`/calendar/events/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  runCalendarEventNow: (id: string) =>
    http<{ status: string; messageId?: string; conversationId?: string; error?: string }>(
      `/calendar/events/${encodeURIComponent(id)}/run-now`,
      { method: 'POST' },
    ),
  listCalendarDispatches: (id: string) =>
    http<{ dispatches: CalendarDispatch[] }>(
      `/calendar/events/${encodeURIComponent(id)}/dispatches`,
    ),
  /* ============== Collaborative documents (CRDT) ============== */
  listDocuments: () =>
    http<{ documents: ApiDocument[] }>('/documents'),
  createDocument: (input: { title?: string; conversationId?: string | null; requestId?: string } = {}) =>
    http<ApiDocument>('/documents', { method: 'POST', body: JSON.stringify(input) }),
  getDocument: (id: string) =>
    http<ApiDocument>(`/documents/${encodeURIComponent(id)}`),
  renameDocument: (id: string, title: string) =>
    http<{ ok: boolean; title: string }>(`/documents/${encodeURIComponent(id)}`, {
      method: 'PUT', body: JSON.stringify({ title }),
    }),
  deleteDocument: (id: string) =>
    http<{ ok: boolean }>(`/documents/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  /* ============== Coding Machines ============== */
  listCodingSessions: (conversationId: string) =>
    http<{ sessions: CodingSession[] }>(`/conversations/${encodeURIComponent(conversationId)}/coding`),
  getCodingSession: (sessionId: string) =>
    http<ApiCodingSessionDetail>(`/coding/sessions/${encodeURIComponent(sessionId)}`),
  setCodingTrust: (sessionId: string, enabled: boolean) =>
    http<{ enabled: boolean }>(`/coding/sessions/${encodeURIComponent(sessionId)}/trust`, {
      method: 'PUT', body: JSON.stringify({ enabled }),
    }),
  stopCodingSession: (sessionId: string) =>
    http<{ id: string; workId?: string; mode: CodingStopMode; status: string; delivered: boolean }>(
      `/coding/sessions/${encodeURIComponent(sessionId)}/stop`, { method: 'POST', body: '{}' }),
  killCodingSession: (sessionId: string) =>
    http<{ id: string; workId: string; mode: 'force'; status: string; delivered: boolean }>(
      `/coding/sessions/${encodeURIComponent(sessionId)}/kill`,
      { method: 'POST', body: JSON.stringify({ confirm: true }) }),
  cancelQueuedCodingWork: (sessionId: string) =>
    http<{ id: string; workId: string; cancelledKind: string; endReason: 'cancelled' }>(
      `/coding/sessions/${encodeURIComponent(sessionId)}/queued/cancel`, { method: 'POST', body: '{}' }),
  retryCodingSession: (sessionId: string) =>
    http<{ id: string; workId: string; operationKind: string; retriedFrom: 'queued' | 'failed' }>(
      `/coding/sessions/${encodeURIComponent(sessionId)}/retry`, { method: 'POST', body: '{}' }),
  cancelCodingSession: (sessionId: string) =>
    http<{ ok: boolean }>(`/coding/sessions/${encodeURIComponent(sessionId)}/cancel`, {
      method: 'POST',
    }),
}

export interface ApiCodingPublishRequest {
  id: string
  messageId: string | null
  action: CodingPublishAction
  state: 'pending' | 'queued' | 'running' | 'completed' | 'rejected' | 'failed' | 'stale'
  headSha: string
}

export interface ApiCodingSessionDetail extends CodingSession {
  trusted: boolean
  requests: ApiCodingPublishRequest[]
  activeWork?: CodingWorkSummary | null
  lastWork?: CodingWorkSummary | null
  canRetry?: boolean
}

export interface ApiDocument {
  id: string
  title: string
  createdBy: string
  conversationId: string | null
  createdAt: string
  updatedAt: string
}

/** Body shape for create/update calendar event. The server validates each
 *  field independently so partial updates work. */
export interface CalendarEventInput {
  title: string
  kind?: CalendarEventKind
  description?: string | null
  assigneeId?: string | null
  targetConversationId?: string | null
  agentPrompt?: string | null
  startAt: string
  endAt?: string | null
  allDay?: boolean
  recurrence?: RecurrenceRule | null
  status?: CalendarEventStatus
  reminderMinutesBefore?: number | null
  reminderChannel?: CalendarReminderChannel | null
  /** Privacy flag. When true, only the creator + assignee see the row
   *  (and the workspace owner, if the row involves an agent). Default
   *  false = same shared-workspace behavior as before. */
  isPrivate?: boolean
  /** Stable across retries after an ambiguous network failure. */
  requestId?: string
}

/* ============== WebSocket bridge ============== */

export type WsEvent =
  | { type: 'hello'; instanceId: string; ts: number }
  | { type: 'message.new'; conversationId: string; message: ApiMessage }
  | { type: 'whisper.message'; companyId: string; whisper: ApiWhisper; message: ApiWhisperMessage }
  | { type: 'message.delta'; conversationId: string; messageId: string; authorId: string; delta: string; sequence: number; done: boolean }
  | { type: 'typing'; conversationId: string; agentId: string; done: boolean }
  | { type: 'participants.status'; participantId: string; status: Status; tool?: ToolKind | null; statusUpdatedAt?: string }
  | { type: 'participants.avatar'; participantId: string; avatarUrl: string | null; portraitUrl?: string | null; avatarKind?: AvatarKind; mascot?: Mascot | null }
  | { type: 'computers.status'; computerId: string; status: ComputerStatus }
  | { type: 'participants.added'; companyId?: string; participant: {
      id: string; kind: 'human' | 'agent'; name: string; role: string | null;
      initial: string; avatarBg: string; avatarUrl: string | null; portraitUrl?: string | null;
      avatarKind?: AvatarKind | null; mascot?: Mascot | null;
      status: Status; statusUpdatedAt: string | null;
    } }
  | { type: 'participants.roster_changed'; companyId: string; kind: 'departed' | 'rehired'; participantId: string }
  | { type: 'message.reactions'; conversationId: string; messageId: string; reactions: Array<{ emoji: string; count: number; mine?: boolean; users?: string[] }> }
  | { type: 'group.pulled'; conversationId: string; pulledById: string }
  | { type: 'conversation.updated'; conversationId: string; patch: { topic?: string | null; title?: string } }
  | { type: 'convene'; sessionId: string; conversationId: string; kind: 'started' | 'transcript' | 'ended' | 'tile'; data?: unknown }
  | { type: 'board.changed'; kind:
        | 'board.created' | 'board.updated' | 'board.deleted'
        | 'column.created' | 'column.updated' | 'column.deleted'
        | 'card.created' | 'card.updated' | 'card.moved' | 'card.deleted'
        | 'comment.created' | 'comment.deleted'
      boardId: string; cardId?: string; columnId?: string; commentId?: string
      mentions?: string[]; actorId?: string }
  | { type: 'doc.sync'; documentId: string; stateB64: string; originId: string }
  | { type: 'doc.update'; documentId: string; updateB64: string; originId: string }
  | { type: 'doc.awareness'; documentId: string; updateB64: string; originId: string }
  | { type: 'doc.error'; documentId?: string; error: string }
  | { type: 'doc.changed'; kind: 'document.created' | 'document.updated' | 'document.deleted'; documentId: string; actorId?: string }
  | { type: 'doc.mention'; documentId: string; documentTitle: string; mentionerId: string; mentionerName: string; mentionedIds: string[] }
  | {
      type: 'calendar.reminder'
      eventId: string
      title: string
      occurrenceAt: string
      leadMinutes: number
      /** Server limits this to humans only; renderer further filters by
       *  meId === one-of(recipientUserIds) before showing the toast. */
      recipientUserIds: string[]
      kind: CalendarEventKind
      assigneeId: string | null
    }
  | {
      /** A calendar row was created / updated / deleted, or the dispatcher
       *  advanced its last_fired_at. Payload is thin — clients refetch the
       *  affected row (or drop it on delete) rather than diffing inline.
       *  Mirrors the `doc.changed` shape. */
      type: 'calendar.changed'
      kind: 'event.created' | 'event.updated' | 'event.deleted' | 'event.dispatched'
      eventId: string
      actorId: string | null
    }
  | {
      type: 'poll.updated'
      conversationId: string
      messageId: string
      poll: import('../types.js').PollPayload
      tallies: import('../types.js').PollTally[]
      actorId: string | null
    }
  | {
      type: 'ask.updated'
      conversationId: string
      messageId: string
      ask: PublicAsk
      open: OpenAsks
    }
  | {
      type: 'coding.updated'
      conversationId: string
      sessionId: string
    }
  | {
      type: 'workspace.membership'
      kind: 'role_changed' | 'removed' | 'workspace_deleted'
      companyId: string
      recipientUserIds: string[]
      actorId: string
      userId?: string
      role?: 'admin' | 'member'
    }

type Listener = (e: WsEvent) => void

class WsClient {
  private ws: WebSocket | null = null
  private listeners = new Set<Listener>()
  private reconnectDelay = 500
  private intentionalClose = false
  /** In-flight `connect()` de-dupe. The `this.ws` guard below cannot catch a
   *  second caller: `this.ws` is not assigned until AFTER the ticket fetch
   *  awaits, and boot fires five connects in the same tick
   *  (bootMessagesStream / bootParticipants / bootConversations /
   *  bootWhispers / bootComputers, each behind its own module-local `wsBound`
   *  flag, so none of them suppresses another). Every socket they opened fanned
   *  into this same `listeners` set, and since `message.delta` is applied by
   *  ACCUMULATING onto the body, the streaming bubble rendered each chunk five
   *  times while an agent typed. Concurrent callers ride the first attempt; the
   *  memo clears once it settles, so a later connect still gets a fresh socket. */
  private connecting: Promise<void> | null = null

  connect(): Promise<void> {
    const existing = this.connecting
    if (existing) return existing
    const p = this.connectImpl().finally(() => { this.connecting = null })
    this.connecting = p
    return p
  }

  private async connectImpl() {
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) return
    const token = getAuthToken()
    if (!token) return  // not signed in → don't even try
    // Fetch a SHORT-LIVED one-shot ticket so we never put the actual
    // session token on the WS URL (which would land in proxy access logs
    // / referrer headers). The ticket is consumed atomically server-side.
    let ticket: string
    try {
      const r = await fetch(`${API}/auth/ws-ticket`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      })
      if (!r.ok) {
        // Schedule a retry — auth might be in flight, server bouncing, etc.
        this.scheduleReconnect()
        return
      }
      const j = await r.json() as { ticket: string }
      ticket = j.ticket
    } catch {
      this.scheduleReconnect()
      return
    }
    const url = `${wsOrigin()}/ws?t=${encodeURIComponent(ticket)}`
    const sock = new WebSocket(url)
    this.ws = sock
    sock.onopen = () => { this.reconnectDelay = 500 }
    sock.onmessage = (ev) => {
      try {
        const data = JSON.parse(ev.data) as WsEvent
        this.listeners.forEach((l) => { l(data) })
      } catch { /* ignore */ }
    }
    sock.onclose = () => {
      // Only the socket that is still CURRENT may clear the field. `reconnect()`
      // closes the old socket and opens its replacement immediately, but the
      // close event lands a tick later — nulling `this.ws` then would orphan a
      // LIVE socket (`isOpen()`/`send()` start reporting closed while typing
      // frames are silently dropped) and schedule a second one on top of it,
      // putting us back to two sockets sharing one listener set.
      if (this.ws !== sock) return
      this.ws = null
      if (!this.intentionalClose) this.scheduleReconnect()
    }
    sock.onerror = () => { /* onclose follows */ }
  }

  private scheduleReconnect() {
    const d = this.reconnectDelay
    this.reconnectDelay = Math.min(this.reconnectDelay * 2, 8000)
    setTimeout(() => { void this.connect() }, d)
  }

  on(l: Listener): () => void {
    this.listeners.add(l)
    return () => this.listeners.delete(l)
  }

  /** Send a JSON frame upstream. Drops silently if the socket isn't open —
   *  callers should re-emit on `hello` reconnect rather than queuing. */
  send(payload: unknown): boolean {
    const sock = this.ws
    if (!sock || sock.readyState !== WebSocket.OPEN) return false
    try { sock.send(JSON.stringify(payload)); return true } catch { return false }
  }

  isOpen(): boolean {
    return !!this.ws && this.ws.readyState === WebSocket.OPEN
  }

  close() {
    this.intentionalClose = true
    this.ws?.close()
  }

  /** Force a fresh ticket fetch + reconnect. Used when the auth context
   *  changes (login, logout, company switch) so the socket re-handshakes
   *  with the new identity instead of staying on the old session. */
  reconnect() {
    this.intentionalClose = true
    this.ws?.close()
    this.ws = null
    this.intentionalClose = false
    this.reconnectDelay = 500
    void this.connect()
  }
}

export const ws = new WsClient()
