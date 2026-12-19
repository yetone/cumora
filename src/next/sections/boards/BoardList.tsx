import { memo, useState } from 'react'
import { useBoards } from '@/stores/boards'
import { useParticipants } from '@/stores/participants'
import { useLocale, useT } from '@/lib/i18n'
import { ResizeHandle } from '@/components/ResizeHandle'
import type { BoardSummary } from '@/types'
import { ConfirmDialog } from '../../chat/RoomDialogs'
import { listStamp } from '../../format'
import { useHold, type ListLoad } from '../../hooks'
import { MeAvatar } from '../../MeAvatar'
import { getRoute, href, linkClick, navigate } from '../../router'
import { IconButton, Menu, Spinner, useMenu } from '../../ui/primitives'
import { IBoard, IPanelLeft, IPencil, IPlus, ITrash } from '../../ui/icons'
import { InlineEdit } from './parts'

export const BoardRow = memo(function BoardRow({ b, active }: { b: BoardSummary; active: boolean }) {
  const t = useT()
  const locale = useLocale()
  const author = useParticipants((s) => s.byId[b.createdBy]?.name)
  const menu = useMenu()
  const hold = useHold((x, y) => menu.openAt({ x, y }))
  const [renaming, setRenaming] = useState(false)
  const [asking, setAsking] = useState(false)

  return (
    <>
      {renaming ? (
        <InlineEdit
          className="nx-boards-list__edit"
          initial={b.title}
          label={t('boards.rename')}
          placeholder={t('boards.namePlaceholder')}
          onSave={(v) => useBoards.getState().updateBoard(b.id, { title: v })}
          onDone={() => setRenaming(false)}
        />
      ) : (
        <a
          href={href({ section: 'boards', id: b.id })}
          onClick={(e) => linkClick(e, { replace: active })}
          className="nx-room"
          aria-current={active ? 'page' : undefined}
          {...hold}
        >
          <span className="nx-room-glyph"><IBoard /></span>
          <span className="nx-room__main">
            <span className="nx-room__top">
              <span className="nx-room__title">{b.title}</span>
              <span className="nx-room__time nx-mono">{listStamp(b.updatedAt, locale)}</span>
            </span>
            <span className="nx-room__bottom">
              <span className="nx-room__preview">{b.description || (author ? t('boards.by', { name: author }) : '')}</span>
            </span>
          </span>
        </a>
      )}
      <Menu
        open={menu.open}
        anchor={menu.anchor}
        onClose={menu.close}
        entries={[
          { label: b.title },
          { key: 'rename', label: t('boards.rename'), icon: <IPencil />, onSelect: () => setRenaming(true) },
          'sep',
          { key: 'delete', label: t('boards.deleteBoard'), icon: <ITrash />, danger: true, onSelect: () => setAsking(true) },
        ]}
      />
      <ConfirmDialog
        open={asking}
        title={t('boards.deleteBoardConfirm', { title: b.title })}
        body={t('boards.deleteBoardBody')}
        action={t('boards.deleteBoard')}
        onClose={() => setAsking(false)}
        onConfirm={async () => {
          await useBoards.getState().deleteBoard(b.id)
          if (active) navigate(href({ section: 'boards' }), { replace: true })
        }}
      />
    </>
  )
})

export function BoardList({ activeId, load, creating, setCreating, onResizeStart, onHide }: {
  activeId: string | null
  load: ListLoad
  creating: boolean
  setCreating: (v: boolean) => void
  onResizeStart: (e: React.MouseEvent) => void
  onHide?: () => void
}) {
  const t = useT()
  const list = useBoards((s) => s.list)

  let body: JSX.Element | null
  if (list.length === 0 && load.status === 'loading') {
    body = (
      <div className="nx-rooms" aria-busy="true">
        {Array.from({ length: 5 }, (_, i) => (
          <div key={i} className="nx-room nx-room--skel">
            <span className="nx-skel nx-room-glyph" />
            <span className="nx-room__main">
              <span className="nx-skel" style={{ width: '55%', height: 12 }} />
              <span className="nx-skel" style={{ width: '80%', height: 10 }} />
            </span>
          </div>
        ))}
      </div>
    )
  } else if (list.length === 0 && load.status === 'error') {
    body = (
      <div className="nx-empty" role="alert">
        <b>{t('boards.loadFailed')}</b>
        {load.error}
        <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={load.retry}>{t('boards.retry')}</button>
      </div>
    )
  } else {
    body = (
      <div className="nx-rooms">
        {load.status === 'error' && (
          <p className="nx-boards-error nx-boards-list__note" role="alert">
            {t('boards.loadFailed')}
            <button type="button" className="nx-btn nx-btn--sm" onClick={load.retry}>{t('boards.retry')}</button>
          </p>
        )}
        {list.map((b) => <BoardRow key={b.id} b={b} active={b.id === activeId} />)}
      </div>
    )
  }

  return (
    <aside className="nx-sidebar nx-boards-list" aria-label={t('nav.boards')}>
      <ResizeHandle onMouseDown={onResizeStart} />
      <header className="nx-sidebar__head">
        <MeAvatar phone={false} />
        {load.status === 'loading' && list.length > 0 && <Spinner label={t('boards.refreshing')} />}
        {onHide && <IconButton label={t('boards.hideList')} tipPlace="below" onClick={onHide}><IPanelLeft /></IconButton>}
        <IconButton label={t('boards.new')} tipPlace="below" ring onClick={() => setCreating(true)}>
          <IPlus />
        </IconButton>
      </header>
      <div className="nx-boards-list__scroll nx-scroll">
        {creating && (
          <InlineEdit
            className="nx-boards-list__edit"
            label={t('boards.new')}
            placeholder={t('boards.namePlaceholder')}
            onSave={async (title) => {
              const id = await useBoards.getState().createBoard(title)
              if (getRoute().section === 'boards') navigate(href({ section: 'boards', id }))
            }}
            onDone={() => setCreating(false)}
          />
        )}
        {body}
      </div>
    </aside>
  )
}
