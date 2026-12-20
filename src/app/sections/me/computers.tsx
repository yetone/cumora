/**
 * Computers: where agents run. Cumora Cloud is built in; a paired machine
 * reports its engines through its own daemon, so everything shown for a
 * machine comes from that machine, never from a scan of the device showing
 * this page.
 */
import { memo, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { api } from '@/api/client'
import { catalogTrust, engineModelChoices, resolveModelLabel, resolveUnlistedModelOption } from '@/lib/engine-model-choices'
import { ENGINE_BIN, RUNNABLE_ENGINES, RUNNABLE_ENGINE_IDS, engineLabel, type RunnableEngineId } from '@/lib/engines'
import { useT, type MessageKey } from '@/lib/i18n'
import { useAuth } from '@/stores/auth'
import { useComputers } from '@/stores/computers'
import { usePairingCodes } from '@/stores/pairing-codes'
import { useParticipants } from '@/stores/participants'
import type { Computer, ComputerKind, DetectedEngine, EngineId, Participant } from '@/types'
import { ConfirmDialog } from '../../chat/RoomDialogs'
import { haptic } from '../../haptics'
import { useLastPresent } from '../../hooks'
import { getRoute, type Route } from '../../router'
import { Combobox } from '../../ui/Combobox'
import { Dialog, IconButton, Menu, Segmented, Spinner, useMenu } from '../../ui/primitives'
import { IComputer, IMore, IPlus, ITrash } from '../../ui/icons'
import {
  Advanced, Badge, Block, closeSheet, CopyCode, count, DisclosureRow, ErrorLine, errorText, Finding, ICloud, IServer, List,
  OffOnRow, openSheet, Pending, PopUp, Row, SkeletonRows, Status, type Tone,
} from './parts'
import {
  applyCodingTimeouts, applyCompatibility, applyNetworkAccess, compatState, DAEMON_COMMAND, disconnectGithubAuth,
  githubAuthState, networkState, pairCommand, pollGithubAuthJob, pollPendingMode, rescanEngines,
  runEngineUpdate, supportsGithubAuth, supportsNetworkMode,
} from './computerOps'
import { CODING_DEFAULT_MAX_RUNTIME_SEC } from '../../../../shared/coding'
import type { GithubAuthJob } from '../../../../shared/github-auth'

/** The order people look for engines in; anything unknown goes last. */
const CLI_ORDER = ['claude', 'cursor', 'codex', 'grok', 'opencode', 'pi', 'gemini', 'qwen', 'zcode', 'maka', 'omp', 'hermes']

const STATUS: Record<string, { tone: Tone; label: MessageKey }> = {
  online: { tone: 'ok', label: 'me.computers.status.online' },
  busy: { tone: 'wait', label: 'me.computers.status.busy' },
  offline: { tone: 'idle', label: 'me.computers.status.offline' },
}

/** What the machine's daemon reported. Daemons from before engine detection
 *  only sent ids, so those become rows without a path. */
function engineRows(c: Computer): DetectedEngine[] {
  const rows = c.detectedEngines && c.detectedEngines.length > 0
    ? c.detectedEngines
    : c.availableEngines.map((id): DetectedEngine => ({ id, bin: ENGINE_BIN[id] ?? id, path: null }))
  const rank = (id: string) => {
    const i = CLI_ORDER.indexOf(id)
    return i === -1 ? CLI_ORDER.length : i
  }
  return [...rows].sort((a, b) => rank(a.id) - rank(b.id))
}

/** Engines Cumora can drive; the rest are detected but cannot run agents. */
function runnable(id: string): EngineId | null {
  return RUNNABLE_ENGINE_IDS.has(id) && id !== 'managed' ? (id as EngineId) : null
}

/** Agents per computer id; '' collects agents with no computer (cloud). */
function agentCounts(byId: Record<string, Participant>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const p of Object.values(byId)) {
    if (p.kind !== 'agent' || p.departedAt) continue
    const key = p.computerId ?? ''
    out[key] = (out[key] ?? 0) + 1
  }
  return out
}

function KindIcon({ kind }: { kind: ComputerKind }) {
  return <span className="nx-me-tile">{kind === 'cloud' ? <ICloud /> : kind === 'vps' ? <IServer /> : <IComputer />}</span>
}

function EngineRow({ c, row, updating, onUpdate }: {
  c: Computer
  row: DetectedEngine
  updating: string | null
  onUpdate: (engine: string) => void
}) {
  const t = useT()
  const id = runnable(row.id)
  const defaults = id ? c.engineDefaults?.[id] : undefined
  const main = defaults?.model?.trim()
  const fast = defaults?.fastModel?.trim()
  const mainLabel = main ? resolveModelLabel(row.modelCatalog, main) : null
  const fastLabel = fast ? resolveModelLabel(row.modelCatalog, fast) : null
  const versions = [
    row.version ? t('me.engines.installed', { version: row.version }) : t('me.engines.unknown'),
    row.latest ? t('me.engines.latest', { version: row.latest }) : null,
    !row.outdated && row.latest && row.version === row.latest ? t('me.engines.current') : null,
  ].filter(Boolean).join(' · ')
  const key = `${c.id}:${row.id}`
  return (
    <div className="nx-me-engine">
      <Row
        find={false}
        label={(
          <>
            {engineLabel(row.id)}
            {row.outdated && <Badge tone="wait">{t('me.engines.updateAvailable')}</Badge>}
            {/* Two different things: "not used" is a supported engine refused
                here for a reason the operator can fix; "detected only" means
                Cumora has no adapter for it at all. */}
            {row.blockedReason ? <Badge tone="bad">{t('me.engines.blocked')}</Badge> : !id && <Badge>{t('me.engines.detectOnly')}</Badge>}
          </>
        )}
        hint={(
          <>
            <span className="nx-mono">{row.path ? `${row.bin} · ${row.path}` : row.bin}</span>
            {(row.version || row.latest) && <span className="nx-me-row__line">{versions}</span>}
            {row.blockedReason && <span className="nx-me-row__line nx-me-row__bad">{t('me.engines.blockedReason', { reason: row.blockedReason })}</span>}
            {id && (
              <span className="nx-me-row__line">
                {mainLabel || fastLabel
                  ? [mainLabel, fastLabel && t('me.engines.fast', { model: fastLabel })].filter(Boolean).join(' · ')
                  : t('me.engines.modelsDefault')}
              </span>
            )}
          </>
        )}
      >
        <span className="nx-me-acts">
          {id && (
            <button type="button" className="nx-me-btn" onClick={() => openSheet(getRoute(), 'models', { of: c.id, engine: row.id })}>
              {t('me.engines.configure')}
            </button>
          )}
          {row.updateCommand && row.outdated && (
            <button type="button" className="nx-me-btn" disabled={updating !== null} onClick={() => onUpdate(row.id)}>
              {updating === key && <Spinner />}
              {t(updating === key ? 'me.engines.updating' : 'me.engines.update')}
            </button>
          )}
        </span>
      </Row>
      {row.updateCommand && (
        <div className="nx-me-engine__update">
          {/* The button runs the update on that machine; the command is for
              anyone who would rather run it there by hand. */}
          <p className="nx-me-note">{t('me.engines.runOn', { name: c.name })}</p>
          <CopyCode value={row.updateCommand} />
        </div>
      )}
    </div>
  )
}

