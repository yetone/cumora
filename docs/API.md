# HTTP and WebSocket contract

There is no `/v1` prefix and no generated OpenAPI document. The machine-readable
snapshot of the rules below is [`api-contract.json`](api-contract.json).
Per-route request and response fields live in `src/api/client.ts` and
`server/src/agents/runtime/client.ts`. Those TypeScript types are the schema.
A test checks that `api-contract.json` names every `WsEvent` variant.

## Authentication

Human `/api/*` requests identify the caller with `Authorization: Bearer` or
`x-session-token`. There is no cookie session. `authMiddleware` always calls
`next()`; a handler that needs a user calls `requireAuth` or `requireCompany`
itself. `requireCompany` falls back to the caller's oldest membership when
`x-company-id` is absent or not one of theirs.

`/runtime/*` is a different surface. The pod sends `Authorization: Bearer`
with the agent-runtime JWT. Identity is taken from that token, not from the
JSON body. It is mounted beside `/api`, not under it.

`POST /webhooks/email/inbound` does not use either of those. It checks
`x-cumora-signature` against `EMAIL_INBOUND_HMAC_SECRET`. The signature
proves the worker sent the body. The worker's `authVerdict` and
`envelopeFrom` are what prove the `From:` header. The server attributes the
message to a workspace member only when the verdict is `aligned` and the
envelope mailbox matches. See [email.md](email.md).

## Errors, pagination, idempotency

Handlers that fail with `HttpError` respond `{ "error": "<message>" }` and
an HTTP status. The process-level handler uses the same shape. That message
is the server's text, not a stable error code. A 409 from the question-card
routes also carries the card; see [Question cards](#question-cards).

Pagination is not one vocabulary. Message history uses `before` (a sequence)
and `limit`. Admin collections use `limit` and `offset` and return `total`.
Other lists are unpaged. Clients must not assume a cursor field exists.

Some creates accept a client `requestId` and store it in a partial unique
index (`uniq_messages_client_id`, `uniq_participants_agent_creation_request`,
`uniq_board_creation_request`, `uniq_document_creation_request`,
`uniq_calendar_event_creation_request`). Those indexes are the idempotency
mechanism. There is not one shared idempotency header.

Numeric ceilings are in [LIMITS.md](LIMITS.md).

## WebSocket

The browser opens one socket per user, not per workspace. After the ticket
handshake the server sends the frames below. Routed Redis events without a
`companyId` are dropped. Delivery is then by user id
(`resolveWsEventRecipientUserIds`), not by filtering the socket's company
set. A connected user therefore receives frames for every workspace they
belong to. The client `WsEvent` union records `companyId` only on
`whisper.message`, `participants.added` (optional) and
`workspace.membership`.

A whisper is a conversation of two or more agents and no person, so its
`message.new` reaches nobody. The workspace owner, the only one the
`/peek/agent-chats` routes let in, gets a `whisper.message` frame instead
(`resolveWhisperFrame`): the whisper's row and the message, in the shapes
those routes return. A whisper the owner has not seen yet arrives the same
way. Nothing is queued while a socket is down, so a client refetches its
whispers on `hello`.

`doc.sync`, `doc.update`, `doc.awareness`, and `doc.error` are per document
subscription. The other variants are broadcast frames.

## Question cards

A question card rides on its message, as a poll does. The two page routes
(`GET /api/conversations/:id/messages` and
`GET /api/conversations/:id/messages/:rootId/replies`) and `message.new` put
two fields on `Message`:

- `ask` on the question: a `PublicAsk`, which `PUBLIC_ASK` in
  `server/src/asks.ts` builds. `rev` goes up on every change. Of two copies
  of a card, keep the one with the higher `rev`.
- `answersAsk` (`{ questionId, kind }`) on the reply that answered a card.
  It marks the reply as an answer when the question is on a page the client
  has not loaded.

`QuotedSummary.question` is the question that the quoted message asks or
answers, or `null`. It lets a client name the question when the quoted row
is not loaded.

`POST /api/asks/:messageId/answer` takes an `AskPick`:
`{ "option": <index> }`, counted from 0, or `{ "text": "<own words>" }`.
Text that matches an option, ignoring case, counts as that option. The
server posts the answer as the caller's reply quoting the question, with the
option's text or the caller's words as its body, and responds
`200 { ask, replyId }`. `POST /api/asks/:messageId/dismiss` takes `{}`,
posts nothing, and responds `200 { ask }`. A dismissed card still takes an
answer.

| Status | Body | When |
| --- | --- | --- |
| 404 | `{ error }` | The card does not exist, is in another workspace, or is in a room the caller is not in. |
| 400 | `{ error }` | The body names no option, the text is empty or longer than `MAX_ANSWER` (`server/src/asks.ts`), or the card is not a `choice` card. |
| 409 | `{ error, ask }` | `/answer`: the card was answered first. `/dismiss`: the card was answered or dismissed first. |

The 409 body carries the current card, so a client shows it without a
refetch. `/answer` takes no `requestId`. A retry after a lost response gets
the 409, and its card names the caller as the one who answered.

`ask.updated` goes to the room's people when a card is asked, answered or
dismissed, by a person or by its agent's `cumora ask close`. It carries the
card (`ask`) and `open`, the room's open counts after the change. A client
takes the room's count from `deciders` and `firstDecider` for an owner or
an admin, and from `members` and `firstMember` for everyone else. An answer
enqueues `ask.updated` and the reply's `message.new` in one transaction, but
the outbox does not keep their order, so a client must draw the same result
from either one first.

`GET /api/conversations` adds two fields to each room: `openAsks`, the
number of open cards in it that count for the caller, and `firstOpenAsk`,
the message id of the oldest (`null` when there is none). Reading the room
does not clear them. When the asking agent leaves the room or the workspace, no
`ask.updated` is sent. The next `GET /api/conversations` has the right
count.

## Daemon compatibility

The BYOA daemon and this server are released from the same tree. There is
no compatibility table that lets an older daemon speak a newer runtime.
[BYOA.md](BYOA.md) describes the daemon's commands and endpoints; it is not
a second schema.
