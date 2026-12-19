import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { api, type ShippingFeatureDetail, type ShippingRelease, type ShippingVerification } from '@/api/client'
import { useLocale, useT } from '@/lib/i18n'
import { posthog } from '@/lib/observability'
import { useMe } from '@/stores/auth'
import { useParticipants } from '@/stores/participants'
import { useShipping } from '@/stores/shipping'
import type { Participant } from '@/types'
import { dateTime, relative } from '../../format'
import { goBack, href } from '../../router'
import { Avatar } from '../../ui/Avatar'
import { ICheck, IChevronLeft, IPencil, IPlus, IRepeat } from '../../ui/icons'
import { IconButton, PopButton, Segmented, Spinner } from '../../ui/primitives'
import {
  ACTION, actionInput, ENVIRONMENT, FEATURE_STATUS, featureTone, FRICTION_STATUS, frictionTone, INVARIANT_KIND, LEVEL, LEVELS,
  METHOD, needsText, nextStatus, READBACK, READBACK_TONE, REGRESSION_KIND, REGRESSION_STATUS, REGRESSION_TONE, RELEASE_STATUS,
  RELEASE_TONE, releaseActions, sectionFor, SQUARE_STATUS, SQUARE_TONE, type Level, type ReleaseAction, type SectionKey, type Tone,
} from './model'

export interface Focus { id: string; section: SectionKey; n: number }

type Act = (key: string, op: () => Promise<unknown>, done?: () => void) => void

export function track(name: string, properties?: Record<string, unknown>): void {
  try {
    posthog.capture(name, properties)
  } catch (e) {
    console.warn('[ship] analytics', e)
  }
}

function useAct(): [string | null, Act] {
  const [busy, setBusy] = useState<string | null>(null)
  const act: Act = (key, op, done) => {
    setBusy(key)
    op().then(() => done?.(), () => {}).finally(() => setBusy((k) => (k === key ? null : k)))
  }
  return [busy, act]
}

function usePeople(): Participant[] {
  return useParticipants(useShallow((s) => Object.values(s.byId).filter((p) => !p.departedAt)))
}

export function Status({ tone, children }: { tone: Tone; children: ReactNode }) {
  return <span className="nx-ship__st" data-tone={tone}><i aria-hidden />{children}</span>
}

export function Progress({ passed, failed, required, label }: { passed: number; failed: number; required: number; label: string }) {
  const width = (n: number) => `${required ? Math.min(100, (n / required) * 100) : 0}%`
  return <span className="nx-ship__prog" role="img" aria-label={label}><b style={{ width: width(passed) }} /><s style={{ width: width(failed) }} /></span>
}

function Wait({ on }: { on: boolean }) {
  return on ? <Spinner /> : null
}

function escapeCloses(close: () => void) {
  return (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return
    e.preventDefault()
    e.stopPropagation()
    close()
  }
}

function Adder({ label, children }: { label: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false)
  if (!open) return <button type="button" className="nx-ship__add" onClick={() => setOpen(true)}><IPlus />{label}</button>
  return <>{children(() => setOpen(false))}</>
}

function AddForm({ submit, label, ready, busy, close, children }: {
  submit: () => void
  label: string
  ready: boolean
  busy: boolean
  close: () => void
  children: ReactNode
}) {
  const t = useT()
  const saving = useShipping((s) => s.saving)
  return (
    <form
      className="nx-ship__form"
      onKeyDown={escapeCloses(close)}
      onSubmit={(e: FormEvent) => {
        e.preventDefault()
        if (ready && !saving) submit()
      }}
    >
      {children}
      <div className="nx-form__actions">
        <button type="button" className="nx-btn nx-btn--sm" onClick={close}>{t('common.cancel')}</button>
        <button type="submit" className="nx-btn nx-btn--sm nx-btn--primary" disabled={!ready || saving} aria-busy={busy || undefined}><Wait on={busy} />{label}</button>
      </div>
    </form>
  )
}

function Section({ id, title, hint, children }: { id: SectionKey; title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <section className="nx-ship__sec" data-sec={id} aria-label={title}>
      <h2 className="nx-ship__h">{title}{hint && <small>{hint}</small>}</h2>
      {children}
    </section>
  )
}

