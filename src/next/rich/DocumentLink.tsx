import { useT } from '@/lib/i18n'
import { useEffect } from 'react'
import { useApp } from '@/stores/app'
import { useDocuments } from '@/stores/documents'
import { href, navigate } from '../router'
import { useResolvedDocumentId } from '@/lib/useArtifactId'
import { IFile } from '../ui/icons'

export function DocumentLink({ id: rawId }: { id: string }) {
  const t = useT()
  // Resolve a git-style short id (e.g. `doc_ab12`) to the full document id.
  const id = useResolvedDocumentId(rawId)
  const view = useApp((s) => s.view)
  const openDocumentPeek = useApp((s) => s.openDocumentPeek)
  const loaded = useDocuments((s) => s.loaded)
  const loadDocuments = useDocuments((s) => s.load)
  const doc = useDocuments((s) => s.list.find((d) => d.id === id))
  const label = doc?.title?.trim() || id

  useEffect(() => {
    if (!loaded) void loadDocuments()
  }, [loadDocuments, loaded])

  return (
    <a
      href={`#documents/${id}`}
      onClick={(e) => {
        e.preventDefault()
        e.stopPropagation()
        if (view === 'conversations') openDocumentPeek(id)
        else navigate(href({ section: 'docs', id }))
      }}
      className="nx-artlink"
      title={t('msgview.openDocument', { title: id })}
      aria-label={t('msgview.openDocument', { title: label })}
    >
      <IFile aria-hidden />
      <span>{label}</span>
    </a>
  )
}
