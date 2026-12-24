import { pool } from '../db/pool.js'
import { describeMascot, mascotOf, pictureOf, randomMascot, type AvatarKind, type Mascot } from '../../../shared/mascot.js'

interface AvatarRow { id: string; kind: string; avatar_url: string | null; avatar_kind: AvatarKind | null; mascot: Mascot | null }

/** An avatar for a reader of text: the URL of the picture, the mascot in words,
 *  or null for a person without a picture. */
export function avatarText(p: AvatarRow): string | null {
  if (p.kind !== 'agent' || (p.avatar_kind === 'portrait' && p.avatar_url)) return p.avatar_url
  return describeMascot(mascotOf(p))
}

export const pictureSql = (participants: string): string =>
  `CASE WHEN ${participants}.kind = 'agent' AND ${participants}.avatar_kind = 'mascot' THEN NULL ELSE ${participants}.avatar_url END`

export const portraitSql = (participants: string): string =>
  `CASE WHEN ${participants}.kind = 'agent' THEN ${participants}.avatar_url END`

/** An agent's avatar as the apps are sent it, with no `avatarUrl` while it shows
 *  its mascot, because an app from before mascots draws whatever that holds. */
export const avatarSent = (agent: { avatar_kind: AvatarKind; avatar_url: string | null }) => ({
  avatarUrl: pictureOf({ avatarKind: agent.avatar_kind, avatarUrl: agent.avatar_url }),
  portraitUrl: agent.avatar_url,
})

/** Gives an agent the avatar that the request to hire it asks for, and returns
 *  the kind it had. Without a mascot in the request, it gets a random one that
 *  no teammate wears. */
export async function dressAgent({ companyId, agentId, avatarKind = 'mascot', mascot }: {
  companyId: string
  agentId: string
  avatarKind?: AvatarKind
  mascot?: Mascot
}): Promise<AvatarKind> {
  const { rows } = await pool.query<{ id: string; avatarKind: AvatarKind; avatarUrl: string | null; mascot: Mascot | null }>(
    `SELECT id, avatar_kind AS "avatarKind", avatar_url AS "avatarUrl", mascot FROM participants
      WHERE company_id = $1 AND kind = 'agent' AND departed_at IS NULL AND id <> $2`,
    [companyId, agentId],
  )
  const worn = rows.filter((teammate) => !pictureOf(teammate)).map(mascotOf)
  const { rows: [before] } = await pool.query<{ avatar_kind: AvatarKind }>(
    `UPDATE participants p SET avatar_kind = $3, mascot = $4 FROM participants before
      WHERE p.id = $1 AND p.company_id = $2 AND before.id = p.id AND before.company_id = p.company_id
      RETURNING before.avatar_kind`,
    [agentId, companyId, avatarKind, JSON.stringify(mascot ?? randomMascot(worn))],
  )
  return before.avatar_kind
}