function KvText({ label, value, multiline, placeholder, busy, onSave }: {
  label: string
  value: string
  multiline?: boolean
  placeholder?: string
  busy: boolean
  onSave: (v: string, close: () => void) => void
}) {
  const t = useT()
  const saving = useShipping((s) => s.saving)
  const [draft, setDraft] = useState<string | null>(null)
  if (draft === null) {
    return (
      <div className="nx-ship__kv nx-kv-edit nx-editable" onClick={() => setDraft(value)}>
        <span className="nx-ship__k">{label}</span>
        <span className="nx-ship__v">{value || <span className="nx-ship__muted">{t('ship.emptyField')}</span>}</span>
        <IconButton small className="nx-edit-pencil" label={t('ship.editField', { field: label })} onClick={(e) => { e.stopPropagation(); setDraft(value) }}>
          <IPencil />
        </IconButton>
      </div>
    )
  }
  const close = () => setDraft(null)
  return (
    <form
      className="nx-kv-form"
      aria-label={label}
      onKeyDown={escapeCloses(close)}
      onSubmit={(e) => {
        e.preventDefault()
        if (!saving) onSave(draft, close)
      }}
    >
      <span className="nx-ship__k">{label}</span>
      {multiline
        ? <textarea className="nx-input" rows={3} autoFocus value={draft} placeholder={placeholder} onChange={(e) => setDraft(e.target.value)} />
        : <input className="nx-input" autoFocus value={draft} placeholder={placeholder} onChange={(e) => setDraft(e.target.value)} />}
      <div className="nx-kv-form__actions">
        <button type="button" className="nx-btn nx-btn--sm" onClick={close}>{t('common.cancel')}</button>
        <button type="submit" className="nx-btn nx-btn--sm nx-btn--primary" disabled={saving} aria-busy={busy || undefined}><Wait on={busy} />{t('common.save')}</button>
      </div>
    </form>
  )
}

export function Picks({ people, ids, onToggle }: { people: Participant[]; ids: string[]; onToggle: (id: string) => void }) {
  return (
    <div className="nx-ship__picks">
      {people.map((p) => (
        <button key={p.id} type="button" className="nx-ship__pick" aria-pressed={ids.includes(p.id)} onClick={() => onToggle(p.id)}>
          <Avatar p={p} size={18} />{p.name}
        </button>
      ))}
    </div>
  )
}

export function toggle(ids: string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]
}

function Builders({ feature, busy, act }: { feature: ShippingFeatureDetail; busy: boolean; act: Act }) {
  const t = useT()
  const people = usePeople()
  const byId = useParticipants((s) => s.byId)
  const saving = useShipping((s) => s.saving)
  const [draft, setDraft] = useState<string[] | null>(null)
  const builders = feature.builderIds.map((id) => byId[id]).filter((p): p is Participant => p !== undefined)
  if (draft === null) {
    return (
      <div className="nx-ship__kv nx-kv-edit nx-editable" onClick={() => setDraft(feature.builderIds)}>
        <span className="nx-ship__k">{t('ship.builders')}</span>
        <span className="nx-ship__v nx-ship__col">
          <span className="nx-ship__faces">
            {builders.length === 0 ? <span className="nx-ship__muted">{t('ship.noBuilders')}</span> : builders.map((p) => <span key={p.id}><Avatar p={p} size={20} />{p.name}</span>)}
          </span>
          <span className="nx-ship__muted">{t('ship.buildersHint')}</span>
        </span>
        <IconButton small className="nx-edit-pencil" label={t('ship.editField', { field: t('ship.builders') })} onClick={(e) => { e.stopPropagation(); setDraft(feature.builderIds) }}>
          <IPencil />
        </IconButton>
      </div>
    )
  }
  const close = () => setDraft(null)
  return (
    <form
      className="nx-kv-form"
      aria-label={t('ship.builders')}
      onKeyDown={escapeCloses(close)}
      onSubmit={(e) => {
        e.preventDefault()
        if (saving) return
        act('builders', () => useShipping.getState().updateFeature({ builderIds: draft }), () => { close(); track('shipping_contract_saved') })
      }}
    >
      <span className="nx-ship__k">{t('ship.builders')}</span>
      <Picks people={people} ids={draft} onToggle={(id) => setDraft(toggle(draft, id))} />
      <span className="nx-ship__muted">{t('ship.buildersHint')}</span>
      <div className="nx-kv-form__actions">
        <button type="button" className="nx-btn nx-btn--sm" onClick={close}>{t('common.cancel')}</button>
        <button type="submit" className="nx-btn nx-btn--sm nx-btn--primary" disabled={saving} aria-busy={busy || undefined}><Wait on={busy} />{t('common.save')}</button>
      </div>
    </form>
  )
}

