/**
 * The workspace menu: switch to another workspace, open its settings, invite
 * people to it, or create a new one. The rail's workspace button and
 * first-run onboarding open it.
 */
import { useState } from 'react'
import { useT } from '@/lib/i18n'
import { useAuth } from '@/stores/auth'
import { href, navigate } from './router'
import { roleKey } from './sections/me/parts'
import { CreateWorkspaceDialog, InviteDialog } from './sections/me/workspace'
import { ICheck } from './ui/icons'
import { Menu, useMenu } from './ui/primitives'

export function useWorkspaceMenu(onSettings: () => void) {
  const t = useT()
  const companies = useAuth((s) => s.companies)
  const activeId = useAuth((s) => s.activeCompanyId)
  const setActive = useAuth((s) => s.setActiveCompany)
  const active = companies.find((c) => c.id === activeId) ?? companies[0] ?? null
  const menu = useMenu()
  const [dialog, setDialog] = useState<'invite' | 'create' | null>(null)
  const admin = active !== null && (active.role === 'owner' || active.role === 'admin')
  const layer = (
    <>
      <Menu
        open={menu.open}
        anchor={menu.anchor}
        onClose={menu.close}
        entries={[
          { label: t('company.switchWorkspace') },
          ...companies.map((c) => ({
            key: c.id,
            label: c.name,
            detail: t(roleKey(c.role)),
            icon: c.id === active?.id ? <ICheck /> : undefined,
            onSelect: () => {
              if (c.id === active?.id) return
              navigate(href({ section: 'chats' }), { replace: true })
              setActive(c.id)
            },
          })),
          'sep',
          ...(admin && active ? [
            { key: 'settings', label: t('company.workspaceSettings'), onSelect: onSettings },
            { key: 'invite', label: t('company.invitePeople', { name: active.name }), onSelect: () => setDialog('invite') },
          ] : []),
          { key: 'create', label: t('company.createNew'), onSelect: () => setDialog('create') },
        ]}
      />
      {active && <InviteDialog company={active} open={dialog === 'invite'} onClose={() => setDialog(null)} />}
      <CreateWorkspaceDialog
        open={dialog === 'create'}
        onClose={() => setDialog(null)}
        onCreated={() => navigate(href({ section: 'chats' }), { replace: true })}
      />
    </>
  )
  return { active, open: menu.open, toggleFrom: menu.toggleFrom, layer }
}
