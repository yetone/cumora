/**
 * An invite link's page, which is also its sign-in: who invited you, to which
 * workspace and why, then the provider buttons. Signing in joins once and
 * lands in the workspace; a refused join keeps the page with a retry. On the
 * public web host the joined session goes on to the desktop hand-off.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, type ApiInvitationPreview } from '@/api/client'
import { useLocale, useT, type MessageKey } from '@/lib/i18n'
import { useAuth } from '@/stores/auth'
import { relative } from '../format'
import { IAlert, IBan, ICheck, IClock, ILinkOff, IRefresh, IUser } from '../ui/icons'
import { Spinner } from '../ui/primitives'
import { EntryPage, StateCard } from './Card'
import { clearPendingInvite } from './invites'
import { ProviderButtons, SignInError, useSignIn } from './providers'
import { ServerSwitch } from './ServerSwitch'
import { useProviders } from './SignIn'

const ROLE: Record<string, MessageKey> = { owner: 'me.role.owner', admin: 'me.role.admin', member: 'me.role.member' }

export function InvitePage({ token, onDone }: { token: string; onDone: () => void }) {
  const t = useT()
  const session = useAuth((s) => s.token)
  const signedIn = useAuth((s) => !!s.token && !!s.user?.id)
  const user = useAuth((s) => s.user)
  const [preview, setPreview] = useState<ApiInvitationPreview | null>(null)
  const [previewErr, setPreviewErr] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [acceptErr, setAcceptErr] = useState<string | null>(null)
  const [joined, setJoined] = useState(false)
  const alive = useRef(true)
  useEffect(() => { alive.current = true; return () => { alive.current = false } }, [])

  const loadPreview = useCallback(async () => {
    setPreviewErr(null)
    setPreview(null)
    try {
      const r = await api.previewInvitation(token)
      if (alive.current) setPreview(r)
    } catch (e) {
      if (alive.current) setPreviewErr(e instanceof Error ? e.message : String(e))
    }
  }, [token])
  useEffect(() => { void loadPreview() }, [loadPreview, session])

  const leave = useCallback(() => { clearPendingInvite(); onDone() }, [onDone])

  const accept = useCallback(async () => {
    setBusy(true); setAcceptErr(null)
    try {
      const r = await api.acceptInvitation(token)
      const auth = useAuth.getState()
      try {
        const me = await api.authMe()
        auth.setMe(me.user, me.companies, r.company.id)
        auth.setServerCapabilities(me.serverCapabilities)
      } catch {
        const list = await api.listCompanies().catch(() => null)
        if (list && auth.user) auth.setMe(auth.user, list.map((c) => ({ id: c.id, name: c.name, slug: c.slug, role: c.role })), r.company.id)
        else auth.setActiveCompany(r.company.id)
      }
      if (!alive.current) return
      setJoined(true)
      leave()
    } catch (e) {
      if (!alive.current) return
      setAcceptErr(e instanceof Error ? e.message : String(e))
      setBusy(false)
    }
  }, [token, leave])

  // Joins at most once per session: a refused join (the free plan's seat cap
  // answers 403) waits for the person's own retry instead of posting again.
  const autoAcceptedFor = useRef<string | null>(null)
  useEffect(() => {
    if (!session) return
    if (preview?.status !== 'valid') return
    if (busy) return
    if (joined) return
    if (autoAcceptedFor.current === session) return
    autoAcceptedFor.current = session
    void accept()
  }, [session, preview, busy, accept, joined])

  const inv = preview?.invitation
  const company = inv?.company.name ?? 'Cumora'
  const continueButton = signedIn && <button type="button" className="nx-btn nx-btn--outline" onClick={leave}>{t('inviteAccept.continueToCumora')}</button>

  let body: JSX.Element
  if (previewErr) {
    body = (
      <StateCard
        icon={<IRefresh />}
        title={t('inviteAccept.couldntLoadTitle')}
        body={t('inviteAccept.couldntLoadBody')}
        detail={<p className="nx-signin__error" role="alert">{previewErr}</p>}
        actions={<><button type="button" className="nx-btn nx-btn--primary" onClick={() => void loadPreview()}>{t('common.tryAgain')}</button>{continueButton}</>}
      />
    )
  } else if (!preview) {
    body = <StateCard icon="spin" title={t('inviteAccept.checking')} />
  } else if (preview.status === 'not_found') {
    body = <StateCard icon={<ILinkOff />} title={t('inviteAccept.linkBrokenTitle')} body={t('inviteAccept.linkBrokenBody')} actions={continueButton} />
  } else if (preview.status === 'revoked') {
    body = <StateCard icon={<IBan />} title={t('inviteAccept.revokedTitle')} body={t('inviteAccept.revokedBody', { name: company })} actions={continueButton} />
  } else if (preview.status === 'expired') {
    body = <StateCard icon={<IClock />} title={t('inviteAccept.expiredTitle')} body={t('inviteAccept.expiredBody', { name: company })} actions={continueButton} />
  } else if (preview.status === 'consumed') {
    body = <StateCard icon={<ICheck />} title={t('inviteAccept.usedTitle')} body={t('inviteAccept.usedBody', { name: company })} actions={continueButton} />
  } else if (preview.status === 'wrong_email') {
    body = (
      <StateCard
        icon={<IUser />}
        title={t('inviteAccept.wrongAccount')}
        body={t('inviteAccept.wrongAccountBody', { company, email: inv?.email ?? '', current: user?.email ?? '' })}
        actions={<button type="button" className="nx-btn nx-btn--primary" onClick={() => useAuth.getState().clear()}>{t('common.signOut')}</button>}
      />
    )
  } else if (preview.status === 'already_member') {
    body = (
      <StateCard
        icon={<ICheck />}
        title={t('inviteAccept.alreadyIn', { name: company })}
        body={t('inviteAccept.alreadyInBody')}
        actions={(
          <button
            type="button"
            className="nx-btn nx-btn--primary"
            onClick={() => { if (inv) useAuth.getState().setActiveCompany(inv.company.id); leave() }}
          >{t('inviteAccept.openWorkspace', { name: company })}</button>
        )}
      />
    )
  } else if (!inv) {
    body = <StateCard icon={<ILinkOff />} title={t('inviteAccept.linkBrokenTitle')} body={t('inviteAccept.linkBrokenBody')} actions={continueButton} />
  } else if (!signedIn) {
    return <InviteSignIn token={token} invitation={inv} />
  } else if (acceptErr) {
    body = (
      <StateCard
        icon={<IAlert />}
        tone="bad"
        title={t('inviteAccept.joinFailed')}
        detail={<p className="nx-signin__error" role="alert">{acceptErr}</p>}
        actions={(
          <>
            <button type="button" className="nx-btn nx-btn--primary" onClick={() => void accept()}>{t('inviteAccept.joinAs', { company, role: roleName(t, inv.role) })}</button>
            <button type="button" className="nx-btn nx-btn--outline" onClick={leave}>{t('inviteAccept.notNow')}</button>
          </>
        )}
      />
    )
  } else {
    body = (
      <>
        <span className="nx-invite__tile" aria-hidden>{tileLetter(company)}</span>
        <h1 className="nx-entry__title nx-entry__title--hero">{company}</h1>
        <p className="nx-entry__status" aria-busy="true"><Spinner />{t('inviteAccept.joinBusy', { name: company })}</p>
      </>
    )
  }
  return <EntryPage>{body}</EntryPage>
}

function InviteSignIn({ token, invitation }: { token: string; invitation: NonNullable<ApiInvitationPreview['invitation']> }) {
  const t = useT()
  const locale = useLocale()
  const signIn = useSignIn(token)
  const { gitlab } = useProviders()
  const company = invitation.company.name
  const inviter = invitation.inviterName
  return (
    <EntryPage>
      {inviter && (
        <p className="nx-invite__from">
          <span className="nx-invite__face" aria-hidden>{tileLetter(inviter)}</span>
          <span>{t('inviteAccept.invitedBy', { name: inviter })}</span>
        </p>
      )}
      <span className="nx-invite__tile" aria-hidden>{tileLetter(company)}</span>
      <h1 className="nx-entry__title nx-entry__title--hero">{company}</h1>
      <p className="nx-entry__sub">
        {t('inviteAccept.roleLine', { role: roleName(t, invitation.role), when: relative(new Date(invitation.expiresAt), locale) })}
      </p>
      {invitation.note && (
        <div className="nx-entry__quote">
          {inviter ? t('inviteAccept.noteBy', { name: inviter }) : t('inviteAccept.note')}
          <p>{invitation.note}</p>
        </div>
      )}
      <ProviderButtons signIn={signIn} gitlab={gitlab} />
      <SignInError err={signIn.err} />
      <p className="nx-entry__hint">{t('inviteAccept.signInHint', { name: company })}</p>
      <p className="nx-signin__note">{t('auth.note')}</p>
      <ServerSwitch />
    </EntryPage>
  )
}

function roleName(t: ReturnType<typeof useT>, role: string): string {
  return ROLE[role] ? t(ROLE[role]) : role
}

function tileLetter(name: string): string {
  return Array.from(name.trim())[0]?.toUpperCase() ?? '?'
}
