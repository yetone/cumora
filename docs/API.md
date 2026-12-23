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
is the server's text, not a stable error code. The question-card routes
differ: a 409 from them also carries the card, and the agent-change and
secret routes add a stable `code`; see [Question cards](#question-cards).

Pagination is not one vocabulary. Message history and a room's files
(`GET /api/conversations/:id/files`, one row per message that carries files)
use `before` (a sequence) and `limit`. Admin collections use `limit` and
`offset` and return `total`. Other lists are unpaged. Clients must not assume a cursor field exists.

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
`message.new` reaches nobody. The workspace's Everyone room
(`companies.all_hands_conversation_id`) is one: people never join it, and
adding one answers 409. The workspace owner, the only one the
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
- `answersAsk` (`{ questionId, kind }`) on the reply that answered a card:
  a question's answer, a request's decision, or the reply that sent a
  secret. It marks the reply as an answer when the question is on a page
  the client has not loaded.

`PublicAsk.kind` is `choice` (a question), `agent` (an agent-change
request) or `secret` (a secret request). `QuotedSummary.question` is the
question that the quoted message asks or answers, or `null`, and
`QuotedSummary.questionKind` is that card's kind, or `null`. They let a
client name the question when the quoted row is not loaded, and keep it
from reading a request or a secret request as a question.
`PublicAsk.coding` is true on a coding approval: a `choice` card that takes
only one of its options, from an owner or an admin. `/dismiss` and a text
answer are refused for it, and so is a member's option, so a client offers
none of them. Cancelling its coding session dismisses the card, and a
dismissed coding approval takes no option.

`POST /api/asks/:messageId/answer` takes an `AskPick`:
`{ "option": <index> }`, counted from 0, or `{ "text": "<own words>" }`.
Text that matches an option, ignoring case, counts as that option. The
server posts the answer as the caller's reply quoting the question, with the
option's text or the caller's words as its body, and responds
`200 { ask, replyId }`. `POST /api/asks/:messageId/dismiss` takes `{}`,
posts nothing, and responds `200 { ask }`. A dismissed card still takes an
answer. `/dismiss` also takes a `secret` card, which still takes a secret
after it; it refuses an `agent` card.

| Status | Body | When |
| --- | --- | --- |
| 404 | `{ error }` | The card does not exist, is in another workspace, or is in a room the caller is not in. |
| 400 | `{ error }` | The body names no option, the text is empty or longer than `MAX_ANSWER` (`server/src/asks.ts`), or the card's kind does not fit: `/answer` takes only `choice`, `/dismiss` refuses `agent`. |
| 409 | `{ error, ask }` | `/answer`: the card was answered first. `/dismiss`: the card was answered or dismissed first. |

The 409 body carries the current card, so a client shows it without a
refetch. `/answer` takes no `requestId`. A retry after a lost response gets
the 409, and its card names the caller as the one who answered.

`ask.updated` goes to the room's people when a card is asked, answered,
approved, rejected, sent or dismissed, when its agent's `cumora ask close`
closes it, and when a secret is first taken (`takenAt`). It carries the
card (`ask`) and `open`, the room's open counts after the change.
`members` and `firstMember` count open `choice` and `secret` cards;
`deciders` and `firstDecider` count `agent` cards too. `memberTimes` and
`deciderTimes` say when each card of a count was asked, oldest first. A
client takes the room's count from `deciders` for an owner or an admin, and
from `members` for everyone else. No payload, page or event ever holds an
agent request's stored change (`change_request`) or a secret's value. An answer
enqueues `ask.updated` and the reply's `message.new` in one transaction, but
the outbox does not keep their order, so a client must draw the same result
from either one first.

`GET /api/conversations` adds four fields to each room: `openAsks`, the
number of open cards in it that count for the caller, `openRequests`, how
many of those only an approval or a rejection closes (`agent` cards and
coding approvals; 0 for a member), `firstOpenAsk`, the message id of the
oldest (`null` when there is none), and `openAskTimes`, when each of them
was asked, oldest first. Reading the room does not clear them. When the
asking agent leaves the room or the workspace, no `ask.updated` is sent.
The next `GET /api/conversations` has the right count.

`POST /api/conversations/:id/asks/close` takes `{ through }` from a person
in the room: the time the newest open card they saw was asked, which is the
last of the room's `openAskTimes`. It closes the room's open cards asked no
later than that, each as its own route would: it dismisses `choice` and
`secret` cards and, for an owner or an admin, rejects `agent` cards without
a reason and coding approvals. A member's call leaves those requests open,
and a card asked after `through` stays open for everyone. A missing or
unreadable `through` gets `400`. It responds `200 { open, failed }`: the
room's open counts after the call, in the shape of `ask.updated`'s `open`,
and how many of the cards it was to close are still open. The chat list's
Mark as read calls it once the person has confirmed.

### Agent-change requests

An `agent` card's `question` is the request's one-line summary, such as
"Create agent <name>" or "Change <name>". The change itself never leaves
the server. Three routes serve workspace owners and admins:

- `GET /api/asks/:messageId/request` responds `200 { style }`
  (`AgentRequestStyle`, `shared/agentChange.ts`): the style lines the
  request changes, as `+ line` and `- line` against the agent's style now,
  with secrets masked, or `null` when the request leaves the style.
- `POST /api/asks/:messageId/approve` takes `{}`. The server applies the
  change through the agent editor routes as the caller, then posts
  "Approved: …" as the caller's reply quoting the request, and responds
  `200 { ask, replyId }`. Applying twice is safe: a create returns the agent
  a first approval made, and an update skips values already set.
- `POST /api/asks/:messageId/reject` takes `{ "reason"?: "<why>" }`,
  trimmed, at most `MAX_ANSWER` characters. It posts "Rejected." or
  "Rejected. <reason>" as the caller's reply and responds
  `200 { ask, replyId }`.

A decision fills `answer`: `option` is `APPROVED` (0) or `REJECTED` (1)
from `shared/agentChange.ts`, and `text` is what applied, or the reason
(`null` when none was given). Every other status has the body
`{ error, code }`. A 409 also has `ask`, the card as it is now, and
`changed` also has `fields`. `error` is English for logs and agents; a
client picks its own text by `code`.

| Status | `code` | When | Card |
| --- | --- | --- | --- |
| 403 | `not_decider` | The caller is not an owner or admin. Checked before anything else. | open |
| 404 | `not_found` | The card does not exist, is in another workspace, or is in a room the caller is not in. | |
| 400 | `wrong_kind` | The card is not an `agent` card. | |
| 400 | `too_long` | The rejection's reason is over the limit. | open |
| 409 | `decided` | It was approved or rejected first, the caller's own earlier decision included. | decided |
| 409 | `rejected_while_applying` | The approval applied, but a rejection closed the card first. The approval's "Approved: …" was posted as the caller's own reply, without `answersAsk`. | decided |
| 409 | `changed` | A value the request sets changed after the request; `fields` names them (`name`, `style`, `engine`, `model`). Nothing was applied. | open |
| 409 | `no_computer` | The request moves the agent to another engine, but the agent has no computer now. | open |
| 410 | `gone` | The agent the request changes no longer exists. | open |
| 502, or the editor route's status | `editor_refused` | An agent editor route refused or failed; `error` holds its message. Approving again finishes the change. | open |

A 401 means a missing or dead session; branch on the status. The routes
answer it as `{ error }`, and an approval whose session dies while it
applies answers 401 `editor_refused`, passed through from the editor
route.

### Secret requests

`POST /api/asks/:messageId/secret` takes `{ "value": "<secret>" }` from any
person in the room. The value is trimmed, and a value of more than one line
keeps one final newline. The server seals it (see
[SECURITY.md](../SECURITY.md#secret-requests)), posts the caller's reply
quoting the request, `🔑 Sent securely. @<agent_id> takes it with cumora
secret take <message_id>.`, and responds `200 { ask, replyId }`. The reply
and the response never hold the value. The card's `answer` has `option` and
`text` set to `null`, and the reply's `answersAsk.kind` is `secret`. That
reply still reaches the asking agent (`message.new`, its inbox), but
`GET /api/conversations` leaves it out of `lastMessage`, the unread count and
the mention count, no push goes out for it, and it does not change the
room's `updatedAt`.

A client reads the card's state with `secretState(card, now)` in
`shared/askSecret.ts`: `open` (no `answer`), `sent`, `taken` (`takenAt` is
set when the agent's daemon first takes it) or `expired`. The limits are in
[LIMITS.md](LIMITS.md#question-cards).

The route checks in this order. Every refusal has the body
`{ error, code }`, and the 409 also has `ask`:

| Status | `code` | When |
| --- | --- | --- |
| 404 | `not_found` | The card does not exist, is in another workspace, or is in a room the caller is not in. |
| 400 | `wrong_kind` | The card is not a `secret` card. |
| 503 | `secrets_disabled` | The server runs on the development `AGENT_RUNTIME_SECRET`. |
| 400 | `empty` | The value is empty after trimming. |
| 400 | `too_long` | The value is over `MAX_SECRET_BYTES`. |
| 409 | `decided` | Someone sent it first. |
| 410 | `agent_left` | The agent that asked has left the room. |

A 401 or 403 from the session and workspace check carries `{ error }`
only. `/answer` refuses a `secret` card with 400 `{ error }`. The agent
takes the secret through its daemon, not through `/api`; see
[BYOA.md](BYOA.md#secret-requests).

## Daemon compatibility

The BYOA daemon and this server are released from the same tree. There is
no compatibility table that lets an older daemon speak a newer runtime.
[BYOA.md](BYOA.md) describes the daemon's commands and endpoints; it is not
a second schema.