function Contract({ feature }: { feature: ShippingFeatureDetail }) {
  const t = useT()
  const [busy, act] = useAct()
  const saving = useShipping((s) => s.saving)
  const save = (key: string, patch: Parameters<typeof api.updateShippingFeature>[1]) => (_: string, close: () => void) =>
    act(key, () => useShipping.getState().updateFeature(patch), () => { close(); track('shipping_contract_saved') })
  const text = (key: 'title' | 'problem' | 'desiredOutcome' | 'contractSummary', label: string, multiline: boolean, placeholder?: string) => (
    <KvText
      label={label}
      value={feature[key]}
      multiline={multiline}
      placeholder={placeholder}
      busy={busy === key}
      onSave={(v, close) => save(key, { [key]: key === 'title' ? v.trim() || feature.title : v })(v, close)}
    />
  )
  const level = (key: 'priority' | 'riskLevel', label: string) => (
    <div className="nx-ship__kv">
      <span className="nx-ship__k">{label}</span>
      <span className="nx-ship__v">
        <PopButton<Level>
          label={label}
          value={feature[key]}
          busy={busy === key}
          disabled={saving}
          items={LEVELS.map((l) => ({ key: l, label: t(LEVEL[l]) }))}
          onChange={(v) => act(key, () => useShipping.getState().updateFeature({ [key]: v }), () => track('shipping_contract_saved'))}
        />
      </span>
    </div>
  )
  return (
    <Section id="contract" title={t('ship.contract')} hint={t('ship.contractHint')}>
      <div className="nx-rows nx-ship__card">
        {text('title', t('ship.fieldTitle'), false)}
        {text('problem', t('ship.problem'), true, t('ship.problemPh'))}
        {text('desiredOutcome', t('ship.outcome'), true, t('ship.outcomePh'))}
        {text('contractSummary', t('ship.scope'), true, t('ship.scopePh'))}
        <KvText
          label={t('ship.target')}
          value={feature.releaseTarget ?? ''}
          placeholder={t('ship.targetPh')}
          busy={busy === 'target'}
          onSave={(v, close) => save('target', { releaseTarget: v.trim() || null })(v, close)}
        />
        {level('priority', t('ship.priority'))}
        {level('riskLevel', t('ship.risk'))}
        <Builders feature={feature} busy={busy === 'builders'} act={act} />
      </div>
    </Section>
  )
}

function Invariants({ feature }: { feature: ShippingFeatureDetail }) {
  const t = useT()
  const [busy, act] = useAct()
  const [title, setTitle] = useState('')
  const [kind, setKind] = useState<keyof typeof INVARIANT_KIND>('behavior')
  return (
    <Section id="invariants" title={t('ship.invariants')} hint={t('ship.invariantsHint')}>
      {feature.invariants.length > 0 ? (
        <div className="nx-rows nx-ship__card">
          {feature.invariants.map((i) => (
            <div key={i.id} className="nx-row nx-ship__r">
              <span className="nx-row__text"><span>{i.title}</span>{i.description && <span className="nx-row__hint">{i.description}</span>}</span>
              <span className="nx-chip nx-ship__chip" data-required={i.required || undefined}>{t(INVARIANT_KIND[i.kind])} · {t(i.required ? 'ship.required' : 'ship.optional')}</span>
            </div>
          ))}
        </div>
      ) : <p className="nx-ship__none">{t('ship.noInvariants')}</p>}
      <Adder label={t('ship.addInvariant')}>
        {(close) => (
          <AddForm
            label={t('ship.add')}
            ready={title.trim() !== ''}
            busy={busy === 'add'}
            close={close}
            submit={() => act('add', () => useShipping.getState().mutateSelected((id) => api.createShippingInvariant(id, { title, kind })), () => {
              setTitle('')
              close()
              track('shipping_invariant_created', { kind })
            })}
          >
            <input className="nx-input" autoFocus aria-label={t('ship.fieldTitle')} placeholder={t('ship.invariantPh')} value={title} onChange={(e) => setTitle(e.target.value)} />
            <span className="nx-ship__inline">
              <span className="nx-field__label">{t('ship.kind')}</span>
              <PopButton label={t('ship.kind')} value={kind} onChange={setKind} items={Object.entries(INVARIANT_KIND).map(([k, v]) => ({ key: k as typeof kind, label: t(v) }))} />
            </span>
          </AddForm>
        )}
      </Adder>
    </Section>
  )
}

