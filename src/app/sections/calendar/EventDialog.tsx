import { useT } from '@/lib/i18n'
import { Dialog } from '../../ui/primitives'
import type { Prefill } from './draft'
import { EventForm } from './EventForm'

/** The form for a new event in a dialog, started from `prefill`. */
export function EventDialog({ open, prefill, onClose }: { open: boolean; prefill?: Prefill; onClose: () => void }) {
  const t = useT()
  return (
    <Dialog open={open} onClose={onClose} title={t('event.newEvent')}>
      {open && <EventForm prefill={prefill} onDone={onClose} />}
    </Dialog>
  )
}
