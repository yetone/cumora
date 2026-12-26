/**
 * Workspace: switch or create workspaces. Owners and admins also manage the
 * members, their roles, the invitations and fired agents, and the owner can
 * delete the workspace.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, ws, type ApiInvitation, type ApiInvitationWithToken, type ApiWorkspaceMember } from '@/api/client'
import { copyText } from '@/lib/clipboard'
import { useLocale, useT, type MessageKey } from '@/lib/i18n'
import { useAuth, type AuthCompany } from '@/stores/auth'
import { useParticipants } from '@/stores/participants'
import type { Participant } from '@/types'
import { dateFormatter, relative } from '../../format'
import { ConfirmDialog } from '../../chat/RoomDialogs'
import { haptic } from '../../haptics'
import { useCanManageAgents, useLastPresent } from '../../hooks'
import type { Route } from '../../router'
import { departedAgentsOf } from '../agents/model'
import { refreshRoster } from '../agents/shared'
import { Avatar } from '../../ui/Avatar'
import { Dialog, IconButton, Menu, Spinner, useMenu } from '../../ui/primitives'
import { ICheck, IMore, IPlus, IRepeat } from '../../ui/icons'
import {
  Badge, Block, closeSheet, CopyCode, count, DisclosureRow, dropSheet, ErrorLine, errorText, List, LongList, OffOnRow,
  openSheet, PopUp, roleKey, Row, Seg, SkeletonRow, SkeletonRows,
} from './parts'

type MutableRole = 'member' | 'admin'

/** Someone with no participant row yet still gets an initial avatar. */
function personOf(m: ApiWorkspaceMember): Participant {
  return {
    id: m.id,
    kind: 'human',
    name: m.name,
    initial: (m.name.trim().charAt(0) || '?').toUpperCase(),
    avatarBg: 'var(--primary)',
    avatarUrl: m.avatarUrl ?? null,
    status: 'resting',
  }
}

const MemberRow = memo(function MemberRow({ m, company, meId, busy, onRole, onRemove }: {
  m: ApiWorkspaceMember
  company: AuthCompany
  meId: string | undefined
  busy: boolean
  onRole: (m: ApiWorkspaceMember, role: MutableRole) => void
  onRemove: (m: ApiWorkspaceMember) => void
}) {
  const t = useT()
  const menu = useMenu()
  const participant = useParticipants((s) => s.byId[m.id])
  // Ownership never changes here; admins may only remove plain members.
  const canChangeRole = company.role === 'owner' && m.role !== 'owner'
  const canRemove = m.id !== meId && m.role !== 'owner'
    && (company.role === 'owner' || (company.role === 'admin' && m.role === 'member'))
  return (
    <Row
      find={false}
      lead={<Avatar p={participant ?? personOf(m)} size={28} />}
      label={<>{m.name}{m.id === meId && <Badge>{t('me.workspace.you')}</Badge>}</>}
      hint={m.email}
    >
      {busy && <Spinner />}
      {canChangeRole ? (
        <PopUp<MutableRole>
          label={t('me.workspace.roleOf', { name: m.name })}
          value={m.role === 'admin' ? 'admin' : 'member'}
          disabled={busy}
          onChange={(role) => onRole(m, role)}
          items={[{ key: 'admin', label: t('me.role.admin') }, { key: 'member', label: t('me.role.member') }]}
        />
      ) : (
        <span className="nx-me-value">{t(roleKey(m.role))}</span>
      )}
      {canRemove && (
        <>
          <IconButton small label={t('me.workspace.memberActions', { name: m.name })} disabled={busy} onClick={(e) => menu.toggleFrom(e.currentTarget, 'end')}>
            <IMore />
          </IconButton>
          <Menu
            open={menu.open}
            anchor={menu.anchor}
            onClose={menu.close}
            entries={[{ key: 'remove', label: t('me.workspace.removeMember'), danger: true, onSelect: () => onRemove(m) }]}
          />
        </>
      )}
    </Row>
  )
})

