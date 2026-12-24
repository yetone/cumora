/**
 * The avatar part of the agent editor: the mascot an agent wears, or its
 * portrait, whose own fields are `children`. The mascot shows where people meet
 * it (a message, a member chip, a mention, beside the other agents), at the
 * sizes it has there. On a server from before mascots there is only the portrait,
 * and nothing to choose for a new agent.
 */
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { useT, type MessageKey } from '@/lib/i18n'
import { useParticipants } from '@/stores/participants'
import type { Participant } from '@/types'
import {
  MASCOT_COLORS, MASCOT_PROPS, MASCOT_WEATHER, mascotOf, pictureOf, randomMascot, sameMascot, type AvatarKind, type Mascot,
} from '../../../../shared/mascot'
import { stage, unstage } from '../../avatar/director'
import { MascotAvatar, MascotStill } from '../../avatar/MascotAvatar'
import { paintOf } from '../../avatar/mascot'
import type { Mode } from '../../avatar/program'
import { Avatar } from '../../ui/Avatar'
import { IRefresh } from '../../ui/icons'
import { Segmented, useTooltip } from '../../ui/primitives'
import { hasMascots } from './model'

/** What the preview can play: what people see an agent do, and a message it sends. */
const MOMENTS: ReadonlyArray<{ label: MessageKey; mode: Mode; posted?: true }> = [
  { label: 'agents.state.avail', mode: 'idle' },
  { label: 'agents.state.thinking', mode: 'thinking' },
  { label: 'agents.state.working', mode: 'working' },
  { label: 'agents.state.offline', mode: 'offline' },
  { label: 'agent.avatarPosted', mode: 'idle', posted: true },
]
/** Other agents beside the mascot: enough to compare, few enough for a phone. */
const LINEUP = 4

/** The agent's teammates that show a mascot. */
const inMascots = (byId: Record<string, Participant>, agentId: string | undefined): Participant[] =>
  Object.values(byId).filter((p) => p.avatarKind && !p.departedAt && p.id !== agentId && !pictureOf(p))

/** A random mascot that no teammate wears. */
export const freshMascot = (agentId?: string, ...not: Mascot[]): Mascot =>
  randomMascot([...inMascots(useParticipants.getState().byId, agentId).map(mascotOf), ...not])

export function AvatarField({ agentId, name, kind, onKind, mascot, onMascot, children }: {
  agentId: string | undefined
  name: string
  kind: AvatarKind
  onKind: (kind: AvatarKind) => void
  mascot: Mascot
  onMascot: (mascot: Mascot) => void
  children: ReactNode
}) {
  const t = useT()
  const mascots = useParticipants((s) => hasMascots(Object.values(s.byId)))
  // Random offers no look that the form has shown.
  const seen = useRef<Mascot[]>([])
  useEffect(() => { if (!seen.current.some((one) => sameMascot(one, mascot))) seen.current.push(mascot) }, [mascot])
  if (!mascots) return agentId ? children : null
  return (
    <>
      <div className="nx-field">
        <div className="nx-agents-field-head">
          <span className="nx-field__label">{t('agent.avatarLabel')}</span>
          {kind === 'mascot' && (
            <button type="button" className="nx-agents-expand" onClick={() => onMascot(freshMascot(agentId, ...seen.current))}>
              <IRefresh />
              {t('agent.avatarRandom')}
            </button>
          )}
        </div>
        <Segmented<AvatarKind>
          label={t('agent.avatarLabel')}
          items={[{ key: 'mascot', label: t('agent.avatarMascot') }, { key: 'portrait', label: t('agent.avatarPortrait') }]}
          value={kind}
          onChange={onKind}
        />
      </div>
      {kind === 'mascot' ? <Dresser agentId={agentId} name={name} mascot={mascot} onMascot={onMascot} /> : children}
    </>
  )
}

function Group({ label, hint, hintId, children }: { label: string; hint?: string; hintId?: string; children: ReactNode }) {
  return (
    <div className="nx-field">
      <span className="nx-field__label">{label}</span>
      <div className="nx-agents-look__choices" role="group" aria-label={label}>{children}</div>
      {hint && <span className="nx-field__hint" id={hintId}>{hint}</span>}
    </div>
  )
}