/** GitHub account status and sign-in/disconnect controls for BYOA Coding Machines. */
function GithubAccountRow({ c, onNotice }: { c: Computer; onNotice: (message: string) => void }) {
  const t = useT()
  const supported = supportsGithubAuth(c)
  const gh = githubAuthState(c)
  const [disconnecting, setDisconnecting] = useState(false)
  const [confirmDisconnect, setConfirmDisconnect] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const offline = c.status === 'offline'

  if (!supported) {
    return (
      <List>
        <Row
          find={false}
          label={t('me.github.title')}
          hint={t('me.github.updateRequiredHint')}
        >
          <span className="nx-me-acts">
            <Badge tone="wait">{t('me.computers.daemonUpdateRequired')}</Badge>
          </span>
        </Row>
      </List>
    )
  }

  const sourceLabel = gh.source === 'device'
    ? t('me.github.source.device')
    : gh.source === 'pat'
      ? t('me.github.source.pat')
      : t('me.github.source.hostGh')

  const badge = gh.state === 'connected'
    ? <Badge tone="ok">{`@${gh.login ?? '?'} · ${sourceLabel}`}</Badge>
    : gh.state === 'invalid'
      ? <Badge tone="bad">{t('me.github.invalidBadge')}</Badge>
      : <Badge>{t('me.github.notConnectedBadge')}</Badge>

  const hint = gh.state === 'invalid' && gh.error
    ? (
      <>
        <span className="nx-me-row__line nx-me-row__bad">{gh.error}</span>
        <span className="nx-me-row__line">{t('me.github.hint')}</span>
      </>
    )
    : gh.state === 'connected' && gh.error
      ? (
        <>
          <span className="nx-me-row__line">{gh.error}</span>
          <span className="nx-me-row__line">{t('me.github.hint')}</span>
        </>
      )
      : t('me.github.hint')

  const disconnect = async () => {
    setDisconnecting(true)
    setError(null)
    try {
      const message = await disconnectGithubAuth(c, t)
      haptic('success')
      onNotice(message)
    } catch (e) {
      haptic('error')
      setError(errorText(e))
    } finally {
      setDisconnecting(false)
    }
  }

  return (
    <List>
      <Row
        find={false}
        label={(
          <>
            {t('me.github.title')}
            {badge}
          </>
        )}
        hint={hint}
      >
        <span className="nx-me-acts">
          <button
            type="button"
            className="nx-me-btn"
            disabled={offline || disconnecting}
            onClick={() => openSheet(getRoute(), 'github', { of: c.id })}
          >
            {gh.state === 'connected' ? t('me.github.switch') : t('me.github.connect')}
          </button>
          {gh.managed && (
            <button
              type="button"
              className="nx-me-btn"
              disabled={offline || disconnecting}
              onClick={() => setConfirmDisconnect(true)}
            >
              {disconnecting && <Spinner />}
              {t('me.github.disconnect')}
            </button>
          )}
        </span>
      </Row>
      {error && <ErrorLine message={error} />}
      <ConfirmDialog
        open={confirmDisconnect}
        title={t('me.github.disconnectTitle')}
        body={t('me.github.disconnectConfirm', { name: c.name })}
        action={t('me.github.disconnect')}
        onClose={() => setConfirmDisconnect(false)}
        onConfirm={disconnect}
      />
    </List>
  )
}

const CODING_IDLE_TIMEOUT_PRESETS: ReadonlyArray<{ key: string; sec: number | null; label: MessageKey }> = [
  { key: 'off', sec: null, label: 'me.codingTimeouts.offDefault' },
  { key: '300', sec: 300, label: 'me.codingTimeouts.min5' },
  { key: '600', sec: 600, label: 'me.codingTimeouts.min10' },
  { key: '900', sec: 900, label: 'me.codingTimeouts.min15' },
  { key: '1800', sec: 1800, label: 'me.codingTimeouts.min30' },
  { key: '3600', sec: 3600, label: 'me.codingTimeouts.min60' },
]

const CODING_MAX_RUNTIME_PRESETS: ReadonlyArray<{ key: string; sec: number | null; label: MessageKey }> = [
  { key: '900', sec: 900, label: 'me.codingTimeouts.min15' },
  { key: '1800', sec: 1800, label: 'me.codingTimeouts.min30' },
  { key: 'default', sec: null, label: 'me.codingTimeouts.min45Default' },
  { key: '3600', sec: 3600, label: 'me.codingTimeouts.min60' },
  { key: '7200', sec: 7200, label: 'me.codingTimeouts.hour2' },
  { key: '14400', sec: 14400, label: 'me.codingTimeouts.hour4' },
]

