import { useEffect, useRef } from 'react'
import { useDocuments } from '@/stores/documents'
import { DocumentEditor } from '@/components/DocumentEditor'
import { useAuth } from '@/stores/auth'
import { useParticipants } from '@/stores/participants'
import { useT } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { IPlus } from '@/components/icons'
import { MeAvatar } from '@/next/MeAvatar'
import { href, navigate, useRoute } from '@/next/router'

export function DocumentsView() {
  const t = useT()
  const route = useRoute()
  const docsRoute = route.section === 'docs'
  const docId = docsRoute ? route.id : null
  const list = useDocuments((s) => s.list)
  const loaded = useDocuments((s) => s.loaded)
  const load = useDocuments((s) => s.load)
  const create = useDocuments((s) => s.create)
  const byId = useParticipants((s) => s.byId)
  const me = useAuth((s) => s.user)
  const known = list.some((d) => d.id === docId)
  const lastShown = useRef<string | null>(null)

  useEffect(() => { void load() }, [load])

  useEffect(() => {
    if (!docsRoute || !loaded) return
    if (known) {
      lastShown.current = docId
      return
    }
    const neverListed = docId !== null && lastShown.current !== docId
    if (neverListed) return
    navigate(href({ section: 'docs', id: list[0]?.id ?? null }), { replace: true })
  }, [docsRoute, loaded, known, docId, list])

  const handleCreate = async () => {
    try {
      const d = await create({ title: t('docs.untitled') })
      navigate(href({ section: 'docs', id: d.id }))
    } catch (e) {
      console.warn('[docs] create failed', e)
    }
  }

  return (
    <div className="grid h-full overflow-hidden" style={{ gridTemplateColumns: '280px 1fr' }}>
      <aside className="border-r border-ink-100 bg-cloud flex flex-col min-h-0" aria-label={t('nav.docs')}>
        <header className="px-4 h-14 flex items-center justify-between border-b border-ink-100">
          <MeAvatar phone={false} />
          <button
            type="button"
            onClick={handleCreate}
            className="w-7 h-7 rounded-lg grid place-items-center text-skype-deep hover:bg-skype/10 transition-colors"
            title={t('docs.newDocument')}
            aria-label={t('docs.newDocument')}
          >
            <IPlus className="w-4 h-4" />
          </button>
        </header>
        <div className="flex-1 overflow-y-auto py-2">
          {!loaded && (
            <div className="px-4 py-6 text-xs text-ink-500">{t('common.loading')}</div>
          )}
          {loaded && list.length === 0 && (
            <div className="px-4 py-6 text-xs text-ink-500">
              {t('docs.empty')}
            </div>
          )}
          {list.map((d) => {
            const author = byId[d.createdBy]
            const authorName = author?.name ?? (d.createdBy === me?.id ? t('common.you') : d.createdBy)
            const active = d.id === docId
            return (
              <button
                key={d.id}
                type="button"
                onClick={() => navigate(href({ section: 'docs', id: d.id }))}
                className={cn(
                  'w-full text-left px-4 py-2.5 transition-colors block',
                  active
                    ? 'bg-skype/10 text-skype-deep'
                    : 'hover:bg-sky2-50 text-ink-700',
                )}
              >
                <div className="text-sm font-medium truncate">{d.title || t('docs.untitled')}</div>
                <div className="text-[11px] text-ink-500 mt-0.5">
                  {authorName} · {timeAgo(d.updatedAt, t)}
                </div>
              </button>
            )
          })}
        </div>
      </aside>
      <main className="min-h-0 overflow-hidden bg-cloud">
        {docId ? (
          loaded && <DocumentEditor documentId={docId} />
        ) : (
          <div className="h-full grid place-items-center text-ink-500 text-sm">
            {list.length === 0
              ? t('docs.emptyCta')
              : t('docs.pickFromList')}
          </div>
        )}
      </main>
    </div>
  )
}

function timeAgo(iso: string, t: ReturnType<typeof useT>): string {
  const then = new Date(iso).getTime()
  const ms = Date.now() - then
  if (ms < 60_000) return t('docs.justNow')
  if (ms < 3600_000) return t('docs.minutesAgo', { n: Math.floor(ms / 60_000) })
  if (ms < 86_400_000) return t('docs.hoursAgo', { n: Math.floor(ms / 3_600_000) })
  return new Date(iso).toLocaleDateString()
}
