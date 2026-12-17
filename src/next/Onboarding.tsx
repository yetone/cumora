/**
 * First-run onboarding. A free workspace's agents run on the person's own
 * machine, so App.tsx shows this until a computer pairs and leaves it by
 * itself when one does. The header row holds the viewer's avatar (workspace
 * settings, sign out), the workspace menu and Invite people; the body is
 * Settings' pairing parts in Settings' grouped rows.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { api } from '@/api/client'
import { useT } from '@/lib/i18n'
import { useIsMobile } from '@/lib/utils'
import { useAuth } from '@/stores/auth'
import { useComputers } from '@/stores/computers'
import { usePairingCodes } from '@/stores/pairing-codes'
import { AppMark, EntryAvatar } from './auth/Card'
import { useRoute } from './router'
import { PairingCode, PairOptions } from './sections/me/computers'
import { Block, ErrorLine, errorText, List, Row, ScrollParentProvider } from './sections/me/parts'
import { InviteDialog, WorkspacePage } from './sections/me/workspace'
import { ownTitleBar, TitleStrip } from './TitleStrip'
import { IChevronDown, ISettings, IUsers } from './ui/icons'
import { Dialog, IconButton, Spinner, TooltipLayer } from './ui/primitives'
import { useWorkspaceMenu } from './WorkspaceMenu'

/** Words in [brackets] are names to type (commands, engines): set in mono. */
function marked(text: string): ReactNode {
  return text.split(/\[([^\]]+)\]/).map((part, i) => (i % 2 ? <span key={i} className="nx-mono">{part}</span> : part))
}

export function Onboarding() {
  const t = useT()
  const phone = useIsMobile()
  const company = useAuth((s) => s.companies.find((c) => c.id === s.activeCompanyId) ?? null)
  const admin = company?.role === 'owner' || company?.role === 'admin'
  const [dialog, setDialog] = useState<'settings' | 'invite' | null>(null)
  const workspace = useWorkspaceMenu(() => setDialog('settings'))
  const close = () => setDialog(null)
  useEffect(() => { void useComputers.getState().refresh() }, [])

  return (
    <TooltipLayer>
      <main className="nx-entry">
        {ownTitleBar && <TitleStrip />}
        <header className="nx-entry__head">
          <EntryAvatar items={[{ key: 'settings', label: t('company.workspaceSettings'), icon: <ISettings />, onSelect: () => setDialog('settings') }]} />
          <button
            type="button"
            className="nx-onboard__ws"
            aria-label={t('nav.workspace')}
            aria-haspopup="menu"
            aria-expanded={workspace.open}
            onClick={(e) => workspace.toggleFrom(e.currentTarget)}
          >
            <span className="nx-onboard__tile" aria-hidden>{(company?.name ?? '·').slice(0, 1).toUpperCase()}</span>
            <span className="nx-onboard__name">{company?.name}</span>
            <IChevronDown />
          </button>
          {workspace.layer}
          <span className="nx-onboard__grow" />
          {admin && (phone
            ? <IconButton label={t('onboard.invite')} onClick={() => setDialog('invite')}><IUsers /></IconButton>
            : <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={() => setDialog('invite')}><IUsers />{t('onboard.invite')}</button>)}
        </header>
        <div className="nx-onboard__scroll nx-scroll">
          <div className="nx-onboard__col">
            <div className="nx-onboard__intro">
              {!phone && <AppMark />}
              <div>
                <h1>{t('onboard.title')}</h1>
                <p>{marked(t('onboard.body'))}</p>
              </div>
            </div>
            {company && <AddComputer companyId={company.id} phone={phone} />}
            {company?.role === 'owner' && <PairingCode />}
            {admin && (
              <Block title={t('onboard.whileTitle')}>
                <List>
                  <Row find={false} lead={<span className="nx-me-tile"><IUsers /></span>} label={t('onboard.inviteLabel')} hint={t('onboard.inviteHint')}>
                    <span className="nx-me-acts">
                      <button type="button" className="nx-me-btn nx-me-btn--primary" onClick={() => setDialog('invite')}>{t('onboard.invite')}</button>
                    </span>
                  </Row>
                </List>
              </Block>
            )}
          </div>
        </div>
        <Dialog open={dialog === 'settings'} onClose={close} title={t('company.workspaceSettings')}>
          <WorkspaceSettings />
        </Dialog>
        {company && <InviteDialog company={company} open={dialog === 'invite'} onClose={close} />}
      </main>
    </TooltipLayer>
  )
}

/** The code is fetched only when asked for, and lives in the shared store, so
 *  a rotation in the owner's block below replaces the command in place. */
function AddComputer({ companyId, phone }: { companyId: string; phone: boolean }) {
  const t = useT()
  const code = usePairingCodes((s) => (s.companyId === companyId ? s.code : null))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const alive = useRef(true)
  // The code is a secret: it leaves memory with the screen.
  useEffect(() => () => {
    alive.current = false
    usePairingCodes.getState().clear()
  }, [])
  const fetchCode = async () => {
    setBusy(true)
    setError(null)
    const version = usePairingCodes.getState().beginRequest(companyId)
    try {
      const result = await api.requestPairingCode()
      usePairingCodes.getState().setCodeIfCurrent(companyId, version, result.code)
    } catch (e) {
      if (alive.current) setError(errorText(e))
    } finally {
      if (alive.current) setBusy(false)
    }
  }
  return (
    <Block title={t('me.computers.add')}>
      {code ? (
        <>
          <p className="nx-me-text">{t('me.pair.hint')}</p>
          <PairOptions code={code} />
          <p className="nx-me-note">{t('me.pair.codeNote')}</p>
          {phone && <p className="nx-me-note">{t('onboard.phoneHint')}</p>}
          <p className="nx-onboard__wait" role="status"><i className="nx-onboard__pulse" aria-hidden />{t('onboard.waiting')}</p>
        </>
      ) : (
        <List>
          <Row find={false} label={t('onboard.addLabel')} hint={<span>{marked(t('onboard.addHint'))}</span>}>
            <span className="nx-me-acts">
              <button type="button" className="nx-me-btn nx-me-btn--primary" disabled={busy} aria-busy={busy || undefined} onClick={() => void fetchCode()}>
                {busy && <Spinner />}
                {t(busy ? 'me.generating' : 'me.computers.add')}
              </button>
            </span>
          </Row>
          {error && <ErrorLine message={error} />}
        </List>
      )}
    </Block>
  )
}

/** Settings' workspace group, in a dialog: its long lists scroll with the dialog. */
function WorkspaceSettings() {
  const route = useRoute()
  const [scroller, setScroller] = useState<HTMLElement | null>(null)
  const ref = useCallback((el: HTMLDivElement | null) => setScroller(el?.closest<HTMLElement>('.nx-dialog__body') ?? null), [])
  return (
    <div ref={ref} className="nx-onboard__settings">
      <ScrollParentProvider value={scroller}>
        <WorkspacePage route={route} />
      </ScrollParentProvider>
    </div>
  )
}
