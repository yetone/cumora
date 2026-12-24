import { avatarImgFailed } from '@/lib/avatarCache'
import type { Participant } from '@/types'
import { mascotOf, pictureOf } from '../../../shared/mascot'
import { moodOf } from './director'
import { mascotSvg } from './mascot'

/** What an avatar shows, as the URL of one picture, for a place that cannot
 *  play a mascot: the desktop app's notification window and a mention that is
 *  being typed. Like the avatar, it leaves out a picture that failed to load.
 *  Null for someone who shows an initial. */
export function pictureUrlOf(p: Participant): string | null {
  const picture = pictureOf(p)
  if (picture && !avatarImgFailed(picture)) return picture
  return p.avatarKind ? `data:image/svg+xml,${encodeURIComponent(mascotSvg(mascotOf(p), moodOf(p.id)))}` : null
}
