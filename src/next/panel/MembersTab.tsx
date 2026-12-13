/**
 * Who is in the room, agents first, each with what they are doing and who
 * they are; a row opens their info. A group can add people here.
 */
import { useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useT } from '@/lib/i18n'
import { useMe } from '@/stores/auth'
import { useParticipants } from '@/stores/participants'
import type { Conversation, Participant } from '@/types'
import { AddMembersDialog } from '../chat/RoomDialogs'
import { Avatar } from '../ui/Avatar'
import { IPlus } from '../ui/icons'
import { openFromPanel } from './RightPanel'

const STATUS_KEY = {
  avail: 'info.statusAvail',
  working: 'info.statusWorking',
  thinking: 'info.statusThinking',
  waiting: 'info.statusWaiting',
  resting: 'info.statusResting',
} as const

export function MembersTab({ c, phone }: { c: Conversation; phone: boolean }) {
  const t = useT()
  const me = useMe()
  const [adding, setAdding] = useState(false)
  const people = useParticipants(useShallow((s) => c.members.map((id) => s.byId[id]).filter((p): p is Participant => !!p)))
  const sorted = useMemo(() => [...people].sort((a, b) => (a.kind === b.kind ? a.name.localeCompare(b.name) : a.kind === 'agent' ? -1 : 1)), [people])
  const [query, setQuery] = useState('')
  const q = query.trim().toLowerCase()
  const shown = q ? sorted.filter((p) => p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q)) : sorted
  return (
    <div className="nx-people">
      {people.length > 5 && (
        <input
          type="search"
          className="nx-input nx-people__search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('panel.searchMembers')}
          aria-label={t('panel.searchMembers')}
        />
      )}
      {c.kind === 'group' && (
        <button type="button" className="nx-person nx-person--add" onClick={() => setAdding(true)}>
          <span className="nx-room-glyph"><IPlus /></span>
          <span className="nx-person__text"><b>{t('convo.addMembers')}</b></span>
        </button>
      )}
      {q && shown.length === 0 && <p className="nx-people__none">{t('panel.noMembersMatch', { query: query.trim() })}</p>}
      {shown.map((p) => {
        const you = p.id === me
        const working = p.status === 'working' || p.status === 'thinking'
        const who = p.role ?? (p.kind === 'human' && !you ? t('convo.roleHuman') : null)
        const status = STATUS_KEY[p.status as keyof typeof STATUS_KEY]
        return (
          <button key={p.id} type="button" className="nx-person" disabled={you} onClick={() => openFromPanel({ kind: 'agent', id: p.id }, phone)}>
            <Avatar p={p} size={32} presence />
            <span className="nx-person__text">
              <b>{p.name}</b>
              <span>{[status ? t(status) : null, who].filter(Boolean).join(' · ')}</span>
            </span>
            {you
              ? <span className="nx-person__tag">{t('msg.you')}</span>
              : working && <span className="nx-person__tag" data-tone="live">{t('info.statusWorking')}</span>}
          </button>
        )
      })}
      <AddMembersDialog group={adding ? c : null} onClose={() => setAdding(false)} />
    </div>
  )
}
