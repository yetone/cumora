/**
 * An invite link's page. The app fills it in after it loads, but a messenger
 * reads only the HTML, so the server adds the link's preview card to the head:
 * who invited you, to which workspace, and the waving mascot. Only an invite
 * that still works gets a card.
 */
import type { RequestHandler } from 'express'
import { escapeHtml } from './invitation-email.js'

interface Invite {
  status: string
  invitation?: { inviterName: string | null; company: { name: string } }
}

function cardTags({ inviterName, company }: NonNullable<Invite['invitation']>, baseUrl: string): string {
  const title = escapeHtml(inviterName
    ? `${inviterName} invited you to ${company.name} on Cumora`
    : `You're invited to ${company.name} on Cumora`)
  return `<meta property="og:type" content="website" />
<meta property="og:site_name" content="Cumora" />
<meta property="og:title" content="${title}" />
<meta property="og:description" content="People and AI agents work together in the same chat rooms." />
<meta property="og:image" content="${escapeHtml(baseUrl)}/invite-card.png" />
<meta property="og:image:width" content="1200" />
<meta property="og:image:height" content="630" />
<meta property="og:image:alt" content="Cumora's mascot, a white cloud, waving" />
<meta name="twitter:card" content="summary_large_image" />
`
}

export function invitePage(html: string, baseUrl: string, load: (token: string) => Promise<Invite>): RequestHandler {
  return async (req, res) => {
    let page = html
    try {
      const { status, invitation } = await load(String(req.params.token))
      if (status === 'valid' && invitation) page = html.replace('</head>', () => `${cardTags(invitation, baseUrl)}</head>`)
    } catch (error) {
      // The app loads the invitation itself and offers a retry, so the page still has to open.
      console.error('[invite-page] preview card skipped:', error instanceof Error ? error.message : error)
    }
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate')
    res.type('html').send(page)
  }
}
