import { useCallback, useEffect, useState } from 'react'
import { api } from '@/api/client'
import { useLocale, useT, type MessageKey } from '@/lib/i18n'
import { useMe } from '@/stores/auth'
import { useComputers } from '@/stores/computers'
import { useConversations } from '@/stores/conversations'
import { useParticipants } from '@/stores/participants'
import type { Computer, Participant } from '@/types'
import { elapsed } from '../../format'
import { haptic } from '../../haptics'
import { useLastPresent, useNow } from '../../hooks'
import { href, navigate } from '../../router'
import { Dialog, Spinner } from '../../ui/primitives'
import { errorText } from '../me/parts'
import { directRoomWith, isBusy, isLive, type AgentState } from './model'

export const useHost = (p: Participant | undefined): Computer | undefined =>
  useComputers((s) => (p?.computerId ? s.byId[p.computerId] : undefined))

/** Hiring, editing, off-boarding and re-hiring change the roster and the 1:1 rooms. */
export async function refreshRoster(): Promise<void> {
  await Promise.all([useParticipants.getState().refresh(), useConversations.getState().reload()])
}

export interface Roster { state: 'loading' | 'error' | 'ready'; retry: () => void }

/** The roster's first load. The participants store logs a failed fetch and
 *  keeps nothing, so "still not loaded after a fetch" is the failure. */
export function useRoster(): Roster {
  const loaded = useParticipants((s) => s.loaded)
  const [failed, setFailed] = useState(false)
  const retry = useCallback(() => {
    setFailed(false)
    void useParticipants.getState().refresh().then(() => setFailed(!useParticipants.getState().loaded))
  }, [])
  useEffect(() => {
    if (!useParticipants.getState().loaded) retry()
  }, [retry])
  return { state: loaded ? 'ready' : failed ? 'error' : 'loading', retry }
}

export function LoadError({ onRetry }: { onRetry: () => void }) {
  const t = useT()
  return (
    <div className="nx-empty" role="alert">
      <b>{t('agents.loadFailed')}</b>
      <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={onRetry}>{t('common.tryAgain')}</button>
    </div>
  )
}

/** Message and Re-hire, from the profile and from the agent menu. A failure
 *  stays on screen, by the agent it belongs to, until the next action. */
export interface AgentActions {
  busy: string | null
  failure: { id: string; key: MessageKey; error: string } | null
  message: (id: string) => void
  rehire: (id: string) => void
}

export function useAgentActions(onRefresh: () => Promise<void>): AgentActions {
  const me = useMe()
  const [busy, setBusy] = useState<string | null>(null)
  const [failure, setFailure] = useState<AgentActions['failure']>(null)
  const run = useCallback(async (id: string, key: MessageKey, fn: () => Promise<void>) => {
    setBusy(id)
    setFailure(null)
    try {
      await fn()
    } catch (e) {
      haptic('error')
      setFailure({ id, key, error: errorText(e) })
    } finally {
      setBusy(null)
    }
  }, [])
  const message = useCallback((id: string) => {
    if (!me) return
    const room = directRoomWith(useConversations.getState().list, me, id)
    if (room) {
      navigate(href({ section: 'chats', id: room }))
      return
    }
    void run(id, 'agents.messageFailed', async () => {
      const { id: created } = await api.openDirect(id)
      await useConversations.getState().reload()
      navigate(href({ section: 'chats', id: created }))
    })
  }, [me, run])
  const rehire = useCallback((id: string) => {
    void run(id, 'agents.rehireFailed', async () => {
      await api.rehireAgent(id)
      await onRefresh()
      haptic('success')
    })
  }, [run, onRefresh])
  return { busy, failure, message, rehire }
}

/** Asks before off-boarding `agent`, from the Agents section and from a 1:1
 *  room's menu in the chat list. Open while `agent` is set. */
export function OffboardDialog({ agent, onClose, onDone }: {
  agent: Participant | null
  onClose: () => void
  /** Runs once the server has off-boarded the agent, before the dialog closes. */
  onDone: () => Promise<void>
}) {
  const t = useT()
  const shown = useLastPresent(agent)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => setError(null), [agent?.id])
  const name = shown?.name ?? ''
  const submit = async () => {
    if (!agent) return
    setBusy(true)
    setError(null)
    try {
      await api.offboardAgent(agent.id)
      await onDone()
      haptic('success')
      onClose()
    } catch (e) {
      haptic('error')
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={agent !== null} onClose={() => { if (!busy) onClose() }} title={t('agents.offboardTitle', { name })}>
      <p className="nx-confirm__text">{t('agents.offboardBody1', { name })}</p>
      <p className="nx-confirm__text nx-agents-quiet">{t('agents.offboardBody2')}</p>
      {error && <p className="nx-form__error" role="alert">{error}</p>}
      <div className="nx-confirm__actions">
        <button type="button" className="nx-btn nx-btn--outline" disabled={busy} onClick={onClose}>{t('common.cancel')}</button>
        <button type="button" className="nx-btn nx-confirm__go" disabled={busy} aria-busy={busy || undefined} onClick={() => void submit()}>
          {busy && <Spinner />}
          {t('agents.offboard', { name })}
        </button>
      </div>
    </Dialog>
  )
}

/** "Working 2:31": the state, with a timer from `statusUpdatedAt` while the
 *  agent is busy. Only busy agents subscribe to the shared clock. */
export function StateText({ p, state }: { p: Participant; state: AgentState }) {
  const t = useT()
  const locale = useLocale()
  const ticking = isBusy(state)
  useNow(ticking)
  const since = p.statusUpdatedAt ? Date.parse(p.statusUpdatedAt) : Number.NaN
  const label = state === 'departed' && p.departedAt
    ? t('agents.departedOn', { date: new Date(p.departedAt).toLocaleDateString(locale, { dateStyle: 'medium' }) })
    : t(`agents.state.${state}`)
  return (
    <span className="nx-agents-state" data-s={state}>
      <span className={isLive(state) ? 'nx-shimmer' : undefined}>{label}</span>
      {ticking && Number.isFinite(since) && <span className="nx-mono">{elapsed(Date.now() - since)}</span>}
    </span>
  )
}
