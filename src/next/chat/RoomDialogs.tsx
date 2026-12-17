/** The chat list's dialogs that act on a room: a new group, add members, add
 *  someone to a group, and the confirmation before something leaves or goes
 *  away. */
import { useEffect, useMemo, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { api, type ApiProject } from '@/api/client'
import { useT } from '@/lib/i18n'
import { useApp } from '@/stores/app'
import { useMe } from '@/stores/auth'
import { useConversations } from '@/stores/conversations'
import { useParticipants } from '@/stores/participants'
import type { Conversation, Participant } from '@/types'
import { haptic } from '../haptics'
import { useLastPresent } from '../hooks'
import { Avatar } from '../ui/Avatar'
import { ICheck, IPlus } from '../ui/icons'
import { RoomGlyph } from './RoomGlyph'
import { Dialog, PopButton, Spinner } from '../ui/primitives'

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

/** A new group: a title (or one made from the members), an optional project
 *  and the members; the creator is always in it. */
export function CreateGroupDialog({ open, onClose, initialPicked, onCreated }: {
  open: boolean
  onClose: () => void
  /** Who is picked when it opens (a direct chat's peer). */
  initialPicked?: string[]
  /** Gets the new group's id before the list reloads (the chat list files it under a category). */
  onCreated?: (id: string) => void
}) {
  const t = useT()
  return (
    <Dialog open={open} onClose={onClose} title={t('group.title')}>
      <GroupForm initialPicked={initialPicked} onCreated={onCreated} onClose={onClose} />
    </Dialog>
  )
}

function GroupForm({ onClose, initialPicked, onCreated }: { onClose: () => void; initialPicked?: string[]; onCreated?: (id: string) => void }) {
  const t = useT()
  const meId = useMe()
  const candidates = useParticipants(useShallow((s) => Object.values(s.byId).filter((p) => p.id !== meId && !p.departedAt)))
  const sorted = useMemo<Participant[]>(() => [...candidates].sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === 'agent' ? -1 : 1
    return a.name.localeCompare(b.name)
  }), [candidates])
  const [title, setTitle] = useState('')
  const [picked, setPicked] = useState<Set<string>>(() => new Set(initialPicked ?? []))
  const [projects, setProjects] = useState<ApiProject[]>([])
  const [projectId, setProjectId] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    let alive = true
    void api.listProjects()
      .then((list) => { if (alive) setProjects(list.filter((p) => p.status === 'active')) })
      .catch(() => { /* the project field stays hidden */ })
    return () => { alive = false }
  }, [])

  const toggle = (id: string) => setPicked((s) => {
    const next = new Set(s)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })

  // "Iris, Bram & Nova" up to three names, then "Iris, Bram & 2 more": the
  // placeholder, and the title when the field is left blank.
  const autoTitle = useMemo(() => {
    const names = sorted.filter((p) => picked.has(p.id)).map((p) => p.name)
    if (names.length === 0) return ''
    if (names.length === 1) return names[0]
    if (names.length === 2) return t('group.autoTwo', { a: names[0], b: names[1] })
    if (names.length === 3) return t('group.autoThree', { a: names[0], b: names[1], c: names[2] })
    return t('group.autoMore', { a: names[0], b: names[1], n: names.length - 2 })
  }, [sorted, picked, t])

  const submit = async () => {
    setErr(null)
    if (picked.size === 0) { setErr(t('group.pickOne')); return }
    const finalTitle = title.trim() || autoTitle
    if (!finalTitle) { setErr(t('group.addTitle')); return }
    setBusy(true)
    try {
      const r = await api.createGroup({ title: finalTitle, members: [...picked], projectId: projectId || null })
      onCreated?.(r.id)
      await useConversations.getState().reload()
      haptic('success')
      useApp.getState().setView('conversations')
      useApp.getState().selectConversation(r.id)
      onClose()
    } catch (e) {
      haptic('error')
      setErr(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <>
      <p className="nx-confirm__text">{t('group.intro')}</p>
      <label className="nx-field">
        <span className="nx-field__label">{t('group.fieldTitle')} {t('group.fieldOptional')}</span>
        <input
          className="nx-input"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={autoTitle || t('group.titlePh')}
          autoFocus
          maxLength={80}
        />
        <span className="nx-field__hint">{autoTitle ? t('group.leaveBlankTo', { title: autoTitle }) : t('group.whatIsAbout')}</span>
      </label>
      {projects.length > 0 && (
        <div className="nx-field">
          <span className="nx-field__label">{t('group.fieldProject')} {t('group.fieldOptional')}</span>
          <PopButton
            label={t('group.fieldProject')}
            value={projectId}
            onChange={setProjectId}
            items={[{ key: '', label: t('group.noProject') }, ...projects.map((p) => ({ key: p.id, label: p.name }))]}
          />
          <span className="nx-field__hint">{t('group.attachProject')}</span>
        </div>
      )}
      <div className="nx-field">
        <span className="nx-field__label">
          {t('group.fieldMembers')} · {picked.size === 0 ? t('group.clickToAdd') : t('group.nSelected', { n: picked.size })}
        </span>
        <div className="nx-people">
          {sorted.map((p) => {
            const on = picked.has(p.id)
            return (
              <button key={p.id} type="button" className="nx-person" aria-pressed={on} onClick={() => toggle(p.id)}>
                <Avatar p={p} size={32} />
                <span className="nx-person__text">
                  <b>{p.name}</b>
                  <span>{p.role || (p.kind === 'human' ? t('group.kindHuman') : t('group.kindAgent'))}</span>
                </span>
                <span className="nx-person__pick" aria-hidden>{on && <ICheck />}</span>
              </button>
            )
          })}
          {sorted.length === 0 && <div className="nx-empty">{t('group.noTeammates')}</div>}
        </div>
      </div>
      {err && <p className="nx-form__error" role="alert">{err}</p>}
      <div className="nx-confirm__actions">
        <button type="button" className="nx-btn nx-btn--outline" disabled={busy} onClick={onClose}>{t('group.cancelBtn')}</button>
        <button type="button" className="nx-btn nx-btn--primary" disabled={picked.size === 0 || busy} aria-busy={busy || undefined} onClick={() => void submit()}>
          {busy && <Spinner />}
          {busy ? t('group.creatingBtn') : (picked.size > 0 ? t('group.createBtnWithCount', { n: picked.size + 1 }) : t('group.createBtn'))}
        </button>
      </div>
    </>
  )
}