function Members({ company }: { company: AuthCompany }) {
  const t = useT()
  const meId = useAuth((s) => s.user?.id)
  const [members, setMembers] = useState<ApiWorkspaceMember[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  // Only the newest load may write: an older reply must not undo a newer one.
  const generation = useRef(0)
  const load = useCallback(async () => {
    const g = ++generation.current
    setLoadError(null)
    try {
      const rows = await api.listWorkspaceMembers(company.id)
      if (g === generation.current) setMembers(rows)
    } catch (e) {
      if (g === generation.current) setLoadError(errorText(e))
    }
  }, [company.id])
  useEffect(() => {
    void load()
    return () => { generation.current += 1 }
  }, [load])
  // Changes made by other admins arrive over the socket.
  useEffect(() => ws.on((e) => {
    if (e.type === 'workspace.membership' && e.companyId === company.id) void load()
  }), [company.id, load])

  const onRole = useCallback(async (m: ApiWorkspaceMember, role: MutableRole) => {
    if (m.role === role) return
    setBusyId(m.id)
    setActionError(null)
    const put = (r: ApiWorkspaceMember['role']) => setMembers((cur) => cur && cur.map((x) => (x.id === m.id ? { ...x, role: r } : x)))
    put(role)
    try {
      const result = await api.updateWorkspaceMemberRole(company.id, m.id, role)
      setMembers((cur) => cur && cur.map((x) => (x.id === m.id ? result.member : x)))
    } catch (e) {
      put(m.role)
      setActionError(errorText(e))
    } finally {
      setBusyId(null)
    }
  }, [company.id])

  const [removing, setRemoving] = useState<ApiWorkspaceMember | null>(null)
  const shownRemoving = useLastPresent(removing)
  const remove = async (m: ApiWorkspaceMember) => {
    setBusyId(m.id)
    setActionError(null)
    try {
      await api.removeWorkspaceMember(company.id, m.id)
      setMembers((cur) => cur && cur.filter((x) => x.id !== m.id))
    } finally {
      setBusyId(null)
    }
  }

  return (
    <Block title={t('me.workspace.members')} hint={t('me.workspace.membersHint')}>
      {loadError && <ErrorLine message={loadError} onRetry={() => void load()} />}
      {actionError && <ErrorLine message={actionError} />}
      {members === null ? (
        !loadError && <SkeletonRows n={3} />
      ) : (
        <List>
          <LongList items={members} itemKey={(m) => m.id}>
            {(m) => <MemberRow m={m} company={company} meId={meId} busy={busyId === m.id} onRole={onRole} onRemove={setRemoving} />}
          </LongList>
        </List>
      )}
      <ConfirmDialog
        open={removing !== null}
        title={t('me.workspace.removeTitle', { name: shownRemoving?.name ?? '' })}
        body={t('me.workspace.removeConfirm')}
        action={t('me.workspace.removeMember')}
        onClose={() => setRemoving(null)}
        onConfirm={() => (removing ? remove(removing) : undefined)}
      />
    </Block>
  )
}

/** The raw invite link exists only in the create response (the server keeps a
 *  hash), so a listed invitation can hand out only its reference. */
function CopyRef({ id }: { id: string }) {
  const t = useT()
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = window.setTimeout(() => setCopied(false), 1500)
    return () => window.clearTimeout(timer)
  }, [copied])
  return (
    <button
      type="button"
      className="nx-me-btn nx-me-btn--text"
      title={t('me.invite.copyRefHint')}
      onClick={() => {
        copyText(id).then(
          () => setCopied(true),
          (e) => { haptic('error'); console.warn('[me] copy failed', e) },
        )
      }}
    >
      {copied && <ICheck />}
      {t(copied ? 'msg.copied' : 'me.invite.copyRef')}
    </button>
  )
}

type InviteState = 'awaiting' | 'shareable' | 'used' | 'revoked' | 'expired'

function inviteStatus(inv: ApiInvitation): InviteState {
  if (inv.status === 'active') return inv.email ? 'awaiting' : 'shareable'
  return inv.status === 'consumed' ? 'used' : inv.status
}

