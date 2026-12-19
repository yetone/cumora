import { memo, type CSSProperties } from 'react'
import type { Participant } from '@/types'
import { AVATAR_IMG_LOADING, useAvatarImg } from '@/lib/avatarCache'
import { useAuth } from '@/stores/auth'
import { useComputers } from '@/stores/computers'

export type Presence = 'avail' | 'live' | 'waiting' | 'off'

/** One presence vocabulary for every avatar: working/thinking agents are
 *  "live", idle online is "avail", waiting is "waiting", anything else is off.
 *  A BYOA agent whose computer is offline is off whatever it last reported. */
export function usePresence(p: Participant | undefined): Presence {
  const selfId = useAuth((s) => s.user?.id)
  const host = useComputers((s) => (p?.computerId ? s.byId[p.computerId] : undefined))
  if (!p) return 'off'
  if (p.id === selfId && p.kind === 'human') return 'avail'
  if (host && host.kind !== 'cloud' && host.status !== 'online') return 'off'
  if (p.status === 'working' || p.status === 'thinking') return 'live'
  if (p.status === 'waiting') return 'waiting'
  if (p.status === 'avail') return 'avail'
  return 'off'
}

interface Props {
  p: Participant
  size?: number
  /** Draw the presence ring: static when idle or waiting, breathing while working. */
  presence?: boolean
}

function AvatarImpl({ p, size = 32, presence = false }: Props) {
  // The <img> is a portrait's one download, kept by the browser's cache: a
  // new portrait gets a new storage key, so its URL changes with it.
  const src = p.avatarUrl ?? null
  const { showImg, imgKey, onError } = useAvatarImg(src)
  const state = usePresence(presence ? p : undefined)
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
      {state === 'live' && <span className="nx-avatar__live" />}
      {(state === 'avail' || state === 'waiting') && <span className="nx-avatar__ring" data-s={state} />}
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
