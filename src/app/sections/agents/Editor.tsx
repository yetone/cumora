import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
import { api } from '@/api/client'
import { fastModeAvailable } from '@/lib/agent-fast-mode'
import { catalogTrust, engineModelChoices, resolveModelLabel, resolveUnlistedModelOption } from '@/lib/engine-model-choices'
import { engineLabel } from '@/lib/engines'
import { useT } from '@/lib/i18n'
import { isNativePlatform } from '@/lib/native'
import { useAuth } from '@/stores/auth'
import { useComputers } from '@/stores/computers'
import { useParticipants } from '@/stores/participants'
import type { EngineId, Participant } from '@/types'
import { claimHardwareBack } from '../../hardwareBack'
import { haptic } from '../../haptics'
import { Avatar } from '../../ui/Avatar'
import { Combobox } from '../../ui/Combobox'
import { Menu, Spinner, useMenu } from '../../ui/primitives'
import { ICheck, IChevronDown, IComputer, IExit, IFullscreen, IFullscreenExit, ISpark } from '../../ui/icons'
import { pairCommand } from '../me/computerOps'
import { CopyCode, errorText, ErrorLine, ICloud, IServer, Pending } from '../me/parts'
import { INHERIT_ENGINE, initialEngineChoice, isFormDirty, savePlan, type LeaveGuard } from './model'
import './agents.css'

const PALETTE = [
  '#FFB088', '#FFD9D2', '#FFB7AF', '#F4B740',
  '#7C5CFF', '#A593FF', '#4FC2F4', '#41B5DC',
  '#4FC2A1', '#6EC56A', '#E9A0E9', '#FF7AB6',
]

const UPGRADE = '__cloud_pro__'

function newRequestId(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `agent-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`
}

function Field({ label, action, hint, error, children }: {
  label: string
  action?: ReactNode
  hint?: ReactNode
  error?: string | null
  children: ReactNode
}) {
  return (
    <div className="nx-field">
      <div className="nx-agents-field-head">
        <span className="nx-field__label">{label}</span>
        {action}
      </div>
      {children}
      {error && <span className="nx-agents-error" role="alert">{error}</span>}
      {hint && <span className="nx-agents-hint">{hint}</span>}
    </div>
  )
}

interface Choice { key: string; label: string; icon?: ReactNode; disabled?: boolean }

function Pick({ label, value, choices, onChange }: { label: string; value: string; choices: Choice[]; onChange: (key: string) => void }) {
  const menu = useMenu()
  const current = choices.find((c) => c.key === value)
  return (
    <>
      <button
        type="button"
        className="nx-input nx-agents-pick"
        aria-label={label}
        aria-haspopup="menu"
        aria-expanded={menu.open}
        onClick={(e) => menu.toggleFrom(e.currentTarget)}
      >
        {current?.icon}
        <span className="nx-agents-pick__value">{current?.label ?? ''}</span>
        <IChevronDown />
      </button>
      <Menu
        open={menu.open}
        anchor={menu.anchor}
        onClose={menu.close}
        entries={choices.map((c) => ({
          key: c.key,
          label: c.label,
          icon: c.icon,
          disabled: c.disabled,
          detail: c.key === value ? <ICheck className="nx-agents-pick__check" /> : undefined,
          onSelect: () => { if (c.key !== value) onChange(c.key) },
        }))}
      />
    </>
  )
}

/**
 * Create (`agent` null, inside the hire dialog) or edit an agent inline inside
 * the profile sidebar's Edit tab (`inline` true). `onSaved` runs inside the
 * save, so the button spins until the roster shows the result. `guard`
 * intercepts leaving when edits are unsaved and asks inline in the footer
 * instead of opening a dialog.
 */