const INVITE_STATE: Record<InviteState, { label: MessageKey; tone?: 'ok' | 'wait' }> = {
  awaiting: { label: 'me.invite.status.awaiting', tone: 'wait' },
  shareable: { label: 'me.invite.status.shareable', tone: 'ok' },
  used: { label: 'me.invite.status.used' },
  revoked: { label: 'me.invite.status.revoked' },
  expired: { label: 'me.invite.status.expired' },
}

const InviteRow = memo(function InviteRow({ inv, onRevoke }: { inv: ApiInvitation; onRevoke?: (inv: ApiInvitation) => void }) {
  const t = useT()
  const locale = useLocale()
  const state = INVITE_STATE[inviteStatus(inv)]
  const meta = [
    inv.email ? null : t('me.invite.used', { used: inv.useCount, max: inv.maxUses }),
    inv.status === 'active' ? t('me.invite.expires', { when: relative(new Date(inv.expiresAt), locale) }) : null,
    inv.status === 'consumed' && inv.lastAcceptedAt ? t('me.invite.accepted', { when: relative(new Date(inv.lastAcceptedAt), locale) }) : null,
    inv.note,
  ].filter(Boolean).join(' · ')
  return (
    <Row
      find={false}
      label={<>{inv.email ?? t('me.invite.shareable')}<Badge tone={state.tone}>{t(state.label)}</Badge><Badge>{t(roleKey(inv.role))}</Badge></>}
      hint={meta || undefined}
    >
      {onRevoke && (
        <span className="nx-me-acts">
          <CopyRef id={inv.id} />
          <button type="button" className="nx-me-btn nx-me-btn--text nx-me-btn--danger" onClick={() => onRevoke(inv)}>{t('me.invite.revoke')}</button>
        </span>
      )}
    </Row>
  )
})

