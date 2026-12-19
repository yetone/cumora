/**
 * Files = the photos and files sent in this room, newest first (`GET
 * /conversations/:id/files`, a page of messages at a time). Chips keep All,
 * Photos or Files; in All, photos sent one after another share rows of three
 * between the file rows. Every item goes to its message in the room: a phone
 * closes the sheet first, and below 1280px the floating panel closes so it
 * does not cover the message.
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Virtuoso } from 'react-virtuoso'
import { api, type ApiRoomFiles, type RoomFileKind } from '@/api/client'
import { useLocale, useT } from '@/lib/i18n'
import { useApp } from '@/stores/app'
import { useMessages } from '@/stores/messages'
import { useParticipants } from '@/stores/participants'
import type { Conversation, Message } from '@/types'
import type { AttachmentDescriptor } from '../../../shared/attachments'
import { bytes, relative } from '../format'
import { useListLoad } from '../hooks'
import { ROOM_SHEET, getRoute, goBack, withRoute } from '../router'
import { Spinner } from '../ui/primitives'
import { IFile } from '../ui/icons'
import { setRoomPopup, usePanelDocked } from './layout'

const PAGE = 40
const KINDS: readonly RoomFileKind[] = ['all', 'photos', 'files']

interface Entry { file: AttachmentDescriptor; row: ApiRoomFiles }
type Line =
  | { kind: 'photos'; key: string; items: Entry[] }
  | { kind: 'file'; key: string; item: Entry }
/** `kind` is the chip the rows were loaded for; null until the first page lands. */
interface List { kind: RoomFileKind | null; rows: ApiRoomFiles[]; more: boolean }
const UNLOADED: List = { kind: null, rows: [], more: false }

const isPhoto = (f: AttachmentDescriptor): boolean => f.kind === 'img' && !!f.url

function linesOf(rows: readonly ApiRoomFiles[]): Line[] {
  const out: Line[] = []
  for (const row of rows) {
    row.files.forEach((file, i) => {
      const key = `${row.messageId}:${i}`
      const last = out[out.length - 1]
      if (!isPhoto(file)) out.push({ kind: 'file', key, item: { file, row } })
      else if (last?.kind === 'photos' && last.items.length < 3) last.items.push({ file, row })
      else out.push({ kind: 'photos', key, items: [{ file, row }] })
    })
  }
  return out
}

/** The first page again, over what is held: a page shorter than PAGE is the
 *  whole list; otherwise the older pages below it stay. */
function withFirstPage(prev: List, kind: RoomFileKind, page: ApiRoomFiles[]): List {
  if (page.length < PAGE) return { kind, rows: page, more: false }
  const floor = page[page.length - 1].sequence
  const older = prev.rows.filter((r) => r.sequence < floor)
  return { kind, rows: [...page, ...older], more: older.length > 0 ? prev.more : true }
}

/** The newest message in the loaded room that carries a file. */
function newestFileMessage(list: readonly Message[] | undefined): string | null {
  if (!list) return null
  for (let i = list.length - 1; i >= 0; i--) {
    const m = list[i]
    if (m.attachments?.length || m.email?.attachments?.length) return m.id
  }
  return null
}

function useSender(row: ApiRoomFiles): string {
  const name = useParticipants((s) => s.byId[row.authorId]?.name)
  return name ?? row.from?.replace(/\s*<[^>]*>$/, '') ?? ''
}

function Photo({ e, onJump }: { e: Entry; onJump: (id: string) => void }) {
  const t = useT()
  return (
    <button type="button" className="nx-files__photo" title={e.file.name} aria-label={t('files.open', { name: e.file.name })} onClick={() => onJump(e.row.messageId)}>
      <img src={e.file.url} alt="" loading="lazy" decoding="async" draggable={false} />
    </button>
  )
}

function FileRow({ e, onJump }: { e: Entry; onJump: (id: string) => void }) {
  const locale = useLocale()
  const who = useSender(e.row)
  const meta = [who, relative(new Date(e.row.createdAt), locale), e.file.size ? bytes(e.file.size) : null].filter(Boolean).join(' · ')
  return (
    <button type="button" className="nx-person nx-files__file" onClick={() => onJump(e.row.messageId)}>
      <span className="nx-files__icon"><IFile /></span>
      <span className="nx-person__text">
        <b>{e.file.name}</b>
        <span>{meta}</span>
      </span>
    </button>
  )
}

const LineView = memo(function LineView({ line, onJump }: { line: Line; onJump: (id: string) => void }) {
  return line.kind === 'file'
    ? <div className="nx-files__line"><FileRow e={line.item} onJump={onJump} /></div>
    : <div className="nx-files__line nx-files__photos">{line.items.map((e, i) => <Photo key={i} e={e} onJump={onJump} />)}</div>
})

