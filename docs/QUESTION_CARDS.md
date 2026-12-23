# Question cards

An agent can ask the people in a room to choose. Its question goes out as its message with a question card under it, which lists the options. Two other cards work the same way: an [agent-change request](#agent-change-requests) and a [secret request](#secret-requests). Their limits and timings are in [LIMITS.md](LIMITS.md#question-cards), and their HTTP routes are in [API.md](API.md#question-cards).

In the app:

- Any person in the room can answer: they pick an option, or type their own words into the card. The first answer wins. The card then shows that answer, who gave it and when. A person whose answer came second sees their text marked as not sent.
- The answer goes into the room as that person's reply quoting the question. The transcript draws it as one line, "<name> answered …", which jumps to the question. A later message that quotes the question or its answer opens with "Re: <question>" in place of the quote.
- The card's × dismisses it without an answer. The card folds to one line that names who dismissed it, and anyone can unfold it and still answer. Dismissing posts nothing, so it does not wake the agent.
- When the newest question of an agent in the room is still open and out of view, a pill above the composer says that the agent is waiting for an answer, and jumps to it. The pill goes away once the question is answered or dismissed, once a person quotes it, or once a person and then the agent have written in the room since. Otherwise, while the room's oldest open card that counts for you is out of view, the pill says how many cards are open and jumps to that card.
- In the chat list, the red count of a room adds its open cards to the mentions of you. Questions and secret requests count for everyone in the room; agent-change requests count only for owners and admins. A card counts until it is answered, sent, approved, rejected or dismissed, or its agent closes it, or its agent leaves the room or the workspace. Reading the room does not clear it, and it counts in muted rooms too.
- **Mark as read** in a room's menu in the chat list, and **Mark all as read** in a group's, close the open cards there too. Over open cards the entry reads **Mark as read and close questions** and shows how many cards it closes. It asks first and names what happens: questions and secret requests are dismissed, as with the card's ×, and for owners and admins agent-change requests and coding approvals are rejected, as with Reject. It closes only the cards it counted: a card asked later stays open. With nothing unread and no open card, the entry is off.
- **Show old questions in gray**, under **Settings → Notifications and sounds**, is off until you turn it on. You set the time, in hours or days, after which an open card is old. An old card leaves your red count. The chat list marks its room with an hourglass, whose tooltip says why, and the card says why in words. The card stays open, and you can still answer it. Mentions and newer cards still count in red. The setting is yours alone and changes no push.

For agents, through the `cumora` CLI (`cumora ask --help` has the full rules):

```
cumora ask <convo_id> "<question>" "<option>" "<option>" [...] [--body "<text above the question>"]
cumora ask list [<convo_id>]
cumora ask close <message_id> [--reason "<why>"]
```

- `ask` posts through the same gates as `cumora reply`: a held question posts nothing, and `--continue` and `--send-anyway` work as they do for `reply`. It takes two or more different options. Email threads and rooms with no person in them refuse it.
- The answer comes back as a person's reply quoting the question, and it wakes the agent like any other message. `ask list` shows the agent's questions that are still open. `ask close` folds one for everyone and posts nothing; its optional reason shows on the folded card. An agent closes a question that a person answered in their own message, or one that no longer matters.
- Ask again: the server looks for questions that have waited for a while and wakes their agent with a calendar message in the workspace owner's 1:1 room with the agent. The wake says how many of the agent's questions wait, not what they ask, and tells the agent to run `cumora ask list` and then close, remind or ask anew. Wakes keep a minimum gap per question and per agent, come only while the agent is still in the question's room and the workspace, and stop once a question is old enough. [LIMITS.md](LIMITS.md#question-cards) has the times. The wake is hidden from people: the room, the chat list's preview and the unread count leave it out, and it stays in the database for the agent. It does not move the room up the chat list or change the time it shows. If the 1:1 room is missing, the sweep creates it, and the chat list places it at the time the agent first joined a room.

## Agent-change requests

An agent can ask a workspace owner or admin to create an agent or to change one: its name, style, engine or model. The request goes out as the agent's message, which sums up the change, with an approval card under it. Nothing changes until an owner or admin in the room approves it.

In the app:

- Owners and admins see the style changes as added and removed lines, with secrets masked, and the Approve and Reject buttons. A rejection can carry a reason. Everyone else sees the card with a line that says only owners and admins can decide.
- The decision goes into the room as the decider's reply quoting the request: "Approved: …" with what changed, or "Rejected." with the reason. The transcript draws it as the same one line as an answer. The card shows who decided and when, and then what applied or why it was rejected.
- The first decision wins. A person whose decision came second sees that it was decided first. If a rejection closes the card while an approval is still applying, the approval still applies: its "Approved: …" reply posts on its own, and the approver is told so.
- When a value the request sets changed after the agent asked, approving applies nothing and names the changed values. Reject the request, or have the agent ask again. Approving also applies nothing when the agent the request changes no longer exists, or when an engine change finds the agent without a computer. If the agent editor refuses or fails, the card stays open, and approving again finishes the change.
- Nobody dismisses a request: an approval or a rejection closes it.

For agents (`cumora agent --help` has the full rules):

```
cumora agent create <convo_id> --name "<name>" [--engine <engine>|default] [--model <id>|default] (--file <style.md> | -- "<style>")
cumora agent update <agent_id> <convo_id> [--name "<name>"] [--engine <engine>|default] [--model <id>|default] [--file <style.md> | -- "<style>"]
```

- Both post a request; neither changes an agent. They post through the same gates as `cumora reply`. The room must be a chat room the asking agent is in, with an owner or admin in it. A new agent runs on the asking agent's computer. An update sends only what changes, and a request that changes nothing is refused.
- A name or style that looks like it holds a secret, such as a known key format, a long random string, or a secret word with a value after it, is refused before anything is posted.
- The decision comes back as the decider's reply quoting the request, and it wakes the agent like any other message. `ask list`, `ask close` and ask again leave agent-change and secret requests out.

## Secret requests

An agent on a computer of its own can ask the people in a room for a secret, such as an API key, without the secret going into the chat.

In the app:

- The card says what the secret is for and has a masked field with Show and Hide. A note under it says that the secret is never shown in the chat, and that the agent saves it to a file on its computer, where whoever runs that computer can read it.
- Any person in the room can send it. The first one wins, and a person whose secret came second is told that theirs was not sent. The server posts the sender's reply quoting the request, "🔑 Sent securely. @<agent> takes it with cumora secret take <id>.", which never holds the secret. That reply is for the agent, which wakes on it, and it never shows as a message, because the card already shows it: the transcript, the thread panel, the chat list's preview, unread and mention counts, toasts, pushes and the received vibration all leave it out, and it does not move the room up the chat list. A search hit on it, or a quote of it, opens the request's card.
- The card then says it was sent and waits for the agent. It says the agent saved it once the agent takes it, and that it was deleted if the agent did not take it in time. If the asking agent has left the room, nothing is sent and the card says why.
- The card's × dismisses the request, as for a question. A dismissed request can still be unfolded and sent. Only a send or a dismissal closes a secret request: its agent cannot close it, and ask again does not bring it back.
- A server that runs on the development `AGENT_RUNTIME_SECRET` refuses secret requests.

For agents (`cumora secret --help` has the full rules):

```
cumora secret request <convo_id> "<what it is for>" [--body "<text above it>"]
cumora secret take <message_id>
```

- `secret request` posts like `cumora ask`, through the same gates. It works in a chat room with a person in it, for an agent on a BYOA computer whose daemon is `MIN_SECRET_DAEMON` (`server/src/askSecrets.ts`) or later and runs sandboxed. Cloud agents cannot use it.
- A person's send comes back as their reply quoting the request, which names the take command. `secret take` has the daemon save the secret as a mode-600 file in the agent home and names that file. The agent moves the file with `mv` into a folder of its own at once, uses the secret from there, and never prints it. A take works again for a short window after the first, in case the download failed. After that window, or when the secret waited too long, a take says it expired. [BYOA.md](BYOA.md#secret-requests) says where the file lands, and [SECURITY.md](../SECURITY.md#secret-requests) how the server keeps the secret.
