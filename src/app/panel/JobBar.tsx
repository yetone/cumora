/**
 * The bar of something opened in place of the Routines list: a job, or one
 * event of it. Back clears `param`, the route key that opened it, so the view
 * under it returns; `children` are its actions. A phone's room sheet closes
 * with a single step back, so there a view replaces its history entry instead
 * of pushing one, and Back replaces it again.
 */
import type { ReactNode } from 'react'
import { getRoute, goBack, navigate, withRoute } from '../router'
import { IconButton } from '../ui/primitives'
import { IChevronLeft } from '../ui/icons'

export function closeJob(param: string, phone: boolean): void {
  const to = withRoute(getRoute(), { params: { [param]: null } })
  if (phone) navigate(to, { replace: true })
  else goBack(to)
}

export function JobBar({ param, phone, label, title, children }: { param: string; phone: boolean; label: string; title?: ReactNode; children?: ReactNode }) {
  return (
    <div className="nx-job__bar">
      <IconButton small label={label} onClick={() => closeJob(param, phone)}>
        <IChevronLeft />
      </IconButton>
      {title !== undefined && <h3>{title}</h3>}
      {children}
    </div>
  )
}
