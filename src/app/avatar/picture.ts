import type { Participant } from '@/types'
import { mascotOf, pictureOf } from '../../../shared/mascot'
import { moodOf } from './director'
import { mascotSvg } from './mascot'

/** What an avatar shows, as the URL of one picture, for a place that cannot
 *  play a mascot: the desktop app's notification window and a mention that is
 *  being typed. Null for someone who shows an initial. */
export const pictureUrlOf = (p: Participant): string | null =>
  pictureOf(p) ?? (p.avatarKind ? `data:image/svg+xml,${encodeURIComponent(mascotSvg(mascotOf(p), moodOf(p.id)))}` : null)
