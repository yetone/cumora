import type { CapturedNetworkRequest } from 'posthog-js'

const SECRET_SEND = /\/api\/asks\/[^/?#]+\/secret(?:[?#]|$)/

/** Session recordings drop the request that sends a secret request its value
 *  (`POST /api/asks/:messageId/secret`), whatever the PostHog project's network
 *  capture settings say. */
export function dropSecretSends(request: CapturedNetworkRequest): CapturedNetworkRequest | null {
  return SECRET_SEND.test(request.name) ? null : request
}