function Square({ square }: { square: ShippingVerification }) {
  const t = useT()
  const me = useMe()
  const byId = useParticipants((s) => s.byId)
  const people = usePeople()
  const saving = useShipping((s) => s.saving)
  const [busy, act] = useAct()
  const mine = me !== null && square.ownerId === me && (square.status === 'pending' || square.status === 'running')
  const [open, setOpen] = useState(square.status === 'failed' || mine)
  const [owner, setOwner] = useState(square.ownerId ?? '')
  const [evidence, setEvidence] = useState('')
  const [notes, setNotes] = useState(square.notes ?? '')
  useEffect(() => {
    setOwner(square.ownerId ?? '')
    setNotes(square.notes ?? '')
  }, [square.ownerId, square.notes])
  const ownerName = square.ownerId ? byId[square.ownerId]?.name ?? square.ownerId : null
  const proof = square.evidence.map((e) => e.note).filter((n): n is string => typeof n === 'string').at(-1)
  const patch = (status?: string) => () => useShipping.getState().mutateSelected((id) => api.updateShippingVerification(id, square.id, {
    ownerId: owner || null,
    ...(status ? { status } : {}),
    ...(evidence.trim() ? { evidence: [{ note: evidence.trim(), capturedAt: new Date().toISOString() }] } : {}),
    ...(notes.trim() ? { notes: notes.trim() } : {}),
  }))
  const complete = (result: 'passed' | 'failed') => act(result, patch(result), () => {
    setEvidence('')
    track('shipping_square_completed', { method: square.method, result })
  })
  const mark = square.status === 'passed' ? <ICheck /> : square.status === 'failed' ? '!' : null
  return (
    <div className="nx-ship__sq">
      <button type="button" className="nx-ship__sqh" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="nx-ship__mk" data-status={square.status} aria-hidden>{mark}</span>
        <span className="nx-row__text">
          <span className="nx-ship__sqt">{square.title}</span>
          <span className="nx-row__hint">
            {t(METHOD[square.method])} · {t(square.required ? 'ship.required' : 'ship.optional')} · {ownerName ? t('ship.ownerIs', { name: ownerName }) : t('ship.noOwner')}
          </span>
          {proof && <span className="nx-row__hint nx-ship__proof" data-tone={SQUARE_TONE[square.status]}>{t('ship.proofIs', { text: proof })}</span>}
        </span>
        {mine && <span className="nx-chip nx-ship__me">{t('ship.myTurn')}</span>}
        <Status tone={SQUARE_TONE[square.status]}>{t(SQUARE_STATUS[square.status])}</Status>
      </button>
      {open && (
        <div className="nx-ship__sqb">
          <label className="nx-field">
            <span className="nx-field__label">{t('ship.evidence')}</span>
            <textarea className="nx-input" rows={2} placeholder={t('ship.evidencePh')} value={evidence} onChange={(e) => setEvidence(e.target.value)} />
          </label>
          <label className="nx-field">
            <span className="nx-field__label">{t('ship.notes')}</span>
            <input className="nx-input" placeholder={t('ship.notesPh')} value={notes} onChange={(e) => setNotes(e.target.value)} />
          </label>
          <div className="nx-ship__acts">
            <button type="button" className="nx-btn nx-btn--sm nx-btn--primary" disabled={!evidence.trim() || saving} aria-busy={busy === 'passed' || undefined} onClick={() => complete('passed')}>
              {busy === 'passed' ? <Spinner /> : <ICheck />}{t('ship.pass')}
            </button>
            <button type="button" className="nx-btn nx-btn--sm nx-btn--outline" disabled={!evidence.trim() || saving} aria-busy={busy === 'failed' || undefined} onClick={() => complete('failed')}>
              <Wait on={busy === 'failed'} />{t('ship.fail')}
            </button>
            {square.status !== 'running' && (
              <button type="button" className="nx-btn nx-btn--sm nx-btn--outline" disabled={saving} aria-busy={busy === 'running' || undefined} onClick={() => act('running', patch('running'))}>
                <Wait on={busy === 'running'} />{t('ship.start')}
              </button>
            )}
            <span className="nx-ship__grow" />
            <button type="button" className="nx-btn nx-btn--sm" disabled={!notes.trim() || saving} aria-busy={busy === 'waived' || undefined} onClick={() => act('waived', patch('waived'))}>
              <Wait on={busy === 'waived'} />{t('ship.waive')}
            </button>
          </div>
          <div className="nx-ship__acts">
            <span className="nx-field__label">{t('ship.owner')}</span>
            <PopButton
              label={t('ship.owner')}
              value={owner}
              onChange={setOwner}
              items={[
                { key: '', label: t('ship.unassigned') },
                ...people.filter((p) => !square.builderIds.includes(p.id)).map((p) => ({ key: p.id, label: p.name, detail: `@${p.id}` })),
              ]}
            />
            <button type="button" className="nx-btn nx-btn--sm nx-btn--outline" disabled={saving} aria-busy={busy === 'owner' || undefined} onClick={() => act('owner', patch())}>
              <Wait on={busy === 'owner'} />{t('ship.saveOwner')}
            </button>
          </div>
          {square.evidence.length > 0 && (
            <div className="nx-field">
              <span className="nx-field__label">{t('ship.evidenceLog')}</span>
              <pre className="nx-ship__pre nx-mono">{JSON.stringify(square.evidence, null, 2)}</pre>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function Squares({ feature }: { feature: ShippingFeatureDetail }) {
  const t = useT()
  const [busy, act] = useAct()
  const [title, setTitle] = useState('')
  const [method, setMethod] = useState<keyof typeof METHOD>('property')
  const required = feature.verifications.filter((v) => v.required)
  const passed = required.filter((v) => v.status === 'passed').length
  return (
    <Section id="squares" title={t('ship.squares')} hint={t('ship.squaresHint', { passed, required: required.length })}>
      {feature.verifications.length > 0
        ? <div className="nx-rows nx-ship__card">{feature.verifications.map((v) => <Square key={v.id} square={v} />)}</div>
        : <p className="nx-ship__none">{t('ship.noSquares')}</p>}
      <Adder label={t('ship.addSquare')}>
        {(close) => (
          <AddForm
            label={t('ship.add')}
            ready={title.trim() !== ''}
            busy={busy === 'add'}
            close={close}
            submit={() => act('add', () => useShipping.getState().mutateSelected((id) => api.createShippingVerification(id, { title, method })), () => {
              setTitle('')
              close()
              track('shipping_square_created', { method })
            })}
          >
            <input className="nx-input" autoFocus aria-label={t('ship.fieldTitle')} placeholder={t('ship.squarePh')} value={title} onChange={(e) => setTitle(e.target.value)} />
            <span className="nx-ship__inline">
              <span className="nx-field__label">{t('ship.method')}</span>
              <PopButton label={t('ship.method')} value={method} onChange={setMethod} items={Object.entries(METHOD).map(([k, v]) => ({ key: k as typeof method, label: t(v) }))} />
            </span>
          </AddForm>
        )}
      </Adder>
    </Section>
  )
}

function Release({ featureId, release }: { featureId: string; release: ShippingRelease }) {
  const t = useT()
  const locale = useLocale()
  const saving = useShipping((s) => s.saving)
  const [busy, act] = useAct()
  const [need, setNeed] = useState<ReleaseAction | null>(null)
  const [text, setText] = useState('')
  const run = (action: ReleaseAction) => act(action, () => useShipping.getState().mutateSelected(() => api.shippingReleaseAction(featureId, release.id, actionInput(action, text.trim()))), () => {
    setNeed(null)
    setText('')
    track('shipping_release_action', { environment: release.environment, action })
  })
  const production = release.environment === 'production' && release.status === 'succeeded'
  const baseline = release.baseline.map((b) => b.metric).filter((m): m is string => typeof m === 'string')
  const kv = (label: string, value: string) => (value ? <div><span className="nx-ship__k">{label}</span><span>{value}</span></div> : null)
  return (
    <div className="nx-ship__rel">
      <div className="nx-ship__relh">
        <span className="nx-chip">{t(ENVIRONMENT[release.environment])}</span>
        <span className="nx-mono">{release.version || release.commitSha || t('ship.unversioned')}</span>
        {release.version && release.commitSha && <span className="nx-mono nx-ship__muted">{release.commitSha.slice(0, 7)}</span>}
        <span className="nx-ship__grow" />
        <Status tone={RELEASE_TONE[release.status]}>{t(RELEASE_STATUS[release.status])}</Status>
        {production && (
          <Status tone={READBACK_TONE[release.readbackStatus]}>
            {t('ship.readbackIs', { status: t(READBACK[release.readbackStatus]) })}
            {release.readbackDueAt && release.readbackStatus !== 'passed' && release.readbackStatus !== 'failed' ? ` · ${t('ship.dueBy', { time: dateTime(release.readbackDueAt, locale) })}` : ''}
          </Status>
        )}
      </div>
      {releaseActions(release).length > 0 && (
        <div className="nx-ship__acts">
          {releaseActions(release).map((a) => (
            <button
              key={a}
              type="button"
              className="nx-btn nx-btn--sm nx-btn--outline"
              aria-pressed={need === a || undefined}
              disabled={saving}
              aria-busy={busy === a || undefined}
              onClick={() => (needsText(a) ? setNeed(need === a ? null : a) : run(a))}
            >
              <Wait on={busy === a && !needsText(a)} />{t(ACTION[a])}
            </button>
          ))}
        </div>
      )}
      {need && (
        <form
          className="nx-ship__need"
          onKeyDown={escapeCloses(() => setNeed(null))}
          onSubmit={(e) => {
            e.preventDefault()
            if (text.trim() && !saving) run(need)
          }}
        >
          <input className="nx-input" autoFocus aria-label={t(ACTION[need])} placeholder={t(need === 'rollback' ? 'ship.rollbackReasonPh' : 'ship.actionEvidencePh')} value={text} onChange={(e) => setText(e.target.value)} />
          <button type="submit" className="nx-btn nx-btn--sm nx-btn--primary" disabled={!text.trim() || saving} aria-busy={busy === need || undefined}><Wait on={busy === need} />{t(ACTION[need])}</button>
          <button type="button" className="nx-btn nx-btn--sm" onClick={() => setNeed(null)}>{t('common.cancel')}</button>
        </form>
      )}
      <div className="nx-ship__relkv">
        {kv(t('ship.releaseNotes'), release.releaseNotes)}
        {kv(t('ship.rollbackPlan'), release.rollbackPlan)}
        {kv(t('ship.baseline'), baseline.join(', '))}
      </div>
    </div>
  )
}

const PLAN = { environment: 'staging' as ShippingRelease['environment'], version: '', commitSha: '', releaseNotes: '', rollbackPlan: '', baseline: '' }

function Releases({ feature }: { feature: ShippingFeatureDetail }) {
  const t = useT()
  const [busy, act] = useAct()
  const [plan, setPlan] = useState(PLAN)
  const field = (key: 'version' | 'commitSha' | 'releaseNotes' | 'rollbackPlan' | 'baseline', label: string, multiline = false, placeholder?: string) => (
    <label className="nx-field">
      <span className="nx-field__label">{label}</span>
      {multiline
        ? <textarea className="nx-input" rows={2} placeholder={placeholder} value={plan[key]} onChange={(e) => setPlan({ ...plan, [key]: e.target.value })} />
        : <input className="nx-input" placeholder={placeholder} value={plan[key]} onChange={(e) => setPlan({ ...plan, [key]: e.target.value })} />}
    </label>
  )
  return (
    <Section id="releases" title={t('ship.releases')} hint={t('ship.releasesHint')}>
      {feature.releases.length > 0
        ? <div className="nx-rows nx-ship__card">{feature.releases.map((r) => <Release key={r.id} featureId={feature.id} release={r} />)}</div>
        : <div className="nx-empty nx-ship__card"><b>{t('ship.noReleases')}</b>{t('ship.noReleasesBody')}</div>}
      <Adder label={t('ship.planRelease')}>
        {(close) => (
          <AddForm
            label={t('ship.createGate')}
            ready
            busy={busy === 'plan'}
            close={close}
            submit={() => act('plan', () => useShipping.getState().mutateSelected((id) => api.createShippingRelease(id, {
              ...plan,
              baseline: plan.baseline.trim() ? [{ metric: plan.baseline.trim(), capturedAt: new Date().toISOString() }] : [],
            })), () => {
              track('shipping_release_planned', { environment: plan.environment })
              setPlan(PLAN)
              close()
            })}
          >
            <span className="nx-ship__inline">
              <span className="nx-field__label">{t('ship.environment')}</span>
              <Segmented
                label={t('ship.environment')}
                value={plan.environment}
                onChange={(environment) => setPlan({ ...plan, environment })}
                items={(['staging', 'canary', 'production'] as const).map((e) => ({ key: e, label: t(ENVIRONMENT[e]) }))}
              />
            </span>
            <div className="nx-ship__two">
              {field('version', t('ship.version'))}
              {field('commitSha', t('ship.commit'))}
            </div>
            {field('releaseNotes', t('ship.releaseNotes'), true, t('ship.releaseNotesPh'))}
            {field('rollbackPlan', t('ship.rollbackPlan'), true, t('ship.rollbackPlanPh'))}
            {field('baseline', t('ship.baseline'), false, t('ship.baselinePh'))}
          </AddForm>
        )}
      </Adder>
    </Section>
  )
}

function Learn({ feature }: { feature: ShippingFeatureDetail }) {
  const t = useT()
  const [busy, act] = useAct()
  const saving = useShipping((s) => s.saving)
  const [friction, setFriction] = useState('')
  const [regression, setRegression] = useState('')
  const reload = (op: () => Promise<unknown>) => () => useShipping.getState().mutateSelected(async (id) => {
    await op()
    return api.getShippingFeature(id)
  })
  return (
    <Section id="learn" title={t('ship.learn')}>
      <h3 className="nx-ship__sub">{t('ship.friction')}</h3>
      {feature.frictions.length > 0 ? (
        <div className="nx-rows nx-ship__card">
          {feature.frictions.map((f) => (
            <div key={f.id} className="nx-row nx-ship__r">
              <span className="nx-row__text">
                <span>{f.title}</span>
                {f.description && f.description !== f.title && <span className="nx-row__hint">{f.description}</span>}
              </span>
              <span className="nx-mono nx-ship__muted">{t('ship.times', { n: f.occurrenceCount })}</span>
              <Status tone={frictionTone(f)}>{t(FRICTION_STATUS[f.status])}</Status>
              {f.status !== 'resolved' && f.status !== 'dismissed' && (
                <button type="button" className="nx-btn nx-btn--sm nx-btn--outline" disabled={saving} aria-busy={busy === f.id || undefined} onClick={() => act(f.id, reload(() => api.updateShippingFriction(f.id, { status: 'resolved' })))}>
                  <Wait on={busy === f.id} />{t('ship.resolve')}
                </button>
              )}
            </div>
          ))}
        </div>
      ) : <p className="nx-ship__none">{t('ship.noFriction')}</p>}
      <Adder label={t('ship.addFriction')}>
        {(close) => (
          <AddForm
            label={t('ship.capture')}
            ready={friction.trim() !== ''}
            busy={busy === 'friction'}
            close={close}
            submit={() => act('friction', reload(() => api.createShippingFriction({ featureId: feature.id, title: friction, description: friction, frequency: 'once' })), () => {
              setFriction('')
              close()
              track('shipping_friction_reported')
            })}
          >
            <input className="nx-input" autoFocus aria-label={t('ship.friction')} placeholder={t('ship.frictionPh')} value={friction} onChange={(e) => setFriction(e.target.value)} />
          </AddForm>
        )}
      </Adder>
      <h3 className="nx-ship__sub">{t('ship.regressions')}</h3>
      {feature.regressions.length > 0 ? (
        <div className="nx-rows nx-ship__card">
          {feature.regressions.map((r) => (
            <div key={r.id} className="nx-ship__rel">
              <div className="nx-ship__relh">
                <span>{r.title}</span>
                <span className="nx-ship__grow" />
                <span className="nx-chip">{t(REGRESSION_KIND[r.kind])}</span>
                <Status tone={REGRESSION_TONE[r.status]}>{t(REGRESSION_STATUS[r.status])}</Status>
              </div>
              {r.command && <pre className="nx-ship__pre nx-mono">{r.command}</pre>}
            </div>
          ))}
        </div>
      ) : <p className="nx-ship__none">{t('ship.noRegressions')}</p>}
      <Adder label={t('ship.addRegression')}>
        {(close) => (
          <AddForm
            label={t('ship.add')}
            ready={regression.trim() !== ''}
            busy={busy === 'regression'}
            close={close}
            submit={() => act('regression', () => useShipping.getState().mutateSelected((id) => api.createShippingRegression(id, {
              title: regression,
              kind: 'manual_replay',
              expected: 'Previously verified behavior remains true',
            })), () => {
              setRegression('')
              close()
              track('shipping_regression_created')
            })}
          >
            <input className="nx-input" autoFocus aria-label={t('ship.regressions')} placeholder={t('ship.regressionPh')} value={regression} onChange={(e) => setRegression(e.target.value)} />
          </AddForm>
        )}
      </Adder>
    </Section>
  )
}

export function Feature({ feature, phone, focus }: { feature: ShippingFeatureDetail; phone: boolean; focus: Focus | null }) {
  const t = useT()
  const locale = useLocale()
  const byId = useParticipants((s) => s.byId)
  const saving = useShipping((s) => s.saving)
  const error = useShipping((s) => s.error)
  const refreshing = useShipping((s) => s.loadingFeatureId === feature.id)
  const [busy, act] = useAct()
  const scroller = useRef<HTMLDivElement>(null)
  const opened = useRef(focus?.id === feature.id ? focus.n : 0)
  const [at, setAt] = useState<SectionKey>(() => (focus?.id === feature.id ? focus.section : sectionFor(feature.status)))
  const jump = (k: SectionKey) => {
    setAt(k)
    const box = scroller.current
    const el = box?.querySelector<HTMLElement>(`[data-sec="${k}"]`)
    if (box && el) box.scrollTop = el.offsetTop - 16
  }
  useLayoutEffect(() => { if (at !== 'contract') jump(at) }, [])
  useEffect(() => {
    if (focus?.id === feature.id && focus.n !== opened.current) {
      opened.current = focus.n
      jump(focus.section)
    }
  }, [focus, feature.id])

  const next = nextStatus(feature.status)
  const required = feature.verifications.filter((v) => v.required)
  const passed = required.filter((v) => v.status === 'passed').length
  const failed = required.filter((v) => v.status === 'failed').length
  const builders = useMemo(() => feature.builderIds.map((id) => byId[id]?.name).filter(Boolean).join(', '), [feature.builderIds, byId])
  const back = () => goBack(href({ section: 'shipping' }))
  const refresh = (
    <IconButton label={t('ship.refresh')} disabled={refreshing} aria-busy={refreshing || undefined} onClick={() => void useShipping.getState().refreshSelected()}>
      {refreshing ? <Spinner /> : <IRepeat />}
    </IconButton>
  )
  const move = next && (
    <button
      type="button"
      className="nx-btn nx-btn--primary"
      disabled={saving}
      aria-busy={busy === 'move' || undefined}
      onClick={() => act('move', () => useShipping.getState().transition(next), () => track('shipping_feature_transitioned', { from: feature.status, to: next }))}
    >
      <Wait on={busy === 'move'} />{t('ship.moveTo', { status: t(FEATURE_STATUS[next]) })}
    </button>
  )
  const progress = t('ship.rowProgress', { passed, required: required.length })
  const counts: Record<SectionKey, ReactNode> = {
    contract: null,
    invariants: feature.invariants.length,
    squares: `${passed}/${required.length}`,
    releases: feature.releases.length,
    learn: feature.frictions.length + feature.regressions.length,
  }
  const names: Record<SectionKey, string> = {
    contract: t('ship.contract'), invariants: t('ship.invariants'), squares: t('ship.squares'), releases: t('ship.releases'), learn: t('ship.learn'),
  }

  return (
    <article className="nx-ship__feature" data-phone={phone || undefined} aria-label={feature.title}>
      {phone && (
        <header className="nx-ship__bar">
          <IconButton label={t('ship.back')} onClick={back}><IChevronLeft /></IconButton>
          <b className="nx-ship__bartitle">{feature.title}</b>
          {refresh}
        </header>
      )}
      <header className="nx-ship__fhd">
        {!phone && (
          <div className="nx-ship__fh1">
            <b className="nx-ship__title">{feature.title}</b>
            {refresh}
            {move}
          </div>
        )}
        <div className="nx-ship__meta">
          <Status tone={featureTone({ status: feature.status, failedSquares: failed })}>{t(FEATURE_STATUS[feature.status])}</Status>
          <span>{t('ship.priorityIs', { level: t(LEVEL[feature.priority]) })}</span>
          <span>{t('ship.riskIs', { level: t(LEVEL[feature.riskLevel]) })}</span>
          {feature.releaseTarget && <span>{t('ship.targetIs', { target: feature.releaseTarget })}</span>}
          {builders && <span>{t('ship.buildersAre', { names: builders })}</span>}
          <span>{t('ship.updated', { time: relative(new Date(feature.updatedAt), locale) })}</span>
        </div>
        <Progress passed={passed} failed={failed} required={required.length} label={progress} />
        <span className="nx-ship__muted">
          {progress}{failed > 0 && <> · <span className="nx-ship__bad">{t('ship.failedN', { n: failed })}</span></>}
        </span>
        {phone && move}
        {error && <div className="nx-ship__err" role="alert">{error}</div>}
        <div className="nx-ship__jump">
          <Segmented
            label={t('ship.sections')}
            value={at}
            onChange={jump}
            items={(Object.keys(names) as SectionKey[]).map((k) => ({
              key: k,
              label: names[k],
              badge: counts[k] === null ? undefined : <span className="nx-mono nx-ship__count">{counts[k]}</span>,
            }))}
          />
        </div>
      </header>
      <div className="nx-ship__body nx-scroll" ref={scroller}>
        <div className="nx-ship__secs">
          <Contract feature={feature} />
          <Invariants feature={feature} />
          <Squares feature={feature} />
          <Releases feature={feature} />
          <Learn feature={feature} />
        </div>
      </div>
    </article>
  )
}
