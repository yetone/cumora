import type {
  ShippingFeatureStatus, ShippingFriction, ShippingInvariant, ShippingRegression, ShippingRelease, ShippingVerification,
  ShippingVerificationStatus,
} from '@/api/client'
import type { MessageKey } from '@/lib/i18n'

export type SectionKey = 'contract' | 'invariants' | 'squares' | 'releases' | 'learn'
export type Tone = 'ok' | 'bad' | 'warn' | 'run' | 'mute'
export type Level = 'critical' | 'high' | 'medium' | 'low'
export type ReleaseAction = 'approve' | 'start' | 'succeed' | 'fail' | 'readback_pass' | 'readback_fail' | 'rollback'

export const LEVELS: Level[] = ['critical', 'high', 'medium', 'low']

export function sectionFor(status: ShippingFeatureStatus): SectionKey {
  switch (status) {
    case 'verifying': return 'squares'
    case 'ready':
    case 'releasing':
    case 'watching': return 'releases'
    case 'learned': return 'learn'
    default: return 'contract'
  }
}

export function nextStatus(status: ShippingFeatureStatus): ShippingFeatureStatus | null {
  switch (status) {
    case 'draft': return 'contract'
    case 'contract': return 'building'
    case 'building': return 'verifying'
    case 'verifying': return 'ready'
    case 'watching': return 'learned'
    case 'learned': return 'building'
    default: return null
  }
}

export function detailState(input: {
  id: string | null
  loaded: boolean
  loadingId: string | null
  error: string | null
}): 'feature' | 'pick' | 'opening' | 'failed' {
  if (input.loaded) return 'feature'
  if (!input.id) return 'pick'
  if (input.loadingId !== input.id && input.error) return 'failed'
  return 'opening'
}

export function releaseActions(r: ShippingRelease): ReleaseAction[] {
  if (r.status === 'planned') return ['approve']
  if (r.status === 'approved') return ['start']
  if (r.status === 'running') return ['succeed', 'fail']
  if (r.status !== 'succeeded') return []
  if (r.environment === 'production' && (r.readbackStatus === 'pending' || r.readbackStatus === 'overdue')) return ['readback_pass', 'readback_fail', 'rollback']
  return ['rollback']
}

export function needsText(a: ReleaseAction): boolean {
  return a !== 'approve' && a !== 'start'
}

export function actionInput(action: ReleaseAction, text: string): { action: string; evidence?: Array<Record<string, unknown>>; reason?: string } {
  if (action === 'rollback') return { action, reason: text }
  if (!needsText(action)) return { action }
  return { action, evidence: [{ note: text, capturedAt: new Date().toISOString() }] }
}

export function featureTone(f: { status: ShippingFeatureStatus; failedSquares: number }): Tone {
  if (f.failedSquares > 0) return 'bad'
  if (f.status === 'learned') return 'ok'
  if (f.status === 'paused' || f.status === 'archived') return 'mute'
  return 'run'
}

export const SQUARE_TONE: Record<ShippingVerificationStatus, Tone> = { pending: 'mute', running: 'run', passed: 'ok', failed: 'bad', waived: 'warn' }
export const RELEASE_TONE: Record<ShippingRelease['status'], Tone> = { planned: 'mute', approved: 'run', running: 'run', succeeded: 'ok', failed: 'bad', rolled_back: 'warn' }
export const READBACK_TONE: Record<ShippingRelease['readbackStatus'], Tone> = { pending: 'warn', passed: 'ok', failed: 'bad', overdue: 'bad' }
export const REGRESSION_TONE: Record<ShippingRegression['status'], Tone> = { active: 'run', passing: 'ok', failing: 'bad', disabled: 'mute' }

export function frictionTone(f: ShippingFriction): Tone {
  if (f.status === 'resolved') return 'ok'
  if (f.status === 'dismissed') return 'mute'
  return f.severity === 'critical' || f.severity === 'high' ? 'bad' : 'warn'
}

export const FEATURE_STATUS: Record<ShippingFeatureStatus, MessageKey> = {
  draft: 'ship.status.draft',
  contract: 'ship.status.contract',
  building: 'ship.status.building',
  verifying: 'ship.status.verifying',
  ready: 'ship.status.ready',
  releasing: 'ship.status.releasing',
  watching: 'ship.status.watching',
  learned: 'ship.status.learned',
  paused: 'ship.status.paused',
  archived: 'ship.status.archived',
}

export const LEVEL: Record<Level, MessageKey> = {
  critical: 'ship.level.critical', high: 'ship.level.high', medium: 'ship.level.medium', low: 'ship.level.low',
}

export const INVARIANT_KIND: Record<ShippingInvariant['kind'], MessageKey> = {
  behavior: 'ship.kind.behavior',
  architecture: 'ship.kind.architecture',
  data: 'ship.kind.data',
  security: 'ship.kind.security',
  performance: 'ship.kind.performance',
  ux: 'ship.kind.ux',
  operability: 'ship.kind.operability',
}

export const METHOD: Record<ShippingVerification['method'], MessageKey> = {
  user_path: 'ship.method.user_path',
  property: 'ship.method.property',
  trace: 'ship.method.trace',
  data_reconciliation: 'ship.method.data_reconciliation',
  design_qa: 'ship.method.design_qa',
  security: 'ship.method.security',
  performance: 'ship.method.performance',
  release_note: 'ship.method.release_note',
}

export const SQUARE_STATUS: Record<ShippingVerificationStatus, MessageKey> = {
  pending: 'ship.square.pending', running: 'ship.square.running', passed: 'ship.square.passed', failed: 'ship.square.failed', waived: 'ship.square.waived',
}

export const ENVIRONMENT: Record<ShippingRelease['environment'], MessageKey> = {
  development: 'ship.env.development', staging: 'ship.env.staging', canary: 'ship.env.canary', production: 'ship.env.production',
}

export const RELEASE_STATUS: Record<ShippingRelease['status'], MessageKey> = {
  planned: 'ship.release.planned',
  approved: 'ship.release.approved',
  running: 'ship.release.running',
  succeeded: 'ship.release.succeeded',
  failed: 'ship.release.failed',
  rolled_back: 'ship.release.rolled_back',
}

export const READBACK: Record<ShippingRelease['readbackStatus'], MessageKey> = {
  pending: 'ship.readback.pending', passed: 'ship.readback.passed', failed: 'ship.readback.failed', overdue: 'ship.readback.overdue',
}

export const ACTION: Record<ReleaseAction, MessageKey> = {
  approve: 'ship.action.approve',
  start: 'ship.action.start',
  succeed: 'ship.action.succeed',
  fail: 'ship.action.fail',
  readback_pass: 'ship.action.readback_pass',
  readback_fail: 'ship.action.readback_fail',
  rollback: 'ship.action.rollback',
}

export const FRICTION_STATUS: Record<ShippingFriction['status'], MessageKey> = {
  open: 'ship.friction.open', triaged: 'ship.friction.triaged', planned: 'ship.friction.planned', resolved: 'ship.friction.resolved', dismissed: 'ship.friction.dismissed',
}

export const REGRESSION_KIND: Record<ShippingRegression['kind'], MessageKey> = {
  automated: 'ship.regression.automated', benchmark: 'ship.regression.benchmark', manual_replay: 'ship.regression.manual_replay', monitor: 'ship.regression.monitor',
}

export const REGRESSION_STATUS: Record<ShippingRegression['status'], MessageKey> = {
  active: 'ship.regression.active', passing: 'ship.regression.passing', failing: 'ship.regression.failing', disabled: 'ship.regression.disabled',
}
