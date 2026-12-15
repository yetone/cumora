/** Agent trust: how freely each agent may act, and what agents may do at all. */
import { memo, useEffect, useRef, useState, type ChangeEvent } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useT } from '@/lib/i18n'
import { useApp } from '@/stores/app'
import { useParticipants } from '@/stores/participants'
import { usePrefs } from '@/stores/preferences'
import type { Participant } from '@/types'
import { href, linkClick, useRoute, withRoute } from '../../router'
import { Avatar } from '../../ui/Avatar'
import { Spinner } from '../../ui/primitives'
import { Block, errorText, List, LongList, PrefRow, PrefsGate, saveAutonomy } from './parts'

/** What an agent without a stored threshold acts with. */
const DEFAULT_THRESHOLD = 0.6

/** The agent's details open over this page on a phone; on a desktop the
 *  agent pane lives beside the chat list. */
function useAgentHref(stack: boolean): (id: string) => string {
  const route = useRoute()
  // The chat list keeps the room it had open, as the rail's Chats link does.
  const room = useApp((s) => s.selectedConversationId)
  return (id) => (stack
    ? withRoute(route, { stack: [{ kind: 'agent', id }] })
    : href({ section: 'chats', id: room, stack: [{ kind: 'agent', id }] }))
}

/** One agent's autonomy threshold as a range input, here and on the agent's
 *  profile. The slider moves freely and saves once when it is let go. */
export function useAutonomy(agentId: string) {
  const t = useT()
  const loaded = usePrefs((s) => s.loaded)
  const record = usePrefs((s) => s.autonomy[agentId])
  const saved = record?.threshold ?? DEFAULT_THRESHOLD
  const [draft, setDraft] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const current = useRef(saved)
  current.current = saved
  // React's onChange fires on every step of a drag; the native `change`
  // event fires once, when the thumb is let go or an arrow key moves it.
  useEffect(() => {
    const el = input.current
    if (!el) return
    const commit = async () => {
      const next = Number(el.value)
      setDraft(null)
      if (next === current.current) return
      setBusy(true)
      setError(null)
      try {
        await saveAutonomy(agentId, next)
      } catch (e) {
        setError(errorText(e))
      } finally {
        setBusy(false)
      }
    }
    el.addEventListener('change', commit)
    return () => el.removeEventListener('change', commit)
  }, [agentId])
  const value = draft ?? saved
  return {
    record,
    value,
    busy,
    error: error === null ? null : t('me.saveFailed', { error }),
    input: {
      ref: input,
      type: 'range' as const,
      min: 0,
      max: 1,
      step: 0.01,
      value,
      disabled: !loaded,
      onChange: (e: ChangeEvent<HTMLInputElement>) => setDraft(Number(e.target.value)),
    },
  }
}

const AutonomyRow = memo(function AutonomyRow({ agent, to }: { agent: Participant; to: string }) {
  const t = useT()
  const { record, value, busy, error, input } = useAutonomy(agent.id)
  const facts = [
    agent.role,
    record ? t('me.trust.record', { pulled: record.pulled, led: record.led, noise: record.dissolved }) : null,
  ].filter(Boolean).join(' · ')
  return (
    <div className="nx-me-agent">
      <div className="nx-me-agent__top">
        <a className="nx-me-agent__who" href={to} onClick={linkClick}>
          <Avatar p={agent} size={28} presence />
          <span className="nx-me-row__text">
            <span className="nx-me-row__label">{agent.name}</span>
            {facts && <span className="nx-me-row__hint">{facts}</span>}
          </span>
        </a>
        {busy && <Spinner />}
        <output className="nx-me-value nx-mono">{value.toFixed(2)}</output>
      </div>
      <input {...input} className="nx-me-range" aria-label={t('me.trust.threshold', { name: agent.name })} />
      {error && <p className="nx-me-error" role="alert">{error}</p>}
    </div>
  )
})

export function useAgentCount(): number {
  return useParticipants((s) => Object.values(s.byId).filter((p) => p.kind === 'agent' && !p.departedAt).length)
}

export function TrustPage({ stack }: { stack: boolean }) {
  const t = useT()
  const agentHref = useAgentHref(stack)
  const agents = useParticipants(useShallow((s) =>
    Object.values(s.byId)
      .filter((p) => p.kind === 'agent' && !p.departedAt)
      .sort((a, b) => a.name.localeCompare(b.name)),
  ))
  return (
    <>
      <PrefsGate />
      <Block title={t('me.trust.autonomy')} hint={t('me.trust.intro')}>
        <List>
          {agents.length === 0
            ? <p className="nx-me-empty">{t('me.trust.none')}</p>
            : <LongList items={agents} itemKey={(a) => a.id}>{(a) => <AutonomyRow agent={a} to={agentHref(a.id)} />}</LongList>}
        </List>
      </Block>
      <Block title={t('me.trust.permissions')}>
        <List>
          <PrefRow k="priv.allow_silent_whispers" def label={t('me.trust.silentWhispers')} hint={t('me.trust.silentWhispersHint')} />
          <PrefRow k="priv.allow_new_tools" def label={t('me.trust.newTools')} hint={t('me.trust.newToolsHint')} />
          <PrefRow k="priv.allow_human_invites" def={false} label={t('me.trust.humanInvites')} hint={t('me.trust.humanInvitesHint')} />
        </List>
      </Block>
    </>
  )
}