/** Host-wide sandbox toggles and coding session timeout settings for one computer. */
function Compatibility({ c, onNotice }: { c: Computer; onNotice: (message: string) => void }) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [asking, setAsking] = useState<boolean | null>(null)
  const shown = useLastPresent(asking)
  const [netBusy, setNetBusy] = useState(false)
  const [netError, setNetError] = useState<string | null>(null)
  const [askingNet, setAskingNet] = useState<boolean | null>(null)
  const shownNet = useLastPresent(askingNet)
  const [timeoutBusy, setTimeoutBusy] = useState(false)
  const [timeoutError, setTimeoutError] = useState<string | null>(null)
  const mode = compatState(c)
  const net = networkState(c)
  const netSupported = supportsNetworkMode(c)
  const idleSec = c.codingIdleTimeoutSec ?? null
  const maxSec = c.codingMaxRuntimeSec ?? null
  const idleKey = idleSec === null ? 'off' : String(idleSec)
  const maxKey = maxSec === null || maxSec === CODING_DEFAULT_MAX_RUNTIME_SEC ? 'default' : String(maxSec)
  const timeoutsChanged = idleSec !== null || (maxSec !== null && maxSec !== CODING_DEFAULT_MAX_RUNTIME_SEC)

  const idleItems = useMemo(() => {
    const items = CODING_IDLE_TIMEOUT_PRESETS.map((p) => ({ key: p.key, label: t(p.label) }))
    if (idleSec !== null && !CODING_IDLE_TIMEOUT_PRESETS.some((p) => p.sec === idleSec)) {
      items.push({ key: String(idleSec), label: t('me.codingTimeouts.customMinutes', { count: Math.round(idleSec / 60) }) })
    }
    return items
  }, [idleSec, t])

  const maxItems = useMemo(() => {
    const items = CODING_MAX_RUNTIME_PRESETS.map((p) => ({ key: p.key, label: t(p.label) }))
    if (maxSec !== null && maxSec !== CODING_DEFAULT_MAX_RUNTIME_SEC && !CODING_MAX_RUNTIME_PRESETS.some((p) => p.sec === maxSec)) {
      items.push({ key: String(maxSec), label: t('me.codingTimeouts.customMinutes', { count: Math.round(maxSec / 60) }) })
    }
    return items
  }, [maxSec, t])
  const toggle = async (enabled: boolean) => {
    setBusy(true)
    setError(null)
    try {
      onNotice(await applyCompatibility(c, enabled, t, onNotice))
    } catch (e) {
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const toggleNetwork = async (enabled: boolean) => {
    setNetBusy(true)
    setNetError(null)
    try {
      onNotice(await applyNetworkAccess(c, enabled, t))
    } catch (e) {
      setNetError(errorText(e))
    } finally {
      setNetBusy(false)
    }
  }
  const saveTimeouts = async (nextIdleSec: number | null, nextMaxSec: number | null) => {
    setTimeoutBusy(true)
    setTimeoutError(null)
    try {
      onNotice(await applyCodingTimeouts(c, { idleTimeoutSec: nextIdleSec, maxRuntimeSec: nextMaxSec }, t))
      haptic('success')
    } catch (e) {
      haptic('error')
      setTimeoutError(errorText(e))
    } finally {
      setTimeoutBusy(false)
    }
  }
  return (
    <Advanced changed={mode.on || net.on || timeoutsChanged}>
      <List>
        {!netSupported && !net.on ? (
          <Row label={t('me.network.title')} hint={t('me.network.updateRequiredHint')}>
            <span className="nx-me-acts">
              <Badge tone="wait">{t('me.computers.daemonUpdateRequired')}</Badge>
            </span>
          </Row>
        ) : (
          <OffOnRow
            label={t('me.network.title')}
            hint={t('me.network.hint')}
            on={net.on}
            busy={netBusy}
            error={netError}
            onChange={setAskingNet}
          />
        )}
        <OffOnRow
          label={t('me.compat.title')}
          hint={t('me.compat.hint')}
          on={mode.on}
          busy={busy}
          error={error}
          onChange={setAsking}
        />
        <Row
          find={false}
          label={t('me.codingTimeouts.idleTitle')}
          hint={t('me.codingTimeouts.idleHint')}
        >
          {timeoutBusy && <Spinner />}
          <PopUp
            label={t('me.codingTimeouts.idleTitle')}
            value={idleKey}
            disabled={timeoutBusy}
            items={idleItems}
            onChange={(key) => {
              const nextIdle = key === 'off' ? null : Number(key)
              void saveTimeouts(nextIdle, maxSec)
            }}
          />
        </Row>
        <Row
          find={false}
          label={t('me.codingTimeouts.maxTitle')}
          hint={t('me.codingTimeouts.maxHint')}
        >
          {timeoutBusy && <Spinner />}
          <PopUp
            label={t('me.codingTimeouts.maxTitle')}
            value={maxKey}
            disabled={timeoutBusy}
            items={maxItems}
            onChange={(key) => {
              const nextMax = key === 'default' ? null : Number(key)
              void saveTimeouts(idleSec, nextMax)
            }}
          />
        </Row>
        {timeoutError && <ErrorLine message={timeoutError} />}
      </List>
      <ConfirmDialog
        open={askingNet !== null}
        title={t('me.network.title')}
        body={t(shownNet ? 'me.network.confirmOn' : 'me.network.confirmOff', { name: c.name })}
        action={t(shownNet ? 'me.compat.turnOn' : 'me.compat.turnOff')}
        onClose={() => setAskingNet(null)}
        onConfirm={() => { if (askingNet !== null) void toggleNetwork(askingNet) }}
      />
      <ConfirmDialog
        open={asking !== null}
        title={t('me.compat.title')}
        body={t(shown ? 'me.compat.confirmOn' : 'me.compat.confirmOff', { name: c.name })}
        action={t(shown ? 'me.compat.turnOn' : 'me.compat.turnOff')}
        onClose={() => setAsking(null)}
        onConfirm={() => { if (asking !== null) void toggle(asking) }}
      />
    </Advanced>
  )
}

const ComputerRow = memo(function ComputerRow({ c, agents, open, onToggle, updating, setUpdating, onNotice }: {
  c: Computer
  agents: number
  open: boolean
  onToggle: () => void
  updating: string | null
  setUpdating: (key: string | null) => void
  onNotice: (message: string) => void
}) {
  const t = useT()
  const menu = useMenu()
  const [detecting, setDetecting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [removing, setRemoving] = useState(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])
  const cloud = c.kind === 'cloud'
  const rows = cloud ? [] : engineRows(c)
  const status = STATUS[c.status] ?? STATUS.offline
  const mode = compatState(c)
  const net = networkState(c)
  // The mode waits on a daemon restart that may need the owner's hand, so the
  // reason stays under the row whether or not the row is open.
  const waiting = mode.applying && c.daemonSupervised !== true
    ? c.status === 'offline' ? t('me.compat.offline')
      : c.daemonSupervised === false ? t('me.compat.manual', { command: DAEMON_COMMAND })
        : t('me.compat.unconfirmed')
    : null

  const refreshEngines = async () => {
    setDetecting(true)
    setError(null)
    try {
      await rescanEngines(c.id, t('me.computers.refreshTimedOut'))
    } catch (e) {
      if (alive.current) setError(errorText(e))
    } finally {
      if (alive.current) setDetecting(false)
    }
  }

  const remove = async () => {
    setError(null)
    await api.deleteComputer(c.id)
    await useComputers.getState().refresh()
  }

  const update = async (engine: string) => {
    setUpdating(`${c.id}:${engine}`)
    setError(null)
    try {
      const outcome = await runEngineUpdate(c.id, engine, t('me.engines.updateFailed'))
      if (outcome === 'waiting' && alive.current) setError(t('me.engines.updateWaiting', { name: c.name }))
    } catch (e) {
      if (alive.current) setError(errorText(e))
    } finally {
      setUpdating(null)
    }
  }

  const summary = [
    cloud ? c.availableEngines.map(engineLabel).join(', ') || null : null,
    !cloud && rows.length > 0 ? count(t, rows.length, 'me.computers.engineOne', 'me.computers.engines') : null,
    count(t, agents, 'me.computers.agentOne', 'me.computers.agents'),
    c.daemonVersion ? t('me.computers.daemon', { version: c.daemonVersion }) : null,
  ].filter(Boolean).join(' · ')

  const head = (
    <>
      <KindIcon kind={c.kind} />
      <span className="nx-me-row__text">
        <span className="nx-me-row__label">
          {c.name}
          <Status tone={status.tone}>{t(status.label)}</Status>
          {c.daemonOutdated && (
            <Badge tone="wait">
              {c.daemonVersion && c.latestDaemonVersion
                ? t('me.computers.updateTo', { from: c.daemonVersion, to: c.latestDaemonVersion })
                : t('me.computers.updateChip')}
            </Badge>
          )}
          {!cloud && (mode.applying || mode.active) && (
            <Badge tone={mode.applying ? 'wait' : 'bad'}>{t(mode.applying ? 'me.compat.applying' : 'me.compat.badge')}</Badge>
          )}
          {!cloud && !mode.active && (net.applying || net.active) && (
            <Badge tone="wait">{t(net.applying ? 'me.network.applying' : 'me.network.badge')}</Badge>
          )}
        </span>
        <span className="nx-me-row__hint">{summary}</span>
      </span>
    </>
  )

  if (cloud) return <Row find={false} label={head} />
  return (
    <>
      <DisclosureRow
        open={open}
        onToggle={onToggle}
        label={t('me.computers.engineList', { name: c.name })}
        controls={(
          <>
            {detecting && <Spinner />}
            <IconButton small label={t('me.computers.actions', { name: c.name })} onClick={(e) => menu.toggleFrom(e.currentTarget, 'end')}>
              <IMore />
            </IconButton>
            <Menu
              open={menu.open}
              anchor={menu.anchor}
              onClose={menu.close}
              entries={[
                { key: 'refresh', label: t('me.computers.refresh'), disabled: detecting, onSelect: () => void refreshEngines() },
                { key: 'reconnect', label: t('me.computers.reconnect'), onSelect: () => openSheet(getRoute(), 'repair', { of: c.id }) },
                'sep',
                { key: 'remove', label: t('me.computers.remove'), icon: <ITrash />, danger: true, onSelect: () => setRemoving(true) },
              ]}
            />
            <ConfirmDialog
              open={removing}
              title={t('me.computers.remove')}
              body={t('me.computers.removeConfirm', { name: c.name })}
              action={t('me.computers.remove')}
              onClose={() => setRemoving(false)}
              onConfirm={remove}
            />
          </>
        )}
      >
        {head}
      </DisclosureRow>
      {(detecting || error || waiting || open) && (
        <div className="nx-me-disc__body">
          {detecting && <Pending>{t('me.computers.refreshing', { name: c.name })}</Pending>}
          {error && <ErrorLine message={error} />}
          {waiting && <p className="nx-me-note">{waiting}</p>}
          {open && (
            <>
              {rows.length === 0
                ? <p className="nx-me-note">{t('me.engines.none')}</p>
                : (
                  <List>
                    {rows.map((row) => <EngineRow key={row.id} c={c} row={row} updating={updating} onUpdate={(e) => void update(e)} />)}
                  </List>
                )}
              <GithubAccountRow c={c} onNotice={onNotice} />
              <Compatibility c={c} onNotice={onNotice} />
            </>
          )}
        </div>
      )}
    </>
  )
})

/** Shown while any paired daemon is behind; it goes away on its own once the
 *  daemon restarts onto the latest version (the next heartbeat clears it). */
function DaemonNotice({ list }: { list: Computer[] }) {
  const t = useT()
  const outdated = list.filter((c) => c.daemonOutdated)
  if (outdated.length === 0) return null
  const one = outdated.length === 1 ? outdated[0] : null
  const latest = outdated.map((c) => c.latestDaemonVersion).find(Boolean) ?? null
  // A service daemon restarts through its supervisor; a foreground one has to
  // be stopped and run again. Daemons that do not say which get the restart
  // command, which explains itself when no service exists.
  const manual = outdated.filter((c) => c.daemonSupervised === false)
  const allManual = manual.length === outdated.length
  const names = (cs: Computer[]) => cs.map((c) => c.name).join(', ')
  const text = [
    one ? t('me.daemon.one', { name: one.name }) : t('me.daemon.many', { n: outdated.length, names: names(outdated) }),
    allManual ? t(one ? 'me.daemon.manual' : 'me.daemon.manualMany') : t(one ? 'me.daemon.restart' : 'me.daemon.restartMany'),
    !allManual && manual.length > 0 ? t('me.daemon.mixed', { names: names(manual) }) : null,
  ].filter(Boolean).join(' ')
  return (
    <List>
      <div className="nx-me-row" role="status">
        <i className="nx-me-dot nx-me-lead" data-s="wait" aria-hidden />
        <span className="nx-me-row__text">
          <span className="nx-me-row__label">
            {t('me.daemon.title')}
            {latest && <Badge tone="wait">{one?.daemonVersion ? `v${one.daemonVersion} → v${latest}` : `v${latest}`}</Badge>}
          </span>
          <span className="nx-me-row__hint">{text}</span>
          <CopyCode value={allManual ? DAEMON_COMMAND : `${DAEMON_COMMAND} --restart`} />
        </span>
      </div>
    </List>
  )
}

/** The add-computer command for `code`, with the engine and service choices
 *  that shape it; `waiting` stands in for the command until a code is there. */
export function PairOptions({ code, waiting }: { code: string | null; waiting?: ReactNode }) {
  const t = useT()
  const [engine, setEngine] = useState<RunnableEngineId>('claude')
  const [service, setService] = useState(true)
  // Without a flag the daemon picks Claude; any other default has to be named,
  // or auto-detection lets whichever engine is first on PATH win.
  const flags = (engine === 'claude' ? '' : ` --engine ${engine}`) + (service ? ' --install-service' : '')
  return (
    <>
      <List>
        <Row label={t('me.pair.engine')} hint={t('me.pair.engineHint')}>
          <PopUp
            label={t('me.pair.engine')}
            value={engine}
            onChange={setEngine}
            items={RUNNABLE_ENGINES.map((id) => ({ key: id, label: engineLabel(id) }))}
          />
        </Row>
        <OffOnRow label={t('me.pair.service')} hint={t('me.pair.serviceHint')} on={service} onChange={setService} />
      </List>
      {code ? <CopyCode value={pairCommand(code, flags)} /> : waiting}
    </>
  )
}

function PairBody() {
  const t = useT()
  const companyId = useAuth((s) => s.activeCompanyId)
  const code = usePairingCodes((s) => (s.companyId === companyId ? s.code : null))
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!companyId) return
    let live = true
    setError(null)
    // Another screen may have left a code in the shared store; read the
    // current one fresh. Requesting a code never rotates it.
    const version = usePairingCodes.getState().beginRequest(companyId, true)
    api.requestPairingCode().then(
      (r) => usePairingCodes.getState().setCodeIfCurrent(companyId, version, r.code),
      (e) => { if (live) setError(errorText(e)) },
    )
    // The code is a secret: it leaves memory with the dialog.
    return () => {
      live = false
      usePairingCodes.getState().clear()
    }
  }, [companyId, attempt])
  return (
    <div className="nx-form">
      <p className="nx-me-text">{t('me.pair.hint')}</p>
      <PairOptions
        code={error ? null : code}
        waiting={error ? <ErrorLine message={error} onRetry={() => setAttempt((n) => n + 1)} /> : <Pending>{t('me.generating')}</Pending>}
      />
      <p className="nx-me-note">{t('me.pair.codeNote')}</p>
      <div className="nx-form__actions">
        <button type="button" className="nx-btn nx-btn--primary" onClick={() => closeSheet('pair')}>{t('me.done')}</button>
      </div>
    </div>
  )
}

