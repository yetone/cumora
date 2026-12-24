import { memo, useEffect, useId, useRef } from 'react'
import type { Mascot } from '../../../shared/mascot'
import { attach } from './director'
import { mascotMarkup, VIEW_BOX } from './mascot'
import './avatar.css'

/** An agent's mascot, which plays what the agent is doing. It says the agent's
 *  state itself, so it takes no presence ring. */
export const MascotAvatar = memo(function MascotAvatar({ agentId, mascot, size }: { agentId: string; mascot: Mascot; size: number }) {
  const svg = useRef<SVGSVGElement>(null)
  const latest = useRef(mascot)
  latest.current = mascot
  const avatar = useRef<ReturnType<typeof attach>>()
  useEffect(() => {
    if (!svg.current) return
    avatar.current = attach(agentId, svg.current, latest.current)
    return avatar.current.detach
  }, [agentId])
  useEffect(() => { avatar.current?.dress(mascot) }, [mascot])
  // The director fills the <svg>. React renders it empty, once.
  return (
    <span className="nx-avatar nx-avatar--mascot" style={{ width: size, height: size }} aria-hidden>
      <svg ref={svg} className="nx-mascot-avatar" width={size} height={size} viewBox={VIEW_BOX} aria-hidden />
    </span>
  )
})

/** A mascot at rest. */
export function MascotStill({ mascot, size }: { mascot: Mascot; size: number }) {
  const clip = `nx-mascot-still-${useId().replace(/:/g, '')}`
  return (
    <svg
      className="nx-mascot-avatar"
      width={size}
      height={size}
      viewBox={VIEW_BOX}
      aria-hidden
      // biome-ignore lint/security/noDangerouslySetInnerHtml: the markup is this app's own, and an id it does not know adds nothing to it.
      dangerouslySetInnerHTML={{ __html: mascotMarkup(mascot, 'calm', clip) }}
    />
  )
}
