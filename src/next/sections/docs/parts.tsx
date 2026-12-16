import { memo, useCallback, useEffect, useRef, useState } from 'react'
import type { ApiDocument } from '@/api/client'
import { useLocale, useT } from '@/lib/i18n'
import { useAuth } from '@/stores/auth'
import { useDocuments } from '@/stores/documents'
import { useParticipants } from '@/stores/participants'
import { ConfirmDialog } from '../../chat/RoomDialogs'
import { listStamp } from '../../format'
import { useHold } from '../../hooks'
import { IconButton, Menu, useMenu, type MenuEntry } from '../../ui/primitives'
import { IDoc, IMore, ITrash } from '../../ui/icons'
import { errorText } from '../me/parts'
import './docs.css'

export interface ListLoad {
  status: 'loading' | 'ready' | 'error'
  error: string
  retry: () => void
}

/** Fetches the document list on mount and on a workspace switch; the list on screen stays while it refetches. */
export function useDocsLoad(): ListLoad {
  const epoch = useAuth((s) => s.contextEpoch)
  const [state, setState] = useState<{ status: ListLoad['status']; error: string }>({ status: 'loading', error: '' })
  const seq = useRef(0)
  const retry = useCallback(() => {
    const n = ++seq.current
    setState({ status: 'loading', error: '' })
    useDocuments.getState().reload().then(
      () => { if (seq.current === n) setState({ status: 'ready', error: '' }) },
      (e) => { if (seq.current === n) setState({ status: 'error', error: errorText(e) }) },
    )
  }, [])
  useEffect(retry, [retry, epoch])
  return { ...state, retry }
}

export function useAuthorName(id: string): string {
  const t = useT()
  const name = useParticipants((s) => s.byId[id]?.name)
  const me = useAuth((s) => s.user?.id)
  return name ?? (id === me ? t('common.you') : id)
}

/** The server lets the creator, an owner or an admin delete a document. */
function useCanDelete(createdBy: string): boolean {
  return useAuth((s) => {
    const role = s.companies.find((c) => c.id === s.activeCompanyId)?.role
    return s.user?.id === createdBy || role === 'owner' || role === 'admin'
  })
}

/** A document's menu: delete, or why the viewer may not. */
export function useDocMenu(doc: ApiDocument, onAsk: () => void): MenuEntry[] {
  const t = useT()
  const allowed = useCanDelete(doc.createdBy)
  const author = useAuthorName(doc.createdBy)
  return [
    { label: doc.title || t('docs.untitled') },
    { key: 'delete', label: t('docEdit.delete'), icon: <ITrash />, danger: allowed, disabled: !allowed, onSelect: onAsk },
    ...(allowed ? [] : [{ label: t('docEdit.deleteWhy', { name: author }) }]),
  ]
}

export function DeleteDocDialog({ doc, open, onClose, onDeleted }: {
  doc: ApiDocument
  open: boolean
  onClose: () => void
  onDeleted?: () => void
}) {
  const t = useT()
  return (
    <ConfirmDialog
      open={open}
      title={t('docEdit.deleteTitle', { title: doc.title || t('docs.untitled') })}
      body={t('docEdit.deleteBody')}
      action={t('docEdit.delete')}
      onClose={onClose}
      onConfirm={async () => {
        await useDocuments.getState().remove(doc.id)
        onDeleted?.()
      }}
    />
  )
}

/** A row in the document list and the phone's Library. Right-click, a long press or its ⋯ button opens its menu. */
export const DocRow = memo(function DocRow({ doc, to, active, onOpen }: {
  doc: ApiDocument
  to: string
  active: boolean
  onOpen: (e: React.MouseEvent<HTMLAnchorElement>) => void
}) {
  const t = useT()
  const locale = useLocale()
  const author = useAuthorName(doc.createdBy)
  const menu = useMenu()
  const hold = useHold((x, y) => menu.openAt({ x, y }))
  const [asking, setAsking] = useState(false)
  const entries = useDocMenu(doc, () => setAsking(true))
  return (
    <>
      <div className="nx-docs-row">
        <a href={to} onClick={onOpen} className="nx-room" aria-current={active ? 'page' : undefined} {...hold}>
          <span className="nx-room-glyph"><IDoc /></span>
          <span className="nx-room__main">
            <span className="nx-room__top">
              <span className="nx-room__title">{doc.title || t('docs.untitled')}</span>
              <span className="nx-room__time nx-mono">{listStamp(doc.updatedAt, locale)}</span>
            </span>
            <span className="nx-room__bottom">
              <span className="nx-room__preview">{author}</span>
            </span>
          </span>
        </a>
        <IconButton small label={t('docEdit.menu')} className="nx-docs-row__more" onClick={(e) => menu.toggleFrom(e.currentTarget, 'end')}>
          <IMore />
        </IconButton>
      </div>
      <Menu open={menu.open} anchor={menu.anchor} onClose={menu.close} entries={entries} />
      <DeleteDocDialog doc={doc} open={asking} onClose={() => setAsking(false)} />
    </>
  )
})