function RepairBody({ computer }: { computer: Computer }) {
  const t = useT()
  const [state, setState] = useState<{ code: string | null; error: string | null }>({ code: null, error: null })
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let live = true
    setState({ code: null, error: null })
    api.repairComputer(computer.id).then(
      (r) => { if (live) setState({ code: r.code, error: null }) },
      (e) => { if (live) setState({ code: null, error: errorText(e) }) },
    )
    return () => { live = false }
  }, [computer.id, attempt])
  return (
    <div className="nx-form">
      <p className="nx-me-text">{t('me.repair.hint', { name: computer.name })}</p>
      {state.error
        ? <ErrorLine message={state.error} onRetry={() => setAttempt((n) => n + 1)} />
        : state.code ? <CopyCode value={pairCommand(state.code)} /> : <Pending>{t('me.generating')}</Pending>}
      <div className="nx-form__actions">
        <button type="button" className="nx-btn nx-btn--primary" onClick={() => closeSheet('repair')}>{t('me.done')}</button>
      </div>
    </div>
  )
}

function GithubAuthBody({ computer, onNotice }: { computer: Computer; onNotice: (message: string) => void }) {
  const t = useT()
  const supported = supportsGithubAuth(computer)
  const [method, setMethod] = useState<'device' | 'pat'>('device')
  const [deviceJob, setDeviceJob] = useState<GithubAuthJob | null>(null)
  const [deviceBusy, setDeviceBusy] = useState(false)
  const [deviceError, setDeviceError] = useState<string | null>(null)
  const [patToken, setPatToken] = useState('')
  const [patBusy, setPatBusy] = useState(false)
  const [patError, setPatError] = useState<string | null>(null)
  const activeAbort = useRef<AbortController | null>(null)
  const activeJobId = useRef<string | null>(null)

  const abortActiveJob = (notifyServer: boolean) => {
    activeAbort.current?.abort()
    activeAbort.current = null
    const id = activeJobId.current
    activeJobId.current = null
    if (notifyServer && id) {
      void api.cancelComputerGithubAuthJob(computer.id, id).catch(() => {})
    }
  }

  useEffect(() => () => {
    abortActiveJob(true)
  }, [computer.id])

  if (!supported) {
    return (
      <div className="nx-form">
        <p className="nx-me-text">{t('me.github.updateRequiredHint')}</p>
        <div className="nx-form__actions">
          <button type="button" className="nx-btn nx-btn--primary" onClick={() => closeSheet('github')}>{t('me.done')}</button>
        </div>
      </div>
    )
  }

  const switchMethod = (next: 'device' | 'pat') => {
    if (next === method) return
    abortActiveJob(true)
    setDeviceJob(null)
    setDeviceBusy(false)
    setDeviceError(null)
    setPatBusy(false)
    setPatError(null)
    setMethod(next)
  }

  const startDevice = async () => {
    abortActiveJob(true)
    const controller = new AbortController()
    activeAbort.current = controller
    setDeviceBusy(true)
    setDeviceError(null)
    setDeviceJob(null)
    try {
      const { job } = await api.startComputerGithubDeviceAuth(computer.id)
      if (controller.signal.aborted) {
        void api.cancelComputerGithubAuthJob(computer.id, job.id).catch(() => {})
        return
      }
      activeJobId.current = job.id
      setDeviceJob(job)
      const final = await pollGithubAuthJob(computer.id, job.id, {
        mode: 'device',
        signal: controller.signal,
        pollMs: 1500,
        timeoutMessage: t('me.github.timedOut'),
        onUpdate: (next) => { if (!controller.signal.aborted) setDeviceJob(next) },
      })
      if (controller.signal.aborted) return
      activeJobId.current = null
      if (final.status === 'succeeded') {
        haptic('success')
        onNotice(t('me.github.connectedNotice', { login: final.login ?? 'GitHub', name: computer.name }))
        closeSheet('github')
      } else if (final.status === 'failed') {
        haptic('error')
        setDeviceError(final.error || t('me.github.failed'))
      }
    } catch (e) {
      if (!controller.signal.aborted) {
        haptic('error')
        setDeviceError(errorText(e))
      }
    } finally {
      if (activeAbort.current === controller) activeAbort.current = null
      if (!controller.signal.aborted) setDeviceBusy(false)
    }
  }

  const submitPat = async (e: React.FormEvent) => {
    e.preventDefault()
    const trimmed = patToken.trim()
    if (!trimmed) return
    abortActiveJob(true)
    const controller = new AbortController()
    activeAbort.current = controller
    setPatBusy(true)
    setPatError(null)
    try {
      const { job } = await api.submitComputerGithubPat(computer.id, trimmed)
      if (controller.signal.aborted) {
        void api.cancelComputerGithubAuthJob(computer.id, job.id).catch(() => {})
        return
      }
      activeJobId.current = job.id
      const final = await pollGithubAuthJob(computer.id, job.id, {
        mode: 'pat',
        signal: controller.signal,
        pollMs: 500,
        timeoutMs: 30_000,
        timeoutMessage: t('me.github.timedOut'),
      })
      if (controller.signal.aborted) return
      activeJobId.current = null
      if (final.status === 'succeeded') {
        setPatToken('')
        haptic('success')
        onNotice(t('me.github.connectedNotice', { login: final.login ?? 'GitHub', name: computer.name }))
        closeSheet('github')
      } else {
        haptic('error')
        setPatError(final.error || t('me.github.failed'))
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        haptic('error')
        setPatError(errorText(err))
      }
    } finally {
      if (activeAbort.current === controller) activeAbort.current = null
      if (!controller.signal.aborted) setPatBusy(false)
    }
  }

  return (
    <div className="nx-form">
      <Segmented
        label={t('me.github.methodLabel')}
        value={method}
        onChange={switchMethod}
        items={[
          { key: 'device', label: t('me.github.tabDevice') },
          { key: 'pat', label: t('me.github.tabPat') },
        ]}
      />
      {method === 'device' ? (
        <>
          <p className="nx-me-text">{t('me.github.deviceHint', { name: computer.name })}</p>
          {deviceJob?.status === 'awaiting_user' && deviceJob.userCode && deviceJob.verificationUri ? (
            <>
              <p className="nx-me-note">{t('me.github.deviceStep1')}</p>
              <CopyCode value={deviceJob.userCode} />
              <p className="nx-me-note">{t('me.github.deviceStep2')}</p>
              <div className="nx-form__actions">
                <button
                  type="button"
                  className="nx-btn"
                  onClick={() => { abortActiveJob(true); setDeviceJob(null); setDeviceBusy(false) }}
                >
                  {t('common.cancel')}
                </button>
                <a
                  href={deviceJob.verificationUri}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="nx-btn nx-btn--primary"
                >
                  {t('me.github.openGithub')}
                </a>
              </div>
              <Pending>{t('me.github.waitingApproval', { name: computer.name })}</Pending>
            </>
          ) : (
            <>
              {deviceBusy && <Pending>{t('me.github.startingDevice', { name: computer.name })}</Pending>}
              {deviceError && <ErrorLine message={deviceError} onRetry={() => void startDevice()} />}
              <div className="nx-form__actions">
                <button type="button" className="nx-btn" onClick={() => closeSheet('github')}>{t('common.cancel')}</button>
                <button type="button" className="nx-btn nx-btn--primary" disabled={deviceBusy} aria-busy={deviceBusy || undefined} onClick={() => void startDevice()}>
                  {deviceBusy && <Spinner />}
                  {t('me.github.startDevice')}
                </button>
              </div>
            </>
          )}
        </>
      ) : (
        <form className="nx-form" onSubmit={(e) => void submitPat(e)}>
          <p className="nx-me-text">{t('me.github.patHint', { name: computer.name })}</p>
          <label className="nx-field">
            <span className="nx-field__label">{t('me.github.patLabel')}</span>
            <input
              type="password"
              className="nx-input nx-mono"
              value={patToken}
              onChange={(e) => setPatToken(e.target.value)}
              placeholder="github_pat_… / ghp_…"
              autoComplete="off"
              spellCheck={false}
              disabled={patBusy}
            />
          </label>
          <p className="nx-me-note">{t('me.github.patScopeNote')}</p>
          {patError && <ErrorLine message={patError} />}
          <div className="nx-form__actions">
            <button type="button" className="nx-btn" onClick={() => { abortActiveJob(true); closeSheet('github') }}>{t('common.cancel')}</button>
            <button type="submit" className="nx-btn nx-btn--primary" disabled={patBusy || !patToken.trim()} aria-busy={patBusy || undefined}>
              {patBusy && <Spinner />}
              {t('me.github.patSubmit')}
            </button>
          </div>
        </form>
      )}
    </div>
  )
}

