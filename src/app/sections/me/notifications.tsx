/**
 * Notifications and sounds: push on this phone (with its diagnostics), the
 * events that notify the person, the Skype sounds of this device, and when a
 * question from an agent stops being red.
 */
import { useEffect, useState } from 'react'
import { getPushStatus, initPushNotifications, type PushStatus } from '@/lib/push'
import { useT, type MessageKey } from '@/lib/i18n'
import { useSoundStore } from '@/stores/sound'
import { OldAsksBlock } from './oldAsks'
import { Spinner } from '../../ui/primitives'
import { Advanced, Block, List, OffOnRow, PrefRow, PrefsGate, Row, Status, type Tone } from './parts'

const PERMISSION: Record<PushStatus['permission'], { tone: Tone; label: MessageKey }> = {
  granted: { tone: 'ok', label: 'me.push.perm.granted' },
  denied: { tone: 'bad', label: 'me.push.perm.denied' },
  prompt: { tone: 'wait', label: 'me.push.perm.prompt' },
  'prompt-with-rationale': { tone: 'wait', label: 'me.push.perm.prompt' },
  unknown: { tone: 'idle', label: 'me.push.perm.unknown' },
}

const STEP: Record<PushStatus['lastStep'], MessageKey> = {
  idle: 'me.push.step.idle',
  'load-plugin': 'me.push.step.loadPlugin',
  'request-permission': 'me.push.step.requestPermission',
  register: 'me.push.step.register',
  done: 'me.push.step.done',
}

/** Why push is or is not arriving on this phone, and a way to run it again. */
function PushDiagnostics() {
  const t = useT()
  const [status, setStatus] = useState<PushStatus>(getPushStatus)
  const [busy, setBusy] = useState(false)
  // lib/push keeps this in module state and emits nothing; a 1 s poll shows a
  // registration landing soon enough.
  useEffect(() => {
    const id = window.setInterval(() => setStatus(getPushStatus()), 1000)
    return () => window.clearInterval(id)
  }, [])
  const run = async (force: boolean) => {
    setBusy(true)
    try {
      await initPushNotifications({ force })
    } catch (e) {
      console.warn('[me] push registration failed', e)
    } finally {
      setBusy(false)
      setStatus(getPushStatus())
    }
  }
  const perm = PERMISSION[status.permission]
  return (
    <Advanced label={t('me.push.diagnostics')}>
      <List>
        <Row label={t('me.push.pref')} hint={t(status.prefEnabled ? 'me.push.prefOn' : 'me.push.prefOff')}>
          <Status tone={status.prefEnabled ? 'ok' : 'idle'}>{t(status.prefEnabled ? 'me.on' : 'me.off')}</Status>
        </Row>
        <Row label={t('me.push.permission')} hint={status.permission === 'denied' ? t('me.push.permDenied') : undefined}>
          <Status tone={perm.tone}>{t(perm.label)}</Status>
        </Row>
        <Row label={t('me.push.token')}>
          <span className="nx-me-value nx-mono">{status.tokenSuffix ? t('me.push.tokenOk', { suffix: status.tokenSuffix }) : t('me.push.tokenNone')}</span>
        </Row>
        <Row label={t('me.push.step')} hint={t(STEP[status.lastStep])} />
        {status.lastError && (
          <Row label={t('me.push.lastError')} hint={status.lastError}>
            <Status tone="bad">{t('me.push.failed')}</Status>
          </Row>
        )}
        <Row label={t('me.push.fix')} hint={t('me.push.fixHint')}>
          <span className="nx-me-acts">
            <button type="button" className="nx-me-btn" disabled={busy} onClick={() => void run(false)}>
              {busy && <Spinner />}
              {t('me.push.reregister')}
            </button>
            <button type="button" className="nx-me-btn nx-me-btn--text nx-me-btn--danger" disabled={busy} onClick={() => void run(true)}>
              {t('me.push.force')}
            </button>
          </span>
        </Row>
      </List>
    </Advanced>
  )
}

export function NotificationsPage() {
  const t = useT()
  const muted = useSoundStore((s) => s.muted)
  const setMuted = useSoundStore((s) => s.setMuted)
  const native = getPushStatus().supported
  return (
    <>
      <PrefsGate />
      {native && (
        <Block title={t('me.push.title')}>
          <List>
            <PrefRow k="notify.push" def label={t('me.push.toggle')} hint={t('me.push.toggleHint')} />
          </List>
          <PushDiagnostics />
        </Block>
      )}
      <Block title={t('me.notify.title')}>
        <List>
          <PrefRow k="notify.group_pulled" def label={t('me.notify.groupPulled')} />
          <PrefRow k="notify.whisper_mention" def label={t('me.notify.whisperMention')} />
          <PrefRow k="notify.convene_called" def label={t('me.notify.conveneCalled')} />
          <PrefRow k="notify.daily_summary" def={false} label={t('me.notify.dailySummary')} hint={t('me.notify.dailySummaryHint')} />
        </List>
      </Block>
      <Block title={t('me.sounds.title')}>
        <List>
          <OffOnRow label={t('me.sounds.skype')} hint={t('me.sounds.skypeHint')} on={!muted} onChange={(on) => setMuted(!on)} />
        </List>
      </Block>
      <OldAsksBlock />
    </>
  )
}