function Failed({ onRetry }: { onRetry: () => void }) {
  const t = useT()
  return (
    <div className="nx-empty" role="alert">
      <b>{t('files.loadFailed')}</b>
      <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={onRetry}>{t('common.tryAgain')}</button>
    </div>
  )
}

interface Older { state: 'idle' | 'loading' | 'error'; retry: () => void }

function Footer({ context }: { context: Older }) {
  const t = useT()
  if (context.state === 'loading') return <div className="nx-center nx-files__more" aria-busy="true"><Spinner label={t('files.loading')} /></div>
  return context.state === 'error' ? <Failed onRetry={context.retry} /> : null
}
const LIST_PARTS = { Footer }

export function FilesTab({ c, phone }: { c: Conversation; phone: boolean }) {
  const t = useT()
  const [kind, setKind] = useState<RoomFileKind>('all')
  const [list, setList] = useState<List>(UNLOADED)
  const [older, setOlder] = useState<Older['state']>('idle')
  // A reply for a kind no longer shown is dropped.
  const shown = useRef(kind)

  const load = useCallback(async () => {
    const page = await api.getRoomFiles(c.id, { kind, limit: PAGE })
    if (shown.current === kind) setList((prev) => withFirstPage(prev, kind, page))
  }, [c.id, kind])
  const first = useListLoad(load)

  const loadOlder = useCallback(() => {
    const last = list.rows[list.rows.length - 1]
    if (!list.more || !last || older === 'loading') return
    setOlder('loading')
    api.getRoomFiles(c.id, { kind, before: last.sequence, limit: PAGE }).then(
      (page) => {
        if (shown.current !== kind) return
        setList((prev) => {
          const floor = prev.rows[prev.rows.length - 1]?.sequence ?? last.sequence
          return { kind, rows: [...prev.rows, ...page.filter((r) => r.sequence < floor)], more: page.length === PAGE }
        })
        setOlder('idle')
      },
      () => { if (shown.current === kind) setOlder('error') },
    )
  }, [c.id, kind, list, older])

  // A file that arrives in the room reloads the first page.
  const newest = useMessages((s) => newestFileMessage(s.byConvo[c.id]))
  const seen = useRef(newest)
  const { retry } = first
  useEffect(() => {
    if (newest === seen.current) return
    seen.current = newest
    retry()
  }, [newest, retry])

  const pick = (k: RoomFileKind) => {
    if (k === kind) return
    shown.current = k
    setKind(k)
    setList(UNLOADED)
    setOlder('idle')
  }

  const docked = usePanelDocked()
  // A second tap before the sheet closes would take Back past the room.
  const leaving = useRef(false)
  const jump = useCallback((messageId: string) => {
    if (phone) {
      if (leaving.current) return
      leaving.current = true
      useApp.getState().jumpToMessage(messageId)
      const r = getRoute()
      if (r.search.has(ROOM_SHEET)) goBack(withRoute(r, { params: { [ROOM_SHEET]: null } }))
      return
    }
    useApp.getState().jumpToMessage(messageId)
    if (!docked) setRoomPopup(false)
  }, [phone, docked])

  const [scroller, setScroller] = useState<HTMLElement | null>(null)
  const root = useCallback((el: HTMLDivElement | null) => {
    setScroller(el?.closest<HTMLElement>('.nx-panel__scroll, .nx-dialog__body') ?? null)
  }, [])
  const lines = useMemo(() => linesOf(list.rows), [list.rows])
  const loaded = list.kind === kind
  const empty = list.rows.length === 0

  return (
    <div className="nx-files" ref={root}>
      <div className="nx-files__chips" role="group" aria-label={t('files.show')}>
        {KINDS.map((k) => (
          <button key={k} type="button" className="nx-files__chip" aria-pressed={kind === k} onClick={() => pick(k)}>{t(`files.${k}`)}</button>
        ))}
      </div>
      {first.status === 'error' && <Failed onRetry={retry} />}
      {!loaded && first.status !== 'error' && <div className="nx-center nx-files__wait" aria-busy="true"><Spinner label={t('files.loading')} /></div>}
      {loaded && empty && (
        <div className="nx-empty">
          <b>{t(`files.empty.${kind}`)}</b>
          <span>{t('files.emptyBody')}</span>
        </div>
      )}
      {!empty && scroller && (
        <Virtuoso
          customScrollParent={scroller}
          data={lines}
          computeItemKey={(_, line) => line.key}
          itemContent={(_, line) => <LineView line={line} onJump={jump} />}
          endReached={loadOlder}
          context={{ state: older, retry: loadOlder }}
          components={LIST_PARTS}
        />
      )}
    </div>
  )
}