function CreatedInvite({ invite, onDismiss }: { invite: ApiInvitationWithToken; onDismiss: () => void }) {
  const t = useT()
  const delivery = invite.emailDelivery
  const sent = Boolean(delivery?.attempted && delivery.ok)
  return (
    <div className="nx-me-created" role="status">
      <b><ICheck />{t(sent ? 'me.invite.sent' : 'me.invite.ready')}</b>
      <p className="nx-me-text">
        {invite.email
          ? t(sent ? 'me.invite.deliveredTo' : 'me.invite.lockedTo', { email: invite.email })
          : t('me.invite.anyone', { role: t(roleKey(invite.role)) })}
      </p>
      {delivery?.attempted && !delivery.ok && (
        <ErrorLine message={t('me.invite.sendFailed', { error: delivery.error ?? t('me.invite.unknownError') })} />
      )}
      {delivery?.skipped === 'no_email_config' && <p className="nx-me-note">{t('me.invite.noEmailConfig')}</p>}
      <CopyCode value={invite.url} />
      <div className="nx-form__actions">
        <button type="button" className="nx-btn nx-btn--sm" onClick={onDismiss}>{t('me.invite.dismiss')}</button>
      </div>
    </div>
  )
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

function InviteForm({ company, onClose, onCreated }: { company: AuthCompany; onClose: () => void; onCreated?: () => void }) {
  const t = useT()
  const emailCapable = useAuth((s) => s.serverCapabilities?.invitationEmail === true)
  const [via, setVia] = useState<'link' | 'email'>('link')
  const [email, setEmail] = useState('')
  const [role, setRole] = useState<MutableRole>('member')
  const [note, setNote] = useState('')
  const [sendEmail, setSendEmail] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [created, setCreated] = useState<ApiInvitationWithToken | null>(null)

  const switchVia = (next: 'link' | 'email') => {
    setVia(next)
    setCreated(null)
    setError(null)
  }
  const submit = async () => {
    setError(null)
    setCreated(null)
    const address = email.trim()
    const invalid = via !== 'email' ? null : !address ? 'me.invite.needEmail' : !EMAIL_RE.test(address) ? 'me.invite.badEmail' : null
    if (invalid) {
      setError(t(invalid))
      return
    }
    setBusy(true)
    try {
      const inv = await api.createInvitation(company.id, via === 'email'
        ? { email: address, role, note: note.trim() || null, sendEmail: emailCapable && sendEmail }
        : { multiUse: true, role, note: note.trim() || null })
      haptic('success')
      setCreated(inv)
      setEmail('')
      setNote('')
      onCreated?.()
    } catch (e) {
      haptic('error')
      setError(errorText(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="nx-form" noValidate onSubmit={(e) => { e.preventDefault(); void submit() }}>
      <p className="nx-me-text">{t('me.invite.intro')}</p>
      <Seg
        wide
        label={t('me.invite.how')}
        value={via}
        onChange={switchVia}
        items={[{ key: 'link', label: t('me.invite.link') }, { key: 'email', label: t('me.invite.email') }]}
      />
      {via === 'email' ? (
        <>
          <label className="nx-field">
            <span className="nx-field__label">{t('me.invite.emailLabel')}</span>
            <input type="email" className="nx-input" value={email} autoComplete="off" placeholder="teammate@example.com" onChange={(e) => setEmail(e.target.value)} />
            <span className="nx-me-note">{t('me.invite.emailHint')}</span>
          </label>
          {emailCapable && (
            <List>
              <OffOnRow label={t('me.invite.sendEmail')} hint={t('me.invite.sendEmailHint')} on={sendEmail} onChange={setSendEmail} />
            </List>
          )}
        </>
      ) : (
        <p className="nx-me-note">{t('me.invite.linkHint')}</p>
      )}
      {/* Admins may invite members only; the server enforces it too. */}
      {company.role === 'owner' && (
        <div className="nx-field">
          <span className="nx-field__label">{t('me.invite.role')}</span>
          <Seg
            label={t('me.invite.role')}
            value={role}
            onChange={setRole}
            items={[{ key: 'member', label: t('me.role.member') }, { key: 'admin', label: t('me.role.admin') }]}
          />
        </div>
      )}
      <label className="nx-field">
        <span className="nx-field__label">{t('me.invite.note')}</span>
        <input className="nx-input" value={note} maxLength={120} placeholder={t('me.invite.notePh')} onChange={(e) => setNote(e.target.value)} />
      </label>
      {error && <ErrorLine message={error} />}
      {created && <CreatedInvite invite={created} onDismiss={() => setCreated(null)} />}
      <div className="nx-form__actions">
        <button type="button" className="nx-btn nx-btn--outline" onClick={onClose}>{t('me.done')}</button>
        <button type="submit" className="nx-btn nx-btn--primary" disabled={busy}>
          {busy && <Spinner />}
          {t(via === 'email' ? 'me.invite.createEmail' : 'me.invite.createLink')}
        </button>
      </div>
    </form>
  )
}

/** Invite people to `company`: from this page, the rail and the chat list. */
export function InviteDialog({ company, open, onClose, onCreated }: { company: AuthCompany; open: boolean; onClose: () => void; onCreated?: () => void }) {
  const t = useT()
  return (
    <Dialog open={open} onClose={onClose} title={t('me.invite.title', { name: company.name })}>
      <InviteForm key={company.id} company={company} onClose={onClose} onCreated={onCreated} />
    </Dialog>
  )
}

function Invitations({ company, route }: { company: AuthCompany; route: Route }) {
  const t = useT()
  const [list, setList] = useState<ApiInvitation[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [showPast, setShowPast] = useState(false)
  const load = useCallback(async () => {
    setLoadError(null)
    try {
      setList(await api.listInvitations(company.id))
    } catch (e) {
      setLoadError(errorText(e))
    }
  }, [company.id])
  useEffect(() => { void load() }, [load])

  const pending = useMemo(() => (list ?? []).filter((i) => i.status === 'active'), [list])
  const past = useMemo(() => (list ?? []).filter((i) => i.status !== 'active'), [list])

  const [revoking, setRevoking] = useState<ApiInvitation | null>(null)
  const shownRevoking = useLastPresent(revoking)
  const revoke = async (inv: ApiInvitation) => {
    await api.revokeInvitation(company.id, inv.id)
    await load()
  }

  return (
    <Block title={t('me.invite.pending')}>
      {loadError && <ErrorLine message={loadError} onRetry={() => void load()} />}
      <List>
        <Row label={t('me.invite.open')} hint={t('me.invite.expiry')}>
          <button type="button" className="nx-me-btn nx-me-btn--primary" onClick={() => openSheet(route, 'invite')}>
            <IPlus />
            {t('me.invite.openButton')}
          </button>
        </Row>
        {list === null
          ? !loadError && <SkeletonRow />
          : pending.length === 0
            ? <p className="nx-me-empty">{t('me.invite.none')}</p>
            : <LongList items={pending} itemKey={(i) => i.id}>{(inv) => <InviteRow inv={inv} onRevoke={setRevoking} />}</LongList>}
        {past.length > 0 && (
          <DisclosureRow open={showPast} onToggle={() => setShowPast((v) => !v)} label={count(t, past.length, 'me.invite.pastOne', 'me.invite.past')}>
            <span className="nx-me-row__text"><span className="nx-me-row__label">{count(t, past.length, 'me.invite.pastOne', 'me.invite.past')}</span></span>
          </DisclosureRow>
        )}
      </List>
      {showPast && past.length > 0 && (
        <List dim>
          <LongList items={past} itemKey={(i) => i.id}>{(inv) => <InviteRow inv={inv} />}</LongList>
        </List>
      )}
      <InviteDialog
        company={company}
        open={route.search.get('sheet') === 'invite'}
        onClose={() => closeSheet('invite')}
        onCreated={() => void load()}
      />
      <ConfirmDialog
        open={revoking !== null}
        title={t('me.invite.revokeTitle', { name: shownRevoking?.email ?? t('me.invite.shareable') })}
        body={t('me.invite.revokeConfirm')}
        action={t('me.invite.revoke')}
        onClose={() => setRevoking(null)}
        onConfirm={() => (revoking ? revoke(revoking) : undefined)}
      />
    </Block>
  )
}

const FIRED_STAMP: Intl.DateTimeFormatOptions = { dateStyle: 'medium', timeStyle: 'short' }
const FIRED_EXACT: Intl.DateTimeFormatOptions = { dateStyle: 'full', timeStyle: 'medium' }

const FiredAgentRow = memo(function FiredAgentRow({ agent, busy, onRehire }: {
  agent: Participant
  busy: boolean
  onRehire: (agent: Participant) => void
}) {
  const t = useT()
  const locale = useLocale()
  const departed = agent.departedAt ? new Date(agent.departedAt) : null
  const validDate = departed !== null && !Number.isNaN(departed.getTime())
  const firedStamp = validDate ? dateFormatter(locale, FIRED_STAMP).format(departed) : null
  const firedTitle = validDate ? dateFormatter(locale, FIRED_EXACT).format(departed) : undefined
  const firedLabel = firedStamp ? t('agents.departedOn', { date: firedStamp }) : null
  return (
    <Row
      find={false}
      lead={<span className="nx-me-gone"><Avatar p={agent} size={28} presence={false} /></span>}
      label={agent.name}
      hint={(agent.role || firedLabel) ? (
        <span className="nx-me-row__line">
          {agent.role && <>{agent.role}{firedLabel && ' · '}</>}
          {firedLabel && <time className="nx-me-time" dateTime={agent.departedAt ?? undefined} title={firedTitle}>{firedLabel}</time>}
        </span>
      ) : undefined}
    >
      <button
        type="button"
        className="nx-me-btn"
        disabled={busy}
        aria-busy={busy || undefined}
        onClick={() => onRehire(agent)}
      >
        {busy ? <Spinner /> : <IRepeat />}
        {t('agents.rehire')}
      </button>
    </Row>
  )
})

function FiredAgents() {
  const t = useT()
  const loaded = useParticipants((s) => s.loaded)
  const byId = useParticipants((s) => s.byId)
  const fired = useMemo(() => departedAgentsOf(Object.values(byId)), [byId])
  const [loadError, setLoadError] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [busyIds, setBusyIds] = useState<ReadonlySet<string>>(() => new Set())
  const busyRef = useRef(new Set<string>())
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => { alive.current = false }
  }, [])
  const refresh = useCallback(() => {
    setLoadError(false)
    void useParticipants.getState().refresh().then(() => {
      if (alive.current) setLoadError(!useParticipants.getState().loaded)
    })
  }, [])
  useEffect(refresh, [refresh])

  const onRehire = useCallback(async (agent: Participant) => {
    if (busyRef.current.has(agent.id)) return
    busyRef.current.add(agent.id)
    setBusyIds(new Set(busyRef.current))
    setActionError(null)
    try {
      await api.rehireAgent(agent.id)
      await refreshRoster()
      haptic('success')
    } catch (e) {
      haptic('error')
      if (alive.current) setActionError(t('agents.rehireFailed', { error: errorText(e) }))
    } finally {
      busyRef.current.delete(agent.id)
      if (alive.current) setBusyIds(new Set(busyRef.current))
    }
  }, [t])

  return (
    <Block title={t('me.workspace.firedAgents')} hint={t('me.workspace.firedAgentsHint')}>
      {!loaded && loadError && <ErrorLine message={t('agents.loadFailed')} onRetry={refresh} />}
      {actionError && <ErrorLine message={actionError} />}
      {!loaded ? (
        !loadError && <SkeletonRows n={2} />
      ) : (
        <List>
          {fired.length === 0
            ? <p className="nx-me-empty">{t('me.workspace.firedNone')}</p>
            : (
              <LongList items={fired} itemKey={(a) => a.id}>
                {(agent) => <FiredAgentRow agent={agent} busy={busyIds.has(agent.id)} onRehire={onRehire} />}
              </LongList>
            )}
        </List>
      )}
    </Block>
  )
}

/** Creates a workspace and opens it, from this page and from the rail.
 *  `onCreated` runs before the switch, while the old workspace still shows. */
export function CreateWorkspaceDialog({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: () => void }) {
  const t = useT()
  const addCompany = useAuth((s) => s.addCompany)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const close = () => { setName(''); setErr(null); onClose() }
  const submit = async () => {
    const trimmed = name.trim()
    if (!trimmed || busy) return
    setBusy(true)
    setErr(null)
    try {
      const created = await api.createCompany(trimmed)
      onCreated()
      addCompany({ id: created.id, name: created.name, slug: created.slug, role: created.role })
      close()
    } catch (e) {
      setErr(errorText(e))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Dialog open={open} onClose={close} title={t('company.createNew')}>
      <form className="nx-form" onSubmit={(e) => { e.preventDefault(); void submit() }}>
        <input
          className="nx-input"
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t('company.workspaceNamePh')}
          aria-label={t('company.workspaceNamePh')}
          autoFocus
        />
        {err && <p className="nx-form__error" role="alert">{err}</p>}
        <div className="nx-form__actions">
          <button type="button" className="nx-btn nx-btn--outline" onClick={close}>{t('common.cancel')}</button>
          <button type="submit" className="nx-btn nx-btn--primary" disabled={!name.trim() || busy} aria-busy={busy || undefined}>
            {t('company.createBtn')}
          </button>
        </div>
      </form>
    </Dialog>
  )
}

function DeleteWorkspaceForm({ company }: { company: AuthCompany }) {
  const t = useT()
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const submit = async () => {
    if (typed !== company.name) return
    setBusy(true)
    setError(null)
    try {
      const result = await api.deleteCompany(company.id, typed)
      haptic('success')
      // The next workspace opens on this page; its own delete dialog must not.
      dropSheet()
      if (useAuth.getState().removeCompany(company.id, result.nextCompanyId)) ws.reconnect()
    } catch (e) {
      haptic('error')
      setError(errorText(e))
      setBusy(false)
    }
  }
  return (
    <form className="nx-form" onSubmit={(e) => { e.preventDefault(); void submit() }}>
      <p className="nx-me-text">{t('me.workspace.deleteHint')}</p>
      <label className="nx-field">
        <span className="nx-field__label">{t('me.workspace.typeName', { name: company.name })}</span>
        <input className="nx-input" value={typed} disabled={busy} autoComplete="off" onChange={(e) => setTyped(e.target.value)} />
      </label>
      {error && <ErrorLine message={error} />}
      <div className="nx-form__actions">
        <button type="button" className="nx-btn nx-btn--outline" disabled={busy} onClick={() => closeSheet('delete-workspace')}>{t('common.cancel')}</button>
        <button type="submit" className="nx-btn nx-me-destroy" disabled={busy || typed !== company.name}>
          {busy && <Spinner />}
          {t('me.workspace.delete')}
        </button>
      </div>
    </form>
  )
}

function MemberAgentManagement({ company }: { company: AuthCompany }) {
  const t = useT()
  const setCompanySettings = useAuth((s) => s.setCompanySettings)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const on = company.membersCanManageAgents === true

  const toggle = async (next: boolean) => {
    setBusy(true)
    setError(null)
    setCompanySettings(company.id, { membersCanManageAgents: next })
    try {
      const saved = await api.updateCompanySettings(company.id, { membersCanManageAgents: next })
      setCompanySettings(company.id, { membersCanManageAgents: saved.membersCanManageAgents })
    } catch (e) {
      setCompanySettings(company.id, { membersCanManageAgents: on })
      setError(errorText(e))
      haptic('error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <List>
      <OffOnRow
        label={t('me.workspace.memberAgents')}
        hint={t('me.workspace.memberAgentsHint')}
        on={on}
        busy={busy}
        error={error}
        onChange={(next) => { void toggle(next) }}
      />
    </List>
  )
}

export function WorkspacePage({ route }: { route: Route }) {
  const t = useT()
  const companies = useAuth((s) => s.companies)
  const activeId = useAuth((s) => s.activeCompanyId)
  const setActive = useAuth((s) => s.setActiveCompany)
  const active = companies.find((c) => c.id === activeId) ?? null
  const admin = active?.role === 'owner' || active?.role === 'admin'
  const canManageAgents = useCanManageAgents()
  const sheet = route.search.get('sheet')
  return (
    <>
      <List>
        <Row label={t('me.workspace.switch')} hint={t('me.workspace.switchHint')}>
          <PopUp
            label={t('me.workspace.switch')}
            value={activeId ?? ''}
            onChange={(id) => {
              if (id === activeId) return
              dropSheet()
              setActive(id)
            }}
            items={companies.map((c) => ({ key: c.id, label: c.name, detail: t(roleKey(c.role)) }))}
          />
        </Row>
        <Row label={t('company.createNew')}>
          <button type="button" className="nx-me-btn" onClick={() => openSheet(route, 'new-workspace')}>
            {t('me.workspace.newButton')}
          </button>
        </Row>
      </List>
      {active && admin && <MemberAgentManagement key={`a-${active.id}`} company={active} />}
      {active && admin && <Members key={`m-${active.id}`} company={active} />}
      {active && admin && <Invitations key={`i-${active.id}`} company={active} route={route} />}
      {active && canManageAgents && <FiredAgents key={`f-${active.id}`} />}
      {active?.role === 'owner' && (
        <List>
          <Row
            label={t('me.workspace.deleteLabel', { name: active.name })}
            hint={t(companies.length > 1 ? 'me.workspace.deleteHint' : 'me.workspace.onlyOne')}
          >
            <button
              type="button"
              className="nx-me-btn nx-me-btn--text nx-me-btn--danger"
              disabled={companies.length <= 1}
              onClick={() => openSheet(route, 'delete-workspace')}
            >
              {t('me.workspace.deleteOpen')}
            </button>
          </Row>
        </List>
      )}
      <CreateWorkspaceDialog open={sheet === 'new-workspace'} onClose={() => closeSheet('new-workspace')} onCreated={dropSheet} />
      {active && (
        <Dialog
          open={sheet === 'delete-workspace' && active.role === 'owner' && companies.length > 1}
          onClose={() => closeSheet('delete-workspace')}
          title={t('me.workspace.deleteTitle', { name: active.name })}
        >
          <DeleteWorkspaceForm company={active} />
        </Dialog>
      )}
    </>
  )
}
