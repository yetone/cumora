import { memo, type CSSProperties } from 'react'
import type { Participant } from '@/types'
import { AVATAR_IMG_LOADING, useAvatarImg } from '@/lib/avatarCache'
import { useAuth } from '@/stores/auth'
import { useComputers } from '@/stores/computers'
import { mascotOf, pictureOf } from '../../../shared/mascot'
import { MascotAvatar } from '../avatar/MascotAvatar'
import { hasStaticRing, presenceOf, type Presence } from './avatarPresence'

export type { Presence }

export function usePresence(p: Participant | undefined): Presence {
  const selfId = useAuth((s) => s.user?.id)
  const host = useComputers((s) => (p?.computerId ? s.byId[p.computerId] : undefined))
  return presenceOf(p, selfId, host)
}

interface Props {
  p: Participant
  size?: number
  /** Show live presence: spinning arc while thinking, breathing emerald ring
   *  while working, amber ring while waiting, emerald ring for online humans. */
  presence?: boolean
}

function AvatarImpl({ p, size = 32, presence = false }: Props) {
  // The <img> is a portrait's one download, kept by the browser's cache: a
  // new portrait gets a new storage key, so its URL changes with it.
  const src = pictureOf(p)
  const { showImg, imgKey, onError } = useAvatarImg(src)
  const state = usePresence(presence ? p : undefined)
  if (p.avatarKind && !showImg) return <MascotAvatar agentId={p.id} mascot={mascotOf(p)} size={size} />
  const ring = hasStaticRing(state, p.kind)
  const style: CSSProperties = {
    width: size,
    height: size,
    background: showImg ? 'var(--muted)' : p.avatarBg,
    fontSize: Math.max(11, Math.round(size * 0.4)),
  }
  return (
    <span className="nx-avatar" style={style} aria-hidden>
      {showImg
        ? <img key={imgKey} src={src ?? ''} alt="" loading={AVATAR_IMG_LOADING} decoding="async" onError={onError} draggable={false} />
        : p.initial}
      {state === 'thinking' && <span className="nx-avatar__thinking" />}
      {state === 'working' && <span className="nx-avatar__working" />}
      {ring && <span className="nx-avatar__ring" data-s={state} />}
    </span>
  )
}

export const Avatar = memo(AvatarImpl)

export function AvatarStack({ ps, size = 24, max = 3 }: { ps: Participant[]; size?: number; max?: number }) {
  return (
    <span className="nx-avatar-stack">
      {ps.slice(0, max).map((p) => <Avatar key={p.id} p={p} size={size} />)}
    </span>
  )
}