/** `dimmedBy` is the id of the text that says why the choice is dimmed. */
function Choice({ label, on, dimmedBy, onPick, children }: { label: string; on: boolean; dimmedBy?: string; onPick: () => void; children: ReactNode }) {
  const tip = useTooltip(label)
  return (
    <button type="button" className="nx-agents-look__choice" aria-label={label} aria-pressed={on} aria-describedby={dimmedBy} onClick={onPick} {...tip}>
      {children}
    </button>
  )
}

function Dresser({ agentId, name, mascot, onMascot }: { agentId: string | undefined; name: string; mascot: Mascot; onMascot: (mascot: Mascot) => void }) {
  const t = useT()
  const byId = useParticipants((s) => s.byId)
  // An id of its own, so that the preview plays its moments and not the agent's.
  const stageId = `stage:${agentId ?? ''}`
  const [moment, setMoment] = useState(MOMENTS[0])
  useEffect(() => () => unstage(stageId), [stageId])

  const others = useMemo(() => inMascots(byId, agentId).sort((a, b) => a.name.localeCompare(b.name)), [byId, agentId])
  const twin = others.find((p) => sameMascot(mascotOf(p), mascot))
  const taken = new Set(others.map((p) => mascotOf(p).color))
  // In a large team every color has a wearer, and dimming them all says nothing.
  const dims = taken.size > 0 && MASCOT_COLORS.some((id) => !taken.has(id))
  const { color, props, weather } = mascot
  const takenId = useId()
  const drawn = (size: number) => <MascotAvatar agentId={stageId} mascot={mascot} size={size} />

  return (
    <div className="nx-agents-look__cols">
      <div className="nx-agents-look__col">
        <div className="nx-agents-look__stage" aria-hidden>
          <div className="nx-agents-look__msg">
            {drawn(28)}
            <span><b>{name}</b>{t('agent.avatarSample')}</span>
          </div>
          <div className="nx-agents-look__names">
            <span className="nx-agents-look__chip">{drawn(18)}<span>{name}</span></span>
            <span className="nx-mention" data-mention="agent">{drawn(16)}<span className="nx-mention__label">@{name}</span></span>
          </div>
          <div className="nx-agents-look__lineup">
            {others.slice(0, LINEUP).map((p) => <Avatar key={p.id} p={p} size={32} />)}
            <span className="nx-agents-look__me">{drawn(32)}</span>
          </div>
        </div>
        {twin && <p className="nx-agents-look__twin" role="status">{t('agent.avatarSame', { name: twin.name })}</p>}
        <Group label={t('agent.avatarMoments')}>
          {MOMENTS.map((m) => (
            <button
              key={m.label}
              type="button"
              className="nx-btn nx-btn--sm nx-btn--outline nx-agents-look__pill"
              aria-pressed={moment === m}
              onClick={() => { setMoment(m); stage(stageId, m.mode, m.posted) }}
            >
              {t(m.label)}
            </button>
          ))}
        </Group>
      </div>
      <div className="nx-agents-look__col">
        <Group label={t('agent.avatarColor')} hint={dims ? t('agent.avatarColorsTaken') : undefined} hintId={takenId}>
          {MASCOT_COLORS.map((id) => (
            <Choice key={id} label={t(`mascot.color.${id}`)} on={color === id} dimmedBy={dims && taken.has(id) ? takenId : undefined} onPick={() => onMascot({ ...mascot, color: id })}>
              <span className="nx-agents-look__swatch" style={{ background: paintOf(id).line }} />
            </Choice>
          ))}
        </Group>
        <Group label={t('agent.avatarProps')}>
          {MASCOT_PROPS.map((id) => {
            const on = props.includes(id)
            return (
              <Choice key={id} label={t(`mascot.prop.${id}`)} on={on} onPick={() => onMascot({ ...mascot, props: on ? props.filter((worn) => worn !== id) : [...props, id] })}>
                <MascotStill mascot={{ color, props: [id], weather: null }} size={26} />
              </Choice>
            )
          })}
        </Group>
        <Group label={t('agent.avatarWeather')}>
          {MASCOT_WEATHER.map((id) => (
            <Choice key={id} label={t(`mascot.weather.${id}`)} on={weather === id} onPick={() => onMascot({ ...mascot, weather: weather === id ? null : id })}>
              <MascotStill mascot={{ color, props: [], weather: id }} size={26} />
            </Choice>
          ))}
        </Group>
      </div>
    </div>
  )
}
