import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from 'react'
import { api } from '@/api/client'
import { fastModeAvailable } from '@/lib/agent-fast-mode'
import { catalogTrust, engineModelChoices } from '@/lib/engine-model-choices'
import { engineLabel } from '@/lib/engines'
import { useT } from '@/lib/i18n'
import { isNativePlatform } from '@/lib/native'
import { useAuth } from '@/stores/auth'
import { useComputers } from '@/stores/computers'
import { useParticipants } from '@/stores/participants'
import type { EngineId, Participant } from '@/types'
import { ConfirmDialog } from '../../chat/RoomDialogs'
import { haptic } from '../../haptics'
import { Avatar } from '../../ui/Avatar'
import { Combobox } from '../../ui/Combobox'
import { Dialog, Menu, Spinner, useMenu } from '../../ui/primitives'
import { ICheck, IChevronDown, IComputer, ISpark } from '../../ui/icons'
import { pairCommand } from '../me/computerOps'
import { CopyCode, errorText, ErrorLine, ICloud, IServer, Pending } from '../me/parts'
import { INHERIT_ENGINE, initialEngineChoice, savePlan } from './model'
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

function Field({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="nx-field">
      <span className="nx-field__label">{label}</span>
      {children}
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
 * Create (`agent` null) or edit an agent. `onSaved` runs inside the save, so
 * the button spins until the roster shows the result. `guard` answers whether
 * the dialog may close: never while saving, and after a confirm once edited.
 */
export function AgentEditor({ agent, onCancel, onSaved, guard }: {
  agent: Participant | null
  onCancel: () => void
  onSaved: (id: string) => Promise<void>
  guard: MutableRefObject<(() => boolean) | null>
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
  const [discarding, setDiscarding] = useState(false)
  const [repair, setRepair] = useState<{ code: string | null; error: string | null }>({ code: null, error: null })
  const [requestId] = useState(newRequestId)
  const edited = useRef(false)
  const edit = <V,>(set: (v: V) => void) => (v: V) => { edited.current = true; set(v) }

  const isFreeTier = useAuth((s) => s.companies.find((c) => c.id === s.activeCompanyId)?.tier) === 'free'
  const computersById = useComputers((s) => s.byId)
  const computers = useMemo(() => Object.values(computersById)
    .sort((a, b) => (a.kind === 'cloud' ? 0 : 1) - (b.kind === 'cloud' ? 0 : 1) || a.name.localeCompare(b.name)), [computersById])
  const cloud = computers.find((c) => c.kind === 'cloud')
  const firstByoa = computers.find((c) => c.kind !== 'cloud')
  const [computerId, setComputerId] = useState(agent?.computerId ?? (isFreeTier ? firstByoa?.id : cloud?.id) ?? '')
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
    return pinned ? [{ ...options[0], hint: pinned }, ...options.slice(1)] : options
  }
  const catalogNotice = !isByoa ? null
    : catalog?.stale ? t('agent.modelCatalogStale')
      : trust === 'guessed' ? t('agent.modelCatalogGuessed')
        : trust === 'unverified' ? t('agent.modelCatalogUnverified')
          : null

  useEffect(() => { void useComputers.getState().refresh() }, [])
  useEffect(() => {
    if (!agent || engineTouched.current) return
    const host = agent.computerId ? computersById[agent.computerId] : undefined
    if (host) setEngineChoice(initialEngineChoice(agent, host))
  }, [agent, computersById])
  useEffect(() => {
    if (computerId) return
    const start = isFreeTier ? firstByoa : cloud
    if (!start) return
    setComputerId(start.id)
    setEngineChoice(INHERIT_ENGINE)
  }, [cloud, firstByoa, computerId, isFreeTier])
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
    guard.current = () => {
      if (busy) return false
      if (!edited.current) return true
      setDiscarding(true)
      return false
    }
    return () => { guard.current = null }
  })

  const clearModelPins = () => {
    setModel('')
    setFastModel('')
    setNativeFastMode(false)
  }
  const changeComputer = (id: string) => {
    if (id === computerId) return
    edited.current = true
    engineTouched.current = true
    setComputerId(id)
    setProviderProfile('')
    setEngineChoice(INHERIT_ENGINE)
    clearModelPins()
  }
  const changeEngine = (choice: string) => {
    if (choice === engineChoice) return
    edited.current = true
    engineTouched.current = true
    setEngineChoice(choice)
    setProviderProfile('')
    clearModelPins()
  }
  const changeProvider = (id: string) => {
    edited.current = true
    setProviderProfile(id)
    if (id) { engineTouched.current = true; setEngineChoice('claude') }
    clearModelPins()
  }

  const submit = async () => {
    setErr(null)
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
      edited.current = false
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
    if (!agent) return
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
    <>
      <form className="nx-agents-editor" onSubmit={(e) => { e.preventDefault(); void submit() }}>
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
                  <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" disabled={painting} aria-busy={painting || undefined} onClick={() => void paint()}>
                    {painting ? <Spinner /> : <ISpark />}
                    {avatarUrl ? t('agent.regenerate') : t('agent.generateAi')}
                  </button>
                  {avatarUrl && !painting && (
                    <button type="button" className="nx-btn nx-btn--sm" onClick={() => edit(setAvatarUrl)(null)}>{t('agent.clearPortrait')}</button>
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
            <Field label={t('agent.nameLabel')} hint={t('agent.nameHint')}>
              <input className="nx-input" aria-label={t('agent.nameLabel')} value={name} placeholder={t('agent.namePh')} onChange={(e) => edit(setName)(e.target.value)} />
            </Field>
            <Field label={t('agent.roleLabel')} hint={t('agent.roleHint')}>
              <input className="nx-input" aria-label={t('agent.roleLabel')} value={role} placeholder={t('agent.rolePh')} onChange={(e) => edit(setRole)(e.target.value)} />
            </Field>
          </div>
          <Field label={t('agent.styleLabel')} hint={t('agent.styleHint')}>
            <textarea className="nx-input nx-agents-style" aria-label={t('agent.styleLabel')} rows={5} value={systemPrompt} placeholder={t('agent.stylePh')} onChange={(e) => edit(setSystemPrompt)(e.target.value)} />
          </Field>
          <Field label={t('agent.bioLabel')} hint={t('agent.bioHint')}>
            <textarea className="nx-input" aria-label={t('agent.bioLabel')} rows={2} value={bio} placeholder={t('agent.bioPh')} onChange={(e) => edit(setBio)(e.target.value)} />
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
              />
            </Field>
          )}
          {err && <p className="nx-agents-error" role="alert">{err}</p>}
        </div>
        <div className="nx-agents-editor__foot">
          <button type="button" className="nx-btn nx-btn--outline" onClick={onCancel}>{t('common.cancel')}</button>
          <button type="submit" className="nx-btn nx-btn--primary" disabled={busy || !name.trim() || !systemPrompt.trim()} aria-busy={busy || undefined}>
            {busy && <Spinner />}
            {editing ? t('agent.saveChanges') : t('agent.createAgent')}
          </button>
        </div>
      </form>
      <ConfirmDialog
        open={discarding}
        title={t('agents.discardTitle')}
        body={t('agents.discard')}
        action={t('agents.discardAction')}
        onClose={() => setDiscarding(false)}
        onConfirm={() => {
          edited.current = false
          onCancel()
        }}
      />
    </>
  )
}

/** Create (`agent` null) or edit an agent inside a dialog, guarding unsaved edits. */
export function AgentEditorDialog({ open, agent, onClose, onSaved }: {
  open: boolean
  agent: Participant | null
  onClose: () => void
  onSaved: (id: string) => Promise<void>
}) {
  const t = useT()
  const guard = useRef<(() => boolean) | null>(null)
  const lastTitle = useRef('')
  if (open) lastTitle.current = agent ? t('agent.editAgent', { name: agent.name }) : t('agent.newAgent')
  const tryClose = useCallback(() => {
    if (guard.current?.() === false) return
    onClose()
  }, [onClose])
  return (
    <Dialog open={open} onClose={tryClose} title={lastTitle.current}>
      {open && <AgentEditor key={agent?.id ?? 'new'} agent={agent} onCancel={tryClose} onSaved={onSaved} guard={guard} />}
    </Dialog>
  )
}
