/**
 * An agent's settings, in a dialog over the screen it opened from. Escape, the
 * close button and a click beside it close it at once, or make the editor ask
 * first when edits are unsaved.
 */
import { useCallback, useEffect, useRef } from 'react'
import { create } from 'zustand'
import { useT } from '@/lib/i18n'
import { useParticipants } from '@/stores/participants'
import { useAdmin } from '../../hooks'
import { useRoute } from '../../router'
import { Dialog } from '../../ui/primitives'
import { AgentEditor } from './Editor'
import { canEditAgent, type LeaveGuard } from './model'
import { refreshRoster } from './shared'

/** `visit` is new every time the dialog opens, so an editor still fading out
 *  never comes back with the edits it was told to discard. */
const useAgentSettings = create<{ id: string | null; visit: number }>(() => ({ id: null, visit: 0 }))
const close = () => useAgentSettings.setState({ id: null })

export function openAgentSettings(id: string): void {
  useAgentSettings.setState((s) => ({ id, visit: s.visit + 1 }))
}

/** Mounted once, in AppShell. */
export function AgentSettingsDialog() {
  const t = useT()
  const admin = useAdmin()
  const { id, visit } = useAgentSettings()
  const agent = useParticipants((s) => (id ? s.byId[id] : undefined))
  const open = agent !== undefined && canEditAgent(agent, admin)
  const guard = useRef<LeaveGuard | null>(null)
  const tryClose = useCallback(() => {
    if (guard.current) guard.current(close)
    else close()
  }, [])
  // It is not in the URL, so the browser's Back leaves the screen under it, and it goes along.
  const route = useRoute()
  useEffect(tryClose, [route])
  // Someone else fired the agent, or the workspace changed.
  useEffect(() => { if (id && !open) close() }, [id, open])
  const finish = async () => {
    await refreshRoster()
    // The roster can close this dialog first, and another agent's may be open by now.
    if (useAgentSettings.getState().visit === visit) close()
  }
  return (
    <Dialog open={open} onClose={tryClose} title={t('panel.personSettings', { name: agent?.name ?? '' })}>
      {agent && <AgentEditor key={visit} agent={agent} onCancel={close} onSaved={finish} onOffboarded={finish} guard={guard} />}
    </Dialog>
  )
}
