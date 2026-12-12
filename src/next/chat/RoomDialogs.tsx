/** The chat list's dialogs that act on a room: add members, add someone to a
 *  group, and the confirmation before something leaves or goes away. */
import { useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { api } from '@/api/client'
import { useT } from '@/lib/i18n'
import { useMe } from '@/stores/auth'
import { useConversations } from '@/stores/conversations'
import { useParticipants } from '@/stores/participants'
import type { Conversation } from '@/types'
import { haptic } from '../haptics'
import { useLastPresent } from '../hooks'
import { Avatar } from '../ui/Avatar'
import { ICheck, IPlus } from '../ui/icons'
import { RoomGlyph } from './RoomGlyph'
import { Dialog, Spinner } from '../ui/primitives'

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** Asks before an action that cannot be taken back. `onConfirm` resolves when
 *  done; a failure stays in the dialog with the server's reason. */
export function ConfirmDialog({ open, title, body, action, busyLabel, onClose, onConfirm }: {
  open: boolean
  title: string
  body: string
  action: string
  busyLabel?: string
  onClose: () => void
  onConfirm: () => Promise<void> | void
}) {
  const t = useT()
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const close = () => { if (!busy) { setErr(null); onClose() } }
  return (
    <Dialog open={open} onClose={close} title={title}>
      <p className="nx-confirm__text">{body}</p>
      {err && <p className="nx-form__error" role="alert">{err}</p>}
      <div className="nx-confirm__actions">
        <button type="button" className="nx-btn nx-btn--outline" disabled={busy} onClick={close}>{t('common.cancel')}</button>
        <button
          type="button"
          className="nx-btn nx-confirm__go"
          disabled={busy}
          aria-busy={busy || undefined}
          onClick={async () => {
            setBusy(true)
            setErr(null)
            try {
              await onConfirm()
              haptic('success')
              onClose()
            } catch (e) {
              haptic('error')
              setErr(errorText(e))
            } finally {
              setBusy(false)
            }
          }}
        >
          {busy && <Spinner />}{busy && busyLabel ? busyLabel : action}
        </button>
      </div>
    </Dialog>
  )
}

/** Pick people to add to a group, one click each; the dialog stays open so
 *  several can join, and lists who was just added. */
export function AddMembersDialog({ group: target, onClose }: { group: Conversation | null; onClose: () => void }) {
  const t = useT()
  const group = useLastPresent(target)
  const me = useMe()
  const [query, setQuery] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const [added, setAdded] = useState<string[]>([])
  const [err, setErr] = useState<string | null>(null)
  const members = group?.members
  const candidates = useParticipants(useShallow((s) => (members
    ? Object.values(s.byId).filter((p) => p.id !== me && !p.departedAt && !members.includes(p.id))
    : [])))
  const close = () => { setQuery(''); setAdded([]); setErr(null); onClose() }
  const q = query.trim().toLowerCase()
  const remaining = candidates.filter((p) => !added.includes(p.id))
  const shown = q ? remaining.filter((p) => p.name.toLowerCase().includes(q) || p.id.toLowerCase().includes(q)) : remaining
  const justAdded = added.map((id) => useParticipants.getState().byId[id]).filter((p) => p !== undefined)

  const add = async (id: string) => {
    if (!group) return
    setBusyId(id)
    setErr(null)
    try {
      await api.addMember(group.id, id)
      setAdded((a) => [...a, id])
      await useConversations.getState().reload()
      haptic('success')
    } catch (e) {
      haptic('error')
      setErr(errorText(e))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <Dialog open={target !== null} onClose={close} title={t('chats.addMembersTitle', { title: group?.title ?? '' })}>
      <p className="nx-confirm__text">
        {remaining.length === 0 ? t('convo.everyoneAlreadyInGroup') : t('convo.clickToAdd', { count: added.length })}
      </p>
      {remaining.length > 0 && (
        <input
          className="nx-input"
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('convo.filterPlaceholder')}
          aria-label={t('convo.filterPlaceholder')}
        />
      )}
      <div className="nx-people">
        {q && shown.length === 0 && <div className="nx-empty">{t('convo.noMatchQuery', { query })}</div>}
        {shown.map((p) => (
          <button key={p.id} type="button" className="nx-person" disabled={busyId !== null} onClick={() => void add(p.id)}>
            <Avatar p={p} size={32} presence />
            <span className="nx-person__text">
              <b>{p.name}</b>
              <span>{p.role ?? (p.kind === 'human' ? t('convo.roleHuman') : t('convo.roleAgent'))}</span>
            </span>
            {busyId === p.id ? <Spinner label={t('convo.adding')} /> : <IPlus className="nx-person__act" />}
          </button>
        ))}
        {justAdded.length > 0 && <div className="nx-group-label">{t('convo.justAdded')}</div>}
        {justAdded.map((p) => (
          <div key={p.id} className="nx-person" data-done>
            <Avatar p={p} size={32} />
            <span className="nx-person__text"><b>{p.name}</b><span>{t('chats.added')}</span></span>
            <ICheck className="nx-person__act" />
          </div>
        ))}
      </div>
      {err && <p className="nx-form__error" role="alert">{err}</p>}
      <div className="nx-confirm__actions">
        <button type="button" className="nx-btn nx-btn--primary" onClick={close}>{t('common.done')}</button>
      </div>
    </Dialog>
  )
}

/** Add one person to a group they are not in yet. */
export function AddToGroupDialog({ person: target, onClose }: { person: { id: string; name: string } | null; onClose: () => void }) {
  const t = useT()
  const person = useLastPresent(target)
  const groups = useConversations(useShallow((s) => (person
    ? s.list.filter((c) => c.kind === 'group' && !c.members.includes(person.id))
    : [])))
  const [busy, setBusy] = useState(false)
  const [done, setDone] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const close = () => { if (busy) return; setDone(null); setErr(null); onClose() }
  const pick = async (g: Conversation) => {
    if (!person) return
    setBusy(true)
    setErr(null)
    try {
      await api.addMember(g.id, person.id)
      await useConversations.getState().reload()
      haptic('success')
      setDone(g.title)
    } catch (e) {
      haptic('error')
      setErr(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  const name = person?.name ?? ''
  return (
    <Dialog open={target !== null} onClose={close} title={t('convo.addToTitle', { name })}>
      {done !== null ? (
        <p className="nx-confirm__text">{t('chats.addedTo', { title: done })} {t('convo.willSeeMessages', { name })}</p>
      ) : groups.length === 0 ? (
        <p className="nx-confirm__text">{t('convo.noGroupsForAdd', { name })}</p>
      ) : (
        <>
          <p className="nx-confirm__text">{t('convo.addToGroupPrompt')}</p>
          <div className="nx-people">
            {groups.map((g) => (
              <button key={g.id} type="button" className="nx-person" disabled={busy} onClick={() => void pick(g)}>
                <RoomGlyph c={g} size={32} />
                <span className="nx-person__text">
                  <b>{g.title}</b>
                  <span>{t(g.members.length === 1 ? 'convo.member' : 'convo.members', { n: g.members.length })}</span>
                </span>
                {busy ? <Spinner /> : <IPlus className="nx-person__act" />}
              </button>
            ))}
          </div>
        </>
      )}
      {err && <p className="nx-form__error" role="alert">{err}</p>}
      <div className="nx-confirm__actions">
        <button type="button" className={done !== null ? 'nx-btn nx-btn--primary' : 'nx-btn nx-btn--outline'} disabled={busy} onClick={close}>
          {done !== null ? t('common.done') : t('common.cancel')}
        </button>
      </div>
    </Dialog>
  )
}
