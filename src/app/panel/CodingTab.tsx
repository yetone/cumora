/**
 * Coding = the coding machine sessions (BYOA Claude/Codex worktrees and T3 Code
 * threads) launched for this room, grouped by standing (waiting first; closed
 * sessions leave the list as soon as cleanup removes their worktree). Follows
 * `coding.updated` on the workspace WebSocket and reloads when the window
 * returns to the foreground without clearing what is on screen. A row opens the
 * session detail in place (`?coding=<id>`) with copyable branch/SHA/ID facts,
 * standing-trust toggle (BYOA, owners/admins), close/cleanup action
 * (owners/admins), publish approval history with jump-to-message, and
 * quote-in-chat (tap button or swipe left on touch).
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { api, ws, type ApiCodingPublishRequest, type ApiCodingSessionDetail } from '@/api/client'
import { useLocale, useT } from '@/lib/i18n'
import { useApp } from '@/stores/app'
import { useParticipants } from '@/stores/participants'
import type { Conversation, Participant } from '@/types'
import type { CodingSession, CodingStanding } from '../../../shared/coding'
import { ConfirmDialog } from '../chat/RoomDialogs'
import { dateTime, elapsed, exactTime, relative } from '../format'
import { haptic } from '../haptics'
import { useAdmin, useCopy, useNow, useSwipe } from '../hooks'
import { ROOM_SHEET, getRoute, goBack, linkClick, useRoute, withRoute } from '../router'
import { Avatar } from '../ui/Avatar'
import { ICheck, IChevronRight, IClock, ICopy, IExternal, IInfo, IReply, IX } from '../ui/icons'
import { IconButton, Spinner, Switch } from '../ui/primitives'
import {
  appendQuoteToDraft, fullCodingFacts, groupCodingSessions, isCodingSessionLive,
  isCodingSessionTerminal, isCustomSchemeLink, isPullRequestLink,
  quoteSessionText, sessionElapsedMs, shortSha, shouldShowDetailSeparate,
} from './coding'
import { JobBar } from './JobBar'
import { setRoomPopup, usePanelDocked } from './layout'
import { Waiting } from './parts'
import './coding.css'

const PARAM = 'coding'

// Keep each room's latest list in memory so reopening the tab paints immediately
// and plays the entrance animation only once per room per session.
const roomCache = new Map<string, CodingSession[]>()

function errorMessage(e: unknown): string {
  return e instanceof Error ? e.message : String(e)
}

function StandingGlyph({ standing }: { standing: CodingStanding }) {
  switch (standing) {
    case 'waiting': return <span className="nx-coding-icon" data-tone="warn"><IInfo /></span>
    case 'running': return <span className="nx-coding-icon" data-tone="live"><Spinner /></span>
    case 'queued': return <span className="nx-coding-icon"><IClock /></span>
    case 'completed': return <span className="nx-coding-icon" data-tone="live"><ICheck /></span>
    case 'failed': return <span className="nx-coding-icon" data-tone="bad"><IX /></span>
    case 'closed': return <span className="nx-coding-icon"><ICheck /></span>
  }
}

function CopyLine({ value, display, label }: { value: string; display?: string; label: string }) {
  const { done, label: copyLabel, copy } = useCopy()
  return (
    <span className="nx-coding-detail__copy">
      <span className="nx-mono">{display ?? value}</span>
      <IconButton small label={done ? copyLabel : label} onClick={() => copy(value)}>
        {done === 'copied' ? <ICheck /> : <ICopy />}
      </IconButton>
    </span>
  )
}

function openSessionHref(sessionId: string): string {
  return withRoute(getRoute(), { params: { [PARAM]: sessionId } })
}

function SessionElapsed({ session }: { session: CodingSession }) {
  const live = isCodingSessionLive(session.standing)
  const now = useNow(live)
  const ms = sessionElapsedMs(session, live && now > 0 ? now : undefined)
  if (ms === null) return null
  return <span className="nx-mono">{elapsed(ms)}</span>
}

const SessionRow = memo(function SessionRow({
  session, showAgent, phone, onQuote,
}: {
  session: CodingSession
  showAgent: boolean
  phone: boolean
  onQuote: ((s: CodingSession) => void) | null
}) {
  const t = useT()
  const locale = useLocale()
  const agent = useParticipants((s) => (showAgent ? s.byId[session.agentId] : undefined))
  const swipeRef = useSwipe(onQuote ? () => onQuote(session) : null)
  const sha = shortSha(session.headSha)
  const activityIso = session.lastActivityAt ?? session.updatedAt
  const prefixMeta = [
    agent?.name,
    session.projectKey,
    session.backend === 'byoa' ? t('coding.backend.byoa') : t('coding.backend.t3'),
    sha,
  ].filter(Boolean).join(' · ')
  const hasElapsed = sessionElapsedMs(session) !== null

  return (
    <div ref={swipeRef} className="nx-coding-row" data-haptic>
      {onQuote && <span className="nx-swipe" aria-hidden><IReply /></span>}
      <a
        className="nx-coding-row__open"
        href={openSessionHref(session.id)}
        onClick={(ev) => linkClick(ev, { replace: phone })}
      >
        <StandingGlyph standing={session.standing} />
        {agent && <Avatar p={agent} size={22} />}
        <span className="nx-coding-row__body">
          <span className="nx-coding-row__title">{session.title}</span>
          <span className="nx-coding-row__meta">
            <span>{prefixMeta}</span>
          </span>
          <span className="nx-coding-row__meta">
            {hasElapsed && (
              <>
                <SessionElapsed session={session} />
                <span aria-hidden>·</span>
              </>
            )}
            <span>{relative(new Date(activityIso), locale)}</span>
          </span>
          {session.standing === 'running' && session.command && (
            <span className="nx-coding-row__cmd nx-mono">{session.command}</span>
          )}
          {session.standing === 'failed' && session.exitReason && (
            <span className="nx-coding-row__reason">{session.exitReason}</span>
          )}
        </span>
      </a>
      {session.link && (
        <span className="nx-coding-row__badge nx-mono">
          {isPullRequestLink(session.link) ? t('coding.prBadge') : t('coding.linkBadge')}
        </span>
      )}
      <IChevronRight className="nx-coding-row__chev" />
    </div>
  )
})

function SessionDetail({
  sessionId, listed, room, phone, onQuote, onJumpMessage, onChanged,
}: {
  sessionId: string
  listed?: CodingSession
  room: Conversation
  phone: boolean
  onQuote: ((s: CodingSession) => void) | null
  onJumpMessage: (messageId: string) => void
  onChanged: () => void
}) {
  const t = useT()
  const locale = useLocale()
  const isAdmin = useAdmin()
  const [detail, setDetail] = useState<ApiCodingSessionDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [trustBusy, setTrustBusy] = useState(false)
  const [trustErr, setTrustErr] = useState<string | null>(null)
  const [controlBusy, setControlBusy] = useState<'stop' | 'retry' | null>(null)
  const [controlErr, setControlErr] = useState<string | null>(null)
  const [confirmForceKill, setConfirmForceKill] = useState(false)
  const [confirmCancelQueued, setConfirmCancelQueued] = useState(false)
  const [confirmCancel, setConfirmCancel] = useState(false)
  const copyDetail = useCopy()
  const copyOutput = useCopy()
  const copyStderr = useCopy()

  const load = useCallback(async () => {
    try {
      const data = await api.getCodingSession(sessionId)
      setDetail(data)
      setError(null)
    } catch (e) {
      setError(errorMessage(e))
    }
  }, [sessionId])

  useEffect(() => {
    let live = true
    const run = async () => {
      if (document.hidden) return
      try {
        const data = await api.getCodingSession(sessionId)
        if (live) { setDetail(data); setError(null) }
      } catch (e) {
        if (live) setError(errorMessage(e))
      }
    }
    void run()
    const off = ws.on((e) => {
      if (e.type === 'hello' || (e.type === 'coding.updated' && e.sessionId === sessionId)) void run()
    })
    const onVisible = () => { if (!document.hidden) void run() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      live = false
      off()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [sessionId])

  const s = detail ?? listed
  const agent = useParticipants((st) => (s ? st.byId[s.agentId] : undefined))
  const canQuote = !!s && !!onQuote && quoteSessionText(s, room) !== null
  const bar = <JobBar param={PARAM} phone={phone} label={t('panel.back')} title={s?.title ?? t('panel.coding')} />

  if (!s) {
    return (
      <div className="nx-job">
        {bar}
        {error
          ? (
            <div className="nx-empty" role="alert">
              <b>{t('coding.loadFailed')}</b>
              <span>{error}</span>
              <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={() => void load()}>{t('common.tryAgain')}</button>
            </div>
          )
          : <Waiting label={t('coding.loading')} />}
      </div>
    )
  }

  const sha = shortSha(s.headSha)
  const link = s.link
  const linkLabel = link
    ? (isPullRequestLink(link) ? t('coding.openPr') : isCustomSchemeLink(link) ? t('coding.openInT3') : t('coding.openLink'))
    : null
  const externalAttrs = link && !isCustomSchemeLink(link)
    ? { target: '_blank' as const, rel: 'noopener noreferrer' }
    : {}

  const toggleTrust = async (enabled: boolean) => {
    setTrustBusy(true)
    setTrustErr(null)
    try {
      const res = await api.setCodingTrust(s.id, enabled)
      setDetail((prev) => (prev ? { ...prev, trusted: res.enabled } : prev))
      haptic('success')
      onChanged()
    } catch (e) {
      haptic('error')
      setTrustErr(errorMessage(e))
    } finally {
      setTrustBusy(false)
    }
  }

  const stopSession = async () => {
    setControlBusy('stop')
    setControlErr(null)
    try {
      await api.stopCodingSession(s.id)
      haptic('success')
      await load()
      onChanged()
    } catch (e) {
      haptic('error')
      setControlErr(errorMessage(e))
    } finally {
      setControlBusy(null)
    }
  }

  const forceKillSession = async () => {
    setControlErr(null)
    await api.killCodingSession(s.id)
    haptic('success')
    setConfirmForceKill(false)
    await load()
    onChanged()
  }

  const cancelQueued = async () => {
    setControlErr(null)
    await api.cancelQueuedCodingWork(s.id)
    haptic('success')
    setConfirmCancelQueued(false)
    await load()
    onChanged()
  }

  const retrySession = async () => {
    setControlBusy('retry')
    setControlErr(null)
    try {
      await api.retryCodingSession(s.id)
      haptic('success')
      await load()
      onChanged()
    } catch (e) {
      haptic('error')
      setControlErr(errorMessage(e))
    } finally {
      setControlBusy(null)
    }
  }

  const cancelSession = async () => {
    await api.cancelCodingSession(s.id)
    haptic('success')
    setConfirmCancel(false)
    await load()
    onChanged()
  }

  const stopNotice = s.standing === 'running' && s.stopRequested === 'graceful'
    ? t('coding.stopRequestedNotice')
    : s.standing === 'running' && s.stopRequested === 'force'
      ? t('coding.forceKillRequestedNotice')
      : null

  return (
    <div className="nx-job">
      {bar}
      <p className="nx-coding-detail__status">
        <StandingGlyph standing={s.standing} />
        {agent && (
          <span className="nx-coding-detail__agent">
            <Avatar p={agent} size={18} />
            {agent.name}
          </span>
        )}
        <span>
          {[
            t(`coding.standing.${s.standing}`),
            s.projectKey,
            s.backend === 'byoa' ? t('coding.backend.byoa') : t('coding.backend.t3'),
            relative(new Date(s.lastActivityAt ?? s.updatedAt), locale),
          ].filter(Boolean).join(' · ')}
        </span>
      </p>

      {stopNotice && (
        <p className="nx-coding-detail__notice" role="status">{stopNotice}</p>
      )}
      {controlErr && <p className="nx-field__error" role="alert">{controlErr}</p>}

      <div className="nx-coding-detail__acts">
        {link && linkLabel && (
          <a
            className={`nx-btn nx-btn--sm ${s.standing === 'waiting' ? 'nx-btn--primary' : 'nx-btn--outline'}`}
            href={link}
            {...externalAttrs}
          >
            {linkLabel}
            {!isCustomSchemeLink(link) && <IExternal />}
          </a>
        )}
        {canQuote && onQuote && (
          <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={() => onQuote(s)}>
            {t('coding.quote')}
          </button>
        )}
        {isAdmin && s.standing === 'running' && (
          <>
            <button
              type="button"
              className="nx-btn nx-btn--outline nx-btn--sm"
              disabled={controlBusy !== null || s.stopRequested !== null}
              aria-busy={controlBusy === 'stop' || s.stopRequested === 'graceful' || undefined}
              onClick={() => void stopSession()}
            >
              {(controlBusy === 'stop' || s.stopRequested === 'graceful') && <Spinner />}
              {t(controlBusy === 'stop' || s.stopRequested === 'graceful' ? 'coding.stopping' : 'coding.stopSession')}
            </button>
            {s.backend === 'byoa' && (
              <button
                type="button"
                className="nx-btn nx-btn--outline nx-btn--danger nx-btn--sm"
                disabled={controlBusy !== null || s.stopRequested === 'force'}
                aria-busy={s.stopRequested === 'force' || undefined}
                onClick={() => setConfirmForceKill(true)}
              >
                {s.stopRequested === 'force' && <Spinner />}
                {t(s.stopRequested === 'force' ? 'coding.forceKilling' : 'coding.forceKillSession')}
              </button>
            )}
          </>
        )}
        {isAdmin && s.standing === 'queued' && (
          <>
            <button
              type="button"
              className="nx-btn nx-btn--outline nx-btn--sm"
              disabled={controlBusy !== null}
              aria-busy={controlBusy === 'retry' || undefined}
              onClick={() => void retrySession()}
            >
              {controlBusy === 'retry' && <Spinner />}
              {t(controlBusy === 'retry' ? 'coding.retrying' : 'coding.retryQueued')}
            </button>
            <button
              type="button"
              className="nx-btn nx-btn--outline nx-btn--danger nx-btn--sm"
              disabled={controlBusy !== null}
              onClick={() => setConfirmCancelQueued(true)}
            >
              {t('coding.cancelQueued')}
            </button>
          </>
        )}
        {isAdmin && s.standing === 'failed' && detail?.canRetry && (
          <button
            type="button"
            className="nx-btn nx-btn--outline nx-btn--sm"
            disabled={controlBusy !== null}
            aria-busy={controlBusy === 'retry' || undefined}
            onClick={() => void retrySession()}
          >
            {controlBusy === 'retry' && <Spinner />}
            {t(controlBusy === 'retry' ? 'coding.retrying' : 'coding.retrySession')}
          </button>
        )}
        {isAdmin && s.standing !== 'closed' && (
          <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" disabled={controlBusy !== null} onClick={() => setConfirmCancel(true)}>
            {t('coding.closeSession')}
          </button>
        )}
      </div>

      <dl className="nx-computer__grid">
        {fullCodingFacts((() => {
          const items: Array<{ key: string; label: string; value: ReactNode; wide?: boolean }> = []
          if (s.command) {
            items.push({
              key: 'command',
              label: t('coding.command'),
              wide: true,
              value: <CopyLine value={s.command} label={t('coding.copyCommand')} />,
            })
          }
          if (sessionElapsedMs(s) !== null) {
            items.push({
              key: 'elapsed',
              label: t('coding.elapsed'),
              value: <SessionElapsed session={s} />,
            })
          }
          const activityIso = s.lastActivityAt ?? s.updatedAt
          const activityDate = new Date(activityIso)
          items.push({
            key: 'lastActivity',
            label: t('coding.lastActivity'),
            value: (
              <span className="nx-coding-detail__time" title={exactTime(activityDate, locale)}>
                <span>{relative(activityDate, locale)}</span>
                <span className="nx-mono nx-coding-detail__time-clock">{dateTime(activityIso, locale)}</span>
              </span>
            ),
          })
          if (isCodingSessionTerminal(s.standing) && s.exitReason) {
            items.push({
              key: 'exitReason',
              label: t('coding.exitReason'),
              wide: true,
              value: (
                <span className={s.standing === 'failed' ? 'nx-coding-detail__reason--bad' : undefined}>
                  {s.exitReason}
                </span>
              ),
            })
          }
          if (s.branch) {
            items.push({
              key: 'branch',
              label: t('coding.branch'),
              wide: true,
              value: <CopyLine value={s.branch} label={t('coding.copyBranch')} />,
            })
          }
          if (sha && s.headSha) {
            items.push({
              key: 'commit',
              label: t('coding.commit'),
              value: <CopyLine value={s.headSha} display={sha} label={t('coding.copyCommit')} />,
            })
          }
          items.push({
            key: 'session',
            label: t('coding.sessionId'),
            value: <CopyLine value={s.id} display={s.id.slice(0, 8)} label={t('coding.copySessionId')} />,
          })
          return items
        })()).map((f) => (
          <div key={f.key} className="nx-computer__fact" data-wide={f.wide ? '' : undefined}>
            <dt>{f.label}</dt>
            <dd>{f.value}</dd>
          </div>
        ))}
      </dl>

      {isAdmin && s.backend === 'byoa' && detail && (
        <div className="nx-coding-detail__trust">
          <div className="nx-coding-detail__trust-text">
            <b>{t('coding.trustTitle')}</b>
            <span>{t('coding.trustHint')}</span>
            {trustErr && <p className="nx-field__error" role="alert">{trustErr}</p>}
          </div>
          <div className="nx-coding-detail__trust-ctrl">
            {trustBusy && <Spinner />}
            <Switch
              label={t('coding.trustTitle')}
              checked={detail.trusted}
              disabled={trustBusy}
              onChange={(next) => void toggleTrust(next)}
            />
          </div>
        </div>
      )}

      {s.recentOutput && (
        <div className="nx-coding-detail__section">
          <div className="nx-coding-detail__section-head">
            <span>{t('coding.recentOutput')}</span>
            <IconButton small label={copyOutput.done ? copyOutput.label : t('coding.copyOutput')} onClick={() => copyOutput.copy(s.recentOutput ?? '')}>
              {copyOutput.done === 'copied' ? <ICheck /> : <ICopy />}
            </IconButton>
          </div>
          <pre className="nx-coding-log nx-mono nx-scroll">{s.recentOutput}</pre>
        </div>
      )}

      {s.stderr && (
        <div className="nx-coding-detail__section">
          <div className="nx-coding-detail__section-head">
            <span className={s.standing === 'failed' ? 'nx-coding-detail__reason--bad' : undefined}>{t('coding.stderr')}</span>
            <IconButton small label={copyStderr.done ? copyStderr.label : t('coding.copyStderr')} onClick={() => copyStderr.copy(s.stderr ?? '')}>
              {copyStderr.done === 'copied' ? <ICheck /> : <ICopy />}
            </IconButton>
          </div>
          <pre className={`nx-coding-log nx-mono nx-scroll${s.standing === 'failed' ? ' nx-coding-log--err' : ''}`}>{s.stderr}</pre>
        </div>
      )}

      {shouldShowDetailSeparate(s.detail, s.recentOutput) && s.detail && (
        <div className="nx-coding-detail__section">
          <div className="nx-coding-detail__section-head">
            <span>{t('coding.latestOutput')}</span>
            <IconButton small label={copyDetail.label} onClick={() => copyDetail.copy(s.detail ?? '')}>
              {copyDetail.done === 'copied' ? <ICheck /> : <ICopy />}
            </IconButton>
          </div>
          <p className="nx-job__prompt">{s.detail}</p>
        </div>
      )}

      {detail && detail.requests.length > 0 && (
        <div className="nx-coding-detail__section">
          <div className="nx-coding-detail__section-head">
            <span>{t('coding.approvals')}</span>
            <span className="nx-mono">{detail.requests.length}</span>
          </div>
          <div className="nx-rows">
            {detail.requests.map((req: ApiCodingPublishRequest) => (
              <div key={req.id} className="nx-coding-req">
                <div className="nx-coding-req__main">
                  <b>{t(`coding.action.${req.action}`)}</b>
                  <span className="nx-coding-req__meta">
                    <span>{t(`coding.requestState.${req.state}`)}</span>
                    <span>·</span>
                    <span className="nx-mono">{req.headSha.slice(0, 8)}</span>
                  </span>
                </div>
                {req.messageId && (
                  <button
                    type="button"
                    className="nx-coding-req__jump"
                    onClick={() => onJumpMessage(req.messageId!)}
                  >
                    {t('coding.goToCard')}
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {error && <p className="nx-field__error" role="alert">{error}</p>}

      <ConfirmDialog
        open={confirmForceKill}
        title={t('coding.forceKillConfirmTitle')}
        body={t(s.stopRequested === 'graceful' ? 'coding.forceKillConfirmBodyAfterStop' : 'coding.forceKillConfirmBody')}
        action={t('coding.forceKillSession')}
        busyLabel={t('coding.forceKilling')}
        onClose={() => setConfirmForceKill(false)}
        onConfirm={forceKillSession}
      />

      <ConfirmDialog
        open={confirmCancelQueued}
        title={t('coding.cancelQueuedConfirmTitle')}
        body={t('coding.cancelQueuedConfirmBody')}
        action={t('coding.cancelQueued')}
        busyLabel={t('coding.cancellingQueued')}
        onClose={() => setConfirmCancelQueued(false)}
        onConfirm={cancelQueued}
      />

      <ConfirmDialog
        open={confirmCancel}
        title={t('coding.closeConfirmTitle')}
        body={t('coding.closeConfirmBody')}
        action={t('coding.closeSession')}
        busyLabel={t('coding.closing')}
        onClose={() => setConfirmCancel(false)}
        onConfirm={cancelSession}
      />
    </div>
  )
}

export function CodingTab({ c, phone }: { c: Conversation; phone: boolean }) {
  const t = useT()
  const route = useRoute()
  const openId = route.search.get(PARAM)
  const docked = usePanelDocked()
  const leaving = useRef(false)
  const agents = useParticipants(useShallow((s) => c.members
    .map((id) => s.byId[id])
    .filter((p): p is Participant => !!p && p.kind === 'agent' && !p.departedAt)))

  const [sessions, setSessions] = useState<CodingSession[] | null>(() => roomCache.get(c.id) ?? null)
  const [error, setError] = useState<string | null>(null)
  const seq = useRef(0)

  const reload = useCallback(async () => {
    const mine = ++seq.current
    try {
      const { sessions: next } = await api.listCodingSessions(c.id)
      if (mine !== seq.current) return
      roomCache.set(c.id, next)
      setSessions(next)
      setError(null)
    } catch (e) {
      if (mine !== seq.current) return
      setError(errorMessage(e))
    }
  }, [c.id])

  useEffect(() => {
    setSessions(roomCache.get(c.id) ?? null)
    setError(null)
    void reload()
    const off = ws.on((e) => {
      if (e.type === 'hello' || (e.type === 'coding.updated' && e.conversationId === c.id)) {
        if (!document.hidden) void reload()
      }
    })
    const onVisible = () => { if (!document.hidden) void reload() }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      off()
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [c.id, reload])

  const leaveFloating = useCallback(() => {
    if (phone) {
      if (leaving.current) return
      leaving.current = true
      const r = getRoute()
      if (r.search.has(ROOM_SHEET)) goBack(withRoute(r, { params: { [ROOM_SHEET]: null, [PARAM]: null } }))
      window.setTimeout(() => { leaving.current = false }, 400)
      return
    }
    if (!docked) setRoomPopup(false)
  }, [phone, docked])

  const quote = useCallback((s: CodingSession) => {
    const token = quoteSessionText(s, c)
    if (!token) return
    useApp.getState().updateComposerDraft(c.id, (cur) => ({
      ...cur,
      text: appendQuoteToDraft(cur.text, token),
    }))
    leaveFloating()
  }, [c, leaveFloating])

  const jumpMessage = useCallback((messageId: string) => {
    useApp.getState().jumpToMessage(messageId)
    leaveFloating()
  }, [leaveFloating])

  const groups = useMemo(() => groupCodingSessions(sessions ?? []), [sessions])

  if (openId) {
    const listed = sessions?.find((s) => s.id === openId)
    return (
      <div className="nx-coding-tab">
        <SessionDetail
          key={openId}
          sessionId={openId}
          listed={listed}
          room={c}
          phone={phone}
          onQuote={quote}
          onJumpMessage={jumpMessage}
          onChanged={() => void reload()}
        />
      </div>
    )
  }

  if (sessions === null) {
    if (error) {
      return (
        <div className="nx-empty" role="alert">
          <b>{t('coding.loadFailed')}</b>
          <span>{error}</span>
          <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={() => void reload()}>{t('common.tryAgain')}</button>
        </div>
      )
    }
    return <Waiting label={t('coding.loading')} />
  }

  if (groups.length === 0) {
    return (
      <div className="nx-empty">
        <b>{t('coding.empty')}</b>
        <span>{t('coding.emptyBody')}</span>
        <code className="nx-coding-empty__cmd nx-mono">cumora agent computer project add my-repo /path/to/repo</code>
      </div>
    )
  }

  const showAgent = agents.length > 1
  return (
    <div className="nx-coding-tab">
      {error && <p className="nx-field__error" role="alert">{error}</p>}
      <div className="nx-coding-list">
        {groups.map((g) => (
          <section key={g.standing} className="nx-coding-group" data-standing={g.standing}>
            <div className="nx-coding-group__head">
              <span className="nx-coding-group__head-title">
                <StandingGlyph standing={g.standing} />
                {t(`coding.standing.${g.standing}`)}
              </span>
              <span className="nx-mono">{g.sessions.length}</span>
            </div>
            <div className="nx-rows">
              {g.sessions.map((s) => (
                <SessionRow
                  key={s.id}
                  session={s}
                  showAgent={showAgent}
                  phone={phone}
                  onQuote={quoteSessionText(s, c) ? quote : null}
                />
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}