/** The models an engine uses on one computer when an agent names none. The
 *  choices come from that computer's own engine login. */
function ModelsForm({ computer, engine }: { computer: Computer; engine: EngineId }) {
  const t = useT()
  const current = computer.engineDefaults?.[engine]
  const catalog = computer.detectedEngines?.find((e) => e.id === engine)?.modelCatalog
  const [main, setMain] = useState(current?.model ?? '')
  const [fast, setFast] = useState(current?.fastModel ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const labels = {
    follow: t('me.models.follow'),
    recommended: t('agent.recommended'),
    localDefault: (model: string) => t('agent.modelLocalDefault', { model }),
  }
  const trust = catalogTrust(catalog)
  const custom = catalog?.supportsCustom !== false
  const save = async () => {
    setBusy(true)
    setError(null)
    try {
      await api.updateEngineDefaults(computer.id, { [engine]: { model: main.trim() || null, fastModel: fast.trim() || null } })
      await useComputers.getState().refresh()
      haptic('success')
      closeSheet('models')
    } catch (e) {
      haptic('error')
      setError(errorText(e))
      setBusy(false)
    }
  }
  return (
    <form className="nx-form" onSubmit={(e) => { e.preventDefault(); void save() }}>
      <p className="nx-me-text">{t('me.models.on', { name: computer.name })}</p>
      <div className="nx-field">
        <span className="nx-field__label">{t('me.models.main')}</span>
        <Combobox
          label={t('me.models.main')}
          value={main}
          onChange={setMain}
          options={engineModelChoices(catalog, 'big', labels)}
          searchPlaceholder={t('agent.searchModels')}
          allowCustom={custom}
          customLabel={(model) => t('agent.useCustomModel', { model })}
          unlistedOption={(model) => resolveUnlistedModelOption(catalog, model)}
          disabled={busy}
        />
      </div>
      {/* An engine that never runs a separate fast model hides the field
          rather than accept a value the server would ignore. */}
      {catalog?.fastModelScope !== 'unsupported' && (
        <div className="nx-field">
          <span className="nx-field__label">{t('me.models.fast')}</span>
          <Combobox
            label={t('me.models.fast')}
            value={fast}
            onChange={setFast}
            options={engineModelChoices(catalog, 'small', labels)}
            searchPlaceholder={t('agent.searchModels')}
            allowCustom={custom}
            customLabel={(model) => t('agent.useCustomModel', { model })}
            unlistedOption={(model) => resolveUnlistedModelOption(catalog, model)}
            disabled={busy}
          />
        </div>
      )}
      <p className="nx-me-note">{t('me.models.help')}</p>
      {catalog?.stale && <p className="nx-me-note">{t('agent.modelCatalogStale')}</p>}
      {trust === 'guessed' && <p className="nx-me-note">{t('agent.modelCatalogGuessed')}</p>}
      {trust === 'unverified' && <p className="nx-me-note">{t('agent.modelCatalogUnverified')}</p>}
      {error && <ErrorLine message={error} />}
      <div className="nx-form__actions">
        <button type="button" className="nx-btn nx-btn--outline" onClick={() => closeSheet('models')}>{t('common.cancel')}</button>
        <button type="submit" className="nx-btn nx-btn--primary" disabled={busy}>
          {busy && <Spinner />}
          {t('common.save')}
        </button>
      </div>
    </form>
  )
}

/** Owners can look up the workspace code, or retire it: paired machines keep working. */
export function PairingCode() {
  const t = useT()
  const [code, setCode] = useState<string | null>(null)
  const [busy, setBusy] = useState<'show' | 'rotate' | null>(null)
  const [asking, setAsking] = useState(false)
  const [rotated, setRotated] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(true)
  // The new code goes to the shared store, where a command on screen picks it
  // up; it leaves memory with this block.
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      usePairingCodes.getState().clear()
    }
  }, [])
  const show = async () => {
    setBusy('show')
    setError(null)
    try {
      const next = (await api.requestPairingCode()).code
      if (alive.current) setCode(next)
    } catch (e) {
      if (alive.current) setError(errorText(e))
    } finally {
      if (alive.current) setBusy(null)
    }
  }
  const rotate = async () => {
    const companyId = useAuth.getState().activeCompanyId
    if (!companyId) return
    setBusy('rotate')
    setError(null)
    setCode(null)
    // Every command with the old code dies with the rotation, including one
    // whose answer is lost: reading the code again never rotates it.
    const version = usePairingCodes.getState().beginRequest(companyId, true)
    try {
      const next = (await api.rotatePairingCode()).code
      usePairingCodes.getState().setCodeIfCurrent(companyId, version, next)
      if (alive.current) {
        setCode(next)
        setRotated(true)
      }
    } finally {
      if (alive.current) setBusy(null)
    }
  }
  return (
    <Block title={t('me.pairing.title')}>
      <List>
        <Row label={t('me.pairing.label')} hint={t('me.pairing.hint')}>
          <span className="nx-me-acts">
            {code === null && (
              <button type="button" className="nx-me-btn" disabled={busy !== null} onClick={() => void show()}>
                {busy === 'show' && <Spinner />}
                {t('me.pairing.show')}
              </button>
            )}
            <button type="button" className="nx-me-btn" disabled={busy !== null} onClick={() => setAsking(true)}>
              {busy === 'rotate' && <Spinner />}
              {t('me.pairing.rotate')}
            </button>
          </span>
        </Row>
      </List>
      {code !== null && <CopyCode value={code} />}
      {rotated && <p className="nx-me-note" role="status">{t('me.pairing.rotated')}</p>}
      {error && <ErrorLine message={error} />}
      <ConfirmDialog
        open={asking}
        title={t('me.pairing.confirmTitle')}
        body={t('me.pairing.confirm')}
        action={t('me.pairing.rotate')}
        busyLabel={t('me.generating')}
        onClose={() => setAsking(false)}
        onConfirm={rotate}
      />
    </Block>
  )
}