export function AgentEditor({ agent, inline = false, onCancel, onSaved, onOffboarded, guard }: {
  agent: Participant | null
  inline?: boolean
  onCancel: () => void
  onSaved: (id: string) => Promise<void>
  onOffboarded?: () => Promise<void>
  guard?: MutableRefObject<LeaveGuard | null>
}) {
  const t = useT()
  const editing = agent !== null
  const [name, setName] = useState(agent?.name ?? '')
  const [role, setRole] = useState(agent?.role ?? '')
  const [systemPrompt, setSystemPrompt] = useState(agent?.systemPrompt ?? '')
  const [bio, setBio] = useState(agent?.bio ?? '')
  const [avatarBg, setAvatarBg] = useState(agent?.avatarBg ?? PALETTE[0])
  const [avatarUrl, setAvatarUrl] = useState<string | null>(agent?.avatarUrl ?? null)
  const [providerProfile, setProviderProfile] = useState(agent?.providerProfile ?? '')
  const [model, setModel] = useState(agent?.model ?? '')
  const [fastModel, setFastModel] = useState(agent?.fastModel ?? '')
  const [nativeFastMode, setNativeFastMode] = useState(agent?.nativeFastMode ?? false)
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [painting, setPainting] = useState(false)
  const [paintErr, setPaintErr] = useState<string | null>(null)
  const [expandedStyle, setExpandedStyle] = useState(false)
  const [touchedName, setTouchedName] = useState(false)
  const [touchedStyle, setTouchedStyle] = useState(false)
  const [attempted, setAttempted] = useState(false)
  const [pendingLeave, setPendingLeave] = useState<(() => void) | null>(null)
  const [firingConfirm, setFiringConfirm] = useState(false)
  const [firing, setFiring] = useState(false)
  const [fireError, setFireError] = useState<string | null>(null)
  const [repair, setRepair] = useState<{ code: string | null; error: string | null }>({ code: null, error: null })
  const [requestId] = useState(newRequestId)
  const fireRef = useRef<HTMLDivElement>(null)
  const edit = <V,>(set: (v: V) => void) => (v: V) => {
    setPendingLeave(null)
    set(v)
  }

  const isFreeTier = useAuth((s) => s.companies.find((c) => c.id === s.activeCompanyId)?.tier) === 'free'
  const computersById = useComputers((s) => s.byId)
  const computers = useMemo(() => Object.values(computersById)
    .sort((a, b) => (a.kind === 'cloud' ? 0 : 1) - (b.kind === 'cloud' ? 0 : 1) || a.name.localeCompare(b.name)), [computersById])
  const cloud = computers.find((c) => c.kind === 'cloud')
  const firstByoa = computers.find((c) => c.kind !== 'cloud')
  const defaultComputerId = isFreeTier ? firstByoa?.id : cloud?.id
  const [computerId, setComputerId] = useState(agent?.computerId ?? defaultComputerId ?? '')
  const [engineChoice, setEngineChoice] = useState(() => initialEngineChoice(agent, agent?.computerId ? computersById[agent.computerId] : undefined))
  const engineTouched = useRef(false)
  const selected = computerId ? computersById[computerId] : undefined
  const isByoa = !!selected && selected.kind !== 'cloud'
  const advertised: EngineId[] = selected?.availableEngines.length ? selected.availableEngines : ['claude']
  const engineId = (engineChoice !== INHERIT_ENGINE ? engineChoice : selected?.availableEngines[0] ?? 'claude') as EngineId
  const offline = isByoa && selected.status !== 'online'
  const detected = selected?.detectedEngines?.find((e) => e.id === engineId)
  const profiles = detected?.providerProfiles ?? []
  const profile = profiles.find((p) => p.id === providerProfile)
  const catalog = providerProfile ? {
    models: [], defaultModel: profile?.model, defaultFastModel: profile?.fastModel,
    supportsCustom: true, fastModelScope: 'agent' as const, stale: false,
  } : detected?.modelCatalog
  const engineDefaults = providerProfile ? undefined : selected?.engineDefaults?.[engineId]
  const trust = isByoa ? catalogTrust(catalog) : 'missing'
  const showFastMode = isByoa && (engineId === 'codex' || engineId === 'claude')
  const fastModeSupported = fastModeAvailable({ engine: engineId, model, engineDefault: engineDefaults?.model, catalog })
  const custom = catalog?.supportsCustom !== false
  const choices = (tier: 'big' | 'small') => {
    const options = engineModelChoices(catalog, tier, {
      follow: t(tier === 'big' ? 'agent.followEngineDefault' : 'agent.followSmallBrainDefault'),
      recommended: t('agent.recommended'),
      localDefault: (m) => t('agent.modelLocalDefault', { model: m }),
    })
    const pinned = tier === 'big' ? engineDefaults?.model : engineDefaults?.fastModel
    const pinnedLabel = pinned ? resolveModelLabel(catalog, pinned) : null
    return pinnedLabel ? [{ ...options[0], hint: pinnedLabel }, ...options.slice(1)] : options
  }
  const catalogNotice = !isByoa ? null
    : catalog?.stale ? t('agent.modelCatalogStale')
      : trust === 'guessed' ? t('agent.modelCatalogGuessed')
        : trust === 'unverified' ? t('agent.modelCatalogUnverified')
          : null

  const dirty = useMemo(() => isFormDirty(agent, {
    name, role, systemPrompt, bio, avatarBg, avatarUrl, model, fastModel, providerProfile, engineChoice, computerId,
    nativeFastMode,
  }, computersById, defaultComputerId), [
    agent, name, role, systemPrompt, bio, avatarBg, avatarUrl, model, fastModel, providerProfile, engineChoice, computerId,
    nativeFastMode, computersById, defaultComputerId,
  ])

  const requestLeave = useCallback<LeaveGuard>((proceed) => {
    if (busy || firing) return
    if (!dirty) {
      setPendingLeave(null)
      proceed()
      return
    }
    setPendingLeave(() => proceed)
  }, [busy, firing, dirty])

  useEffect(() => { void useComputers.getState().refresh() }, [])
  useEffect(() => {
    if (!agent || engineTouched.current) return
    const host = agent.computerId ? computersById[agent.computerId] : undefined
    if (host) setEngineChoice(initialEngineChoice(agent, host))
  }, [agent, computersById])
  useEffect(() => {
    if (computerId || !defaultComputerId) return
    setComputerId(defaultComputerId)
    setEngineChoice(INHERIT_ENGINE)
  }, [defaultComputerId, computerId])
  useEffect(() => {
    setRepair({ code: null, error: null })
    if (!offline || !selected) return
    let live = true
    api.repairComputer(selected.id).then(
      (r) => { if (live) setRepair({ code: r.code, error: null }) },
      (e) => { if (live) setRepair({ code: null, error: errorText(e) }) },
    )
    return () => { live = false }
  }, [selected?.id, offline])
  useEffect(() => {
    if (!guard) return
    guard.current = requestLeave
    return () => { guard.current = null }
  }, [guard, requestLeave])
  useEffect(() => {
    if (!dirty) setPendingLeave(null)
  }, [dirty])
  useEffect(() => {
    if (!inline) return
    return claimHardwareBack(() => {
      if (busy || firing) return true
      if (firingConfirm) {
        setFiringConfirm(false)
        setFireError(null)
        return true
      }
      if (!dirty) return false
      setPendingLeave(() => onCancel)
      return true
    })
  }, [inline, busy, firing, firingConfirm, dirty, onCancel])
  useEffect(() => {
    if (firingConfirm) fireRef.current?.scrollIntoView({ block: 'nearest' })
  }, [firingConfirm])

  const clearModelPins = () => {
    setModel('')
    setFastModel('')
    setNativeFastMode(false)
  }
  const changeComputer = (id: string) => {
    if (id === computerId) return
    setPendingLeave(null)
    engineTouched.current = true
    setComputerId(id)
    setProviderProfile('')
    setEngineChoice(INHERIT_ENGINE)
    clearModelPins()
  }
  const changeEngine = (choice: string) => {
    if (choice === engineChoice) return
    setPendingLeave(null)
    engineTouched.current = true
    setEngineChoice(choice)
    setProviderProfile('')
    clearModelPins()
  }
  const changeProvider = (id: string) => {
    setPendingLeave(null)
    setProviderProfile(id)
    if (id) { engineTouched.current = true; setEngineChoice('claude') }
    clearModelPins()
  }

  const nameValid = name.trim().length > 0
  const styleValid = systemPrompt.trim().length > 0
  const nameError = (touchedName || attempted) && !nameValid ? t('agent.nameRequired') : null
  const styleError = (touchedStyle || attempted) && !styleValid ? t('agent.styleRequired') : null
  const canSubmit = nameValid && styleValid && (!editing || dirty)

  const submit = async () => {
    setAttempted(true)
    if (!nameValid || !styleValid) return
    if (editing && !dirty) return
    setErr(null)
    setPendingLeave(null)
    setBusy(true)
    try {
      const plan = savePlan(agent, {
        name, role, systemPrompt, bio, avatarBg, avatarUrl, model, fastModel, providerProfile, engineChoice, computerId,
        nativeFastMode: showFastMode && fastModeSupported && nativeFastMode,
      }, computersById, cloud?.id, requestId)
      const rejected = (engine: EngineId) => new Error(t('agent.enginePinRejected', { engine: engineLabel(engine) }))
      let id: string
      if (plan.kind === 'create') {
        const created = await api.createAgent(plan.input)
        id = created.id
        if (plan.pin && created.engine !== plan.pin) throw rejected(plan.pin)
      } else {
        id = plan.id
        await api.updateAgent(id, plan.update)
        if (plan.assign) {
          const a = plan.assign
          const out = await api.assignAgentComputer(id, a.computerId, a.engine, a.inherit, a.model, a.fastModel, a.providerProfile, a.nativeFastMode)
          if (plan.pin && out.engine !== plan.pin) throw rejected(plan.pin)
        }
      }
      haptic('success')
      await onSaved(id)
    } catch (e) {
      haptic('error')
      setErr(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  const paint = async () => {
    if (!agent || !nameValid || !styleValid) return
    setPaintErr(null)
    setPainting(true)
    try {
      await api.updateAgent(agent.id, { name, role, systemPrompt, bio, avatarBg })
      const r = await api.generateAgentAvatar(agent.id)
      setAvatarUrl(r.url)
      await useParticipants.getState().refresh()
      haptic('success')
    } catch (e) {
      haptic('error')
      setPaintErr(errorText(e))
    } finally {
      setPainting(false)
    }
  }

  const confirmFire = async () => {
    if (!agent) return
    setFiring(true)
    setFireError(null)
    try {
      await api.offboardAgent(agent.id)
      haptic('success')
      await onOffboarded?.()
    } catch (e) {
      haptic('error')
      setFireError(errorText(e))
    } finally {
      setFiring(false)
    }
  }

  const draft = {
    ...agent,
    id: agent?.id ?? 'new',
    kind: 'agent',
    name,
    initial: (name || agent?.id || '?').charAt(0).toUpperCase(),
    avatarBg,
    avatarUrl,
    status: 'avail',
  } as Participant
  const hostIcon = (kind: string) => (kind === 'cloud' ? <ICloud /> : kind === 'vps' ? <IServer /> : <IComputer />)
  const computerChoices: Choice[] = [
    ...computers.filter((c) => !(isFreeTier && c.kind === 'cloud')).map((c) => ({
      key: c.id,
      icon: hostIcon(c.kind),
      label: c.kind !== 'cloud' && c.status !== 'online' ? `${c.name} ${t('agent.offlineSuffix')}` : c.name,
    })),
    // App Store guideline 3.1.1: the iOS and Android apps may not point to a paid tier they cannot sell.
    ...(isFreeTier && !isNativePlatform() ? [{ key: UPGRADE, icon: <ICloud />, label: t('agent.upgradeToPro'), disabled: true }] : []),
  ]

  return (
    <form
      className={inline ? 'nx-agents-editor nx-agents-editor--inline' : 'nx-agents-editor'}
      onSubmit={(e) => { e.preventDefault(); void submit() }}
    >
      <div className="nx-agents-editor__body nx-scroll">
        <div className="nx-agents-look">
          <Avatar p={draft} size={56} />
          <span className="nx-agents-look__text">
            <b>{t('agent.aiPortraitLabel')}</b>
            <span className="nx-agents-hint">
              {painting
                ? t('agent.composingPortrait', { name: name || t('agent.composingPortraitFallback') })
                : editing ? t('agent.aiPortraitHintEdit') : t('agent.aiPortraitHintNew')}
            </span>
            {editing && (
              <span className="nx-agents-look__acts">
                <button
                  type="button"
                  className="nx-btn nx-btn--outline nx-btn--sm"
                  disabled={painting || busy || firing || !nameValid || !styleValid}
                  aria-busy={painting || undefined}
                  onClick={() => void paint()}
                >
                  {painting ? <Spinner /> : <ISpark />}
                  {avatarUrl ? t('agent.regenerate') : t('agent.generateAi')}
                </button>
                {avatarUrl && !painting && (
                  <button type="button" className="nx-btn nx-btn--sm" disabled={busy || firing} onClick={() => edit(setAvatarUrl)(null)}>
                    {t('agent.clearPortrait')}
                  </button>
                )}
              </span>
            )}
            {paintErr && <span className="nx-agents-error" role="alert">{paintErr}</span>}
          </span>
        </div>
        <Field label={t('agent.avatarColorLabel')} hint={t('agent.avatarColorHint')}>
          <div className="nx-agents-swatches">
            {PALETTE.map((c) => (
              <button key={c} type="button" className="nx-agents-swatch" aria-label={c} aria-pressed={avatarBg === c} onClick={() => edit(setAvatarBg)(c)}>
                <span style={{ background: c }} />
              </button>
            ))}
          </div>
        </Field>
        <div className="nx-agents-two">
          <Field label={t('agent.nameLabel')} hint={t('agent.nameHint')} error={nameError}>
            <input
              className="nx-input"
              aria-label={t('agent.nameLabel')}
              aria-invalid={nameError ? true : undefined}
              value={name}
              placeholder={t('agent.namePh')}
              onBlur={() => setTouchedName(true)}
              onChange={(e) => { setTouchedName(true); edit(setName)(e.target.value) }}
            />
          </Field>
          <Field label={t('agent.roleLabel')} hint={t('agent.roleHint')}>
            <input
              className="nx-input"
              aria-label={t('agent.roleLabel')}
              value={role}
              placeholder={t('agent.rolePh')}
              onChange={(e) => edit(setRole)(e.target.value)}
            />
          </Field>
        </div>
        <Field
          label={t('agent.styleLabel')}
          hint={t('agent.styleHint')}
          error={styleError}
          action={inline ? (
            <button
              type="button"
              className="nx-agents-expand"
              aria-pressed={expandedStyle}
              onClick={() => setExpandedStyle((v) => !v)}
            >
              {expandedStyle ? <IFullscreenExit /> : <IFullscreen />}
              {t(expandedStyle ? 'agent.compactPrompt' : 'agent.expandPrompt')}
            </button>
          ) : undefined}
        >
          <textarea
            className="nx-input nx-agents-style nx-scroll"
            data-expanded={expandedStyle || undefined}
            aria-label={t('agent.styleLabel')}
            aria-invalid={styleError ? true : undefined}
            rows={inline ? 7 : 5}
            value={systemPrompt}
            placeholder={t('agent.stylePh')}
            onBlur={() => setTouchedStyle(true)}
            onChange={(e) => { setTouchedStyle(true); edit(setSystemPrompt)(e.target.value) }}
          />
        </Field>
        <Field label={t('agent.bioLabel')} hint={t('agent.bioHint')}>
          <textarea
            className="nx-input nx-agents-bio nx-scroll"
            aria-label={t('agent.bioLabel')}
            rows={2}
            value={bio}
            placeholder={t('agent.bioPh')}
            onChange={(e) => edit(setBio)(e.target.value)}
          />
        </Field>
        <div className="nx-agents-two">
          <Field label={t('agent.runsOnLabel')} hint={t('agent.runsOnHint')}>
            <Pick label={t('agent.runsOnLabel')} value={computerId} choices={computerChoices} onChange={changeComputer} />
          </Field>
          {selected && selected.kind !== 'cloud' && (
            <Field label={t('agent.engineLabel')} hint={t('agent.engineHint')}>
              <Pick
                label={t('agent.engineLabel')}
                value={engineChoice}
                onChange={changeEngine}
                choices={[
                  { key: INHERIT_ENGINE, label: t('agent.engineInherit', { engine: engineLabel(advertised[0]) }) },
                  ...advertised.map((id) => ({ key: id, label: engineLabel(id) })),
                ]}
              />
            </Field>
          )}
        </div>
        {offline && (
          <div className="nx-agents-repair">
            <span>{t('agent.computerOfflineMsg', { name: selected.name })}</span>
            {repair.error
              ? <ErrorLine message={repair.error} />
              : repair.code ? <CopyCode value={pairCommand(repair.code)} /> : <Pending>{t('me.generating')}</Pending>}
          </div>
        )}
        {isByoa && engineId === 'claude' && (profiles.length > 0 || providerProfile) && (
          <Field label={t('agent.providerLabel')} hint={t('agent.providerHint')}>
            <Pick
              label={t('agent.providerLabel')}
              value={providerProfile}
              onChange={changeProvider}
              choices={[
                { key: '', label: t('agent.providerDefault') },
                ...profiles.map((p) => ({ key: p.id, label: p.label })),
                ...(providerProfile && !profile ? [{ key: providerProfile, label: t('agent.providerMissing', { id: providerProfile }), disabled: true }] : []),
              ]}
            />
          </Field>
        )}
        <Field
          label={isByoa ? t('agent.modelLabelByoa') : t('agent.modelLabel')}
          hint={isByoa ? [t('agent.modelHintByoaCatalog'), catalogNotice].filter(Boolean).join(' ') : t('agent.modelHintCloud')}
        >
          {isByoa ? (
            <Combobox
              label={t('agent.modelLabelByoa')}
              value={model}
              onChange={edit(setModel)}
              options={choices('big')}
              searchPlaceholder={t('agent.searchModels')}
              allowCustom={custom}
              customLabel={(m) => t('agent.useCustomModel', { model: m })}
              unlistedOption={(m) => resolveUnlistedModelOption(catalog, m)}
            />
          ) : (
            <input className="nx-input nx-mono" aria-label={t('agent.modelLabel')} value={model} placeholder={t('agent.defaultPh')} spellCheck={false} onChange={(e) => edit(setModel)(e.target.value)} />
          )}
        </Field>
        {showFastMode && (
          <label className="nx-agents-check">
            <input
              type="checkbox"
              checked={fastModeSupported && nativeFastMode}
              disabled={!fastModeSupported}
              onChange={(e) => edit(setNativeFastMode)(e.target.checked)}
            />
            <span className="nx-agents-check__text">
              <span>{t('agent.nativeFastModeLabel')}</span>
              <span className="nx-agents-hint">
                {fastModeSupported
                  ? t(engineId === 'claude' ? 'agent.nativeFastModeClaudeHint' : 'agent.nativeFastModeCodexHint')
                  : t(engineId === 'claude' ? 'agent.nativeFastModeClaudeUnsupported' : 'agent.nativeFastModeUnsupported')}
              </span>
            </span>
          </label>
        )}
        {isByoa && (!catalog || catalog.fastModelScope === 'agent') && (
          <Field label={t('agent.fastLabelByoa')} hint={[t('agent.fastHintByoaCatalog'), catalogNotice].filter(Boolean).join(' ')}>
            <Combobox
              label={t('agent.fastLabelByoa')}
              value={fastModel}
              onChange={edit(setFastModel)}
              options={choices('small')}
              searchPlaceholder={t('agent.searchModels')}
              allowCustom={custom}
              customLabel={(m) => t('agent.useCustomModel', { model: m })}
              unlistedOption={(m) => resolveUnlistedModelOption(catalog, m)}
            />
          </Field>
        )}
        {err && <p className="nx-agents-error" role="alert">{err}</p>}
        {editing && inline && (
          <div className="nx-agents-danger">
            {firingConfirm ? (
              <div ref={fireRef} className="nx-agents-danger-confirm" role="region" aria-label={t('agents.offboardTitle', { name: agent.name })}>
                <b className="nx-agents-danger-confirm__title">{t('agents.offboardTitle', { name: agent.name })}</b>
                <p className="nx-agents-danger-confirm__body">{t('agents.offboardBody1', { name: agent.name })}</p>
                <p className="nx-agents-danger-confirm__body nx-agents-quiet">{t('agents.offboardBody2')}</p>
                {fireError && <p className="nx-agents-error" role="alert">{fireError}</p>}
                <div className="nx-agents-danger-confirm__actions">
                  <button
                    type="button"
                    className="nx-btn nx-btn--outline nx-btn--sm"
                    disabled={firing}
                    onClick={() => { setFiringConfirm(false); setFireError(null) }}
                  >
                    {t('common.cancel')}
                  </button>
                  <button
                    type="button"
                    className="nx-btn nx-confirm__go nx-btn--sm"
                    disabled={firing}
                    aria-busy={firing || undefined}
                    onClick={() => void confirmFire()}
                  >
                    {firing && <Spinner />}
                    {t('agents.offboard', { name: agent.name })}
                  </button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className="nx-btn nx-btn--danger nx-btn--block nx-agents-offboard"
                disabled={busy}
                onClick={() => { setFireError(null); setFiringConfirm(true) }}
              >
                <IExit />
                {t('agents.offboard', { name: agent.name })}
              </button>
            )}
          </div>
        )}
      </div>
      {pendingLeave ? (
        <div className="nx-agents-editor__foot nx-agents-editor__foot--discard" role="alert">
          <span className="nx-agents-editor__discard-text">{t('agents.discard')}</span>
          <div className="nx-agents-editor__discard-acts">
            <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={() => setPendingLeave(null)}>
              {t('agents.keepEditing')}
            </button>
            <button
              type="button"
              className="nx-btn nx-confirm__go nx-btn--sm"
              onClick={() => {
                const proceed = pendingLeave
                setPendingLeave(null)
                proceed()
              }}
            >
              {t('agents.discardAction')}
            </button>
          </div>
        </div>
      ) : (
        <div className="nx-agents-editor__foot">
          <button type="button" className="nx-btn nx-btn--outline" disabled={busy || firing} onClick={() => requestLeave(onCancel)}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="nx-btn nx-btn--primary" disabled={busy || firing || !canSubmit} aria-busy={busy || undefined}>
            {busy && <Spinner />}
            {editing ? t('agent.saveChanges') : t('agent.createAgent')}
          </button>
        </div>
      )}
    </form>
  )
}
