/** Agent trust: how freely each agent may act, and what agents may do at all. */
import { memo, useState } from 'react'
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
    ? withRoute(route, { peek: { kind: 'agent', id } })
    : href({ section: 'chats', id: room, peek: { kind: 'agent', id } }))
}

const AutonomyRow = memo(function AutonomyRow({ agent, disabled, to }: { agent: Participant; disabled: boolean; to: string }) {
  const t = useT()
  const record = usePrefs((s) => s.autonomy[agent.id])
  const saved = record?.threshold ?? DEFAULT_THRESHOLD
  // The slider moves freely; the value is saved once, when it is let go.
  const [draft, setDraft] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const value = draft ?? saved
  const commit = async () => {
    if (draft === null) return
    setDraft(null)
    if (draft === saved) return
    setBusy(true)
    setError(null)
    try {
      await saveAutonomy(agent.id, draft)
    } catch (e) {
      setError(t('me.saveFailed', { error: errorText(e) }))
    } finally {
      setBusy(false)
    }
  }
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
      <input
        type="range"
        className="nx-me-range"
        min={0}
        max={1}
        step={0.01}
        value={value}
        disabled={disabled}
        aria-label={t('me.trust.threshold', { name: agent.name })}
        onChange={(e) => setDraft(Number(e.target.value))}
        onPointerUp={() => void commit()}
        onKeyUp={() => void commit()}
        onBlur={() => void commit()}
      />
      {error && <p className="nx-me-error" role="alert">{error}</p>}
    </div>
  )
})

export function useAgentCount(): number {
  return useParticipants((s) => Object.values(s.byId).filter((p) => p.kind === 'agent' && !p.departedAt).length)
}

export function TrustPage({ stack }: { stack: boolean }) {
  const t = useT()
  const loaded = usePrefs((s) => s.loaded)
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
            : <LongList items={agents} itemKey={(a) => a.id}>{(a) => <AutonomyRow agent={a} disabled={!loaded} to={agentHref(a.id)} />}</LongList>}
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
