/** The waiting and missing states an item in the panel shows. */
import { useT } from '@/lib/i18n'
import { popPeek } from '../router'
import { Spinner } from '../ui/primitives'

export function Waiting({ label }: { label: string }) {
  return <div className="nx-center" aria-busy="true"><Spinner large label={label} /></div>
}

export function ComingSoon() {
  const t = useT()
  return <div className="nx-empty"><b>{t('panel.comingSoon')}</b></div>
}

/** An item that is gone, or that the viewer may not open; Close drops its level. */
export function Gone({ title }: { title: string }) {
  const t = useT()
  return (
    <div className="nx-empty nx-stack__gone" role="alert">
      <b>{title}</b>
      <span>{t('panel.goneBody')}</span>
      <button type="button" className="nx-btn nx-btn--outline nx-btn--sm" onClick={popPeek}>{t('common.close')}</button>
    </div>
  )
}
