import { useRef } from 'react'
import { useT } from '@/lib/i18n'
import type { CalendarEvent } from '@/types'
import { Dialog } from '../../ui/primitives'
import type { Prefill } from './draft'
import { EventForm } from './EventForm'

/** The event form in a dialog: edit `event`, or create one from `prefill`.
 *  Each opening starts from the event as it is now. */
export function EventDialog({ open, event, prefill, onClose, onDeleted }: {
  open: boolean
  event: CalendarEvent | null
  prefill?: Prefill
  onClose: () => void
  onDeleted?: () => void
}) {
  const t = useT()
  // The title stays while the dialog fades out after its caller cleared `event`.
  const editing = useRef(false)
  if (open) editing.current = event !== null
  return (
    <Dialog open={open} onClose={onClose} title={t(editing.current ? 'event.editEvent' : 'event.newEvent')}>
      {open && <EventForm event={event} prefill={prefill} onDone={onClose} onDeleted={onDeleted} />}
    </Dialog>
  )
}