export function useComputersValue(): { online: number | null; outdated: boolean } {
  const loaded = useComputers((s) => s.loaded)
  const online = useComputers((s) => Object.values(s.byId).filter((c) => c.status !== 'offline').length)
  const outdated = useComputers((s) => Object.values(s.byId).some((c) => c.daemonOutdated))
  return { online: loaded ? online : null, outdated }
}

export function ComputersPage({ route }: { route: Route }) {
  const t = useT()
  const loaded = useComputers((s) => s.loaded)
  const byId = useComputers((s) => s.byId)
  const companyId = useAuth((s) => s.activeCompanyId)
  const owner = useAuth((s) => s.companies.find((c) => c.id === s.activeCompanyId)?.role === 'owner')
  const agents = useParticipants(useShallow((s) => agentCounts(s.byId)))
  const [failed, setFailed] = useState(false)
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set())
  const finding = useContext(Finding)
  const [updating, setUpdating] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const list = useMemo(() => Object.values(byId).sort((a, b) =>
    (a.kind === 'cloud' ? 0 : 1) - (b.kind === 'cloud' ? 0 : 1) || a.name.localeCompare(b.name)), [byId])
  const sheet = route.search.get('sheet')
  const target = route.search.get('of')
  const sheetComputer = target ? byId[target] ?? null : null
  const modelsEngine = runnable(route.search.get('engine') ?? '')
  const pendingMode = list.some((c) => c.kind !== 'cloud' && (compatState(c).applying || networkState(c).applying))

  // Statuses change while nobody looks; refresh on open, quietly. The store
  // swallows fetch errors, so a failure is read back from `loaded`.
  const refresh = () => {
    setFailed(false)
    void useComputers.getState().refresh().then(() => setFailed(!useComputers.getState().loaded))
  }
  useEffect(refresh, [])
  useEffect(() => (pendingMode ? pollPendingMode() : undefined), [pendingMode])

  const toggle = (id: string) => setOpen((prev) => {
    const next = new Set(prev)
    if (!next.delete(id)) next.add(id)
    return next
  })

  return (
    <>
      <p className="nx-me-intro">{t('me.computers.intro')}</p>
      <DaemonNotice list={list} />
      {notice && <p className="nx-me-notice" role="status">{notice}</p>}
      {!loaded ? (
        failed ? <ErrorLine message={t('me.computers.loadFailed')} onRetry={refresh} /> : <SkeletonRows n={2} />
      ) : (
        <List>
          {list.map((c) => (
            <ComputerRow
              key={c.id}
              c={c}
              agents={(agents[c.id] ?? 0) + (c.kind === 'cloud' ? agents[''] ?? 0 : 0)}
              open={finding || open.has(c.id)}
              onToggle={() => toggle(c.id)}
              updating={updating}
              setUpdating={setUpdating}
              onNotice={setNotice}
            />
          ))}
        </List>
      )}
      <List>
        <Row label={t('me.computers.add')} hint={t('me.computers.addHint')}>
          <button type="button" className="nx-me-btn nx-me-btn--primary" onClick={() => openSheet(route, 'pair')}>
            <IPlus />
            {t('me.computers.addButton')}
          </button>
        </Row>
      </List>
      {/* A code fetched for one workspace never shows under another. */}
      {owner && <PairingCode key={companyId} />}
      <Dialog open={sheet === 'pair'} onClose={() => closeSheet('pair')} title={t('me.computers.add')}>
        <PairBody />
      </Dialog>
      <Dialog
        open={sheet === 'repair' && sheetComputer !== null}
        onClose={() => closeSheet('repair')}
        title={sheetComputer ? t('me.repair.title', { name: sheetComputer.name }) : ''}
      >
        {sheetComputer && <RepairBody computer={sheetComputer} />}
      </Dialog>
      <Dialog
        open={sheet === 'models' && sheetComputer !== null && modelsEngine !== null}
        onClose={() => closeSheet('models')}
        title={modelsEngine ? t('me.models.title', { engine: engineLabel(modelsEngine) }) : ''}
      >
        {sheetComputer && modelsEngine && <ModelsForm computer={sheetComputer} engine={modelsEngine} />}
      </Dialog>
      <Dialog
        open={sheet === 'github' && sheetComputer !== null}
        onClose={() => closeSheet('github')}
        title={sheetComputer ? t('me.github.dialogTitle', { name: sheetComputer.name }) : ''}
      >
        {sheetComputer && <GithubAuthBody computer={sheetComputer} onNotice={setNotice} />}
      </Dialog>
    </>
  )
}
