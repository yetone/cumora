# Design renewal

What the `design-renewal` branch still has to do. [AGENTS.md](../AGENTS.md) holds the rules, [DESIGN.md](../DESIGN.md) the design and [src/next/AGENTS.md](../src/next/AGENTS.md) the rules for its code.

Every screen of the app now lives in `src/next/`, and the classic code is gone. What is left is under "Later".

The marketing site in `website/` is not part of the renewal.

## Later

The maintainer asked for these after the stages that replaced the classic UI. Take each on its own branch from `design-renewal`. Ask the maintainer before you change the server for either. A commit that keeps fork code ends with the trailer `Ported-from: opgginc/cumora@<sha>`.

- **Mention counts.** The chat list shows a room's unread messages that mention the person by name as a red count in place of its unread dot (`unreadMentions` on `Conversation` in `src/types.ts`). The server does not count them yet: add the count to the conversation list next to `unreadCount`, map it in `fromApi` in `src/stores/conversations.ts`, and raise it in `applyIncomingMessage` when a message that mentions the person arrives.
- **Question cards.** Port opgginc/cumora's cards under agents' messages, which ask a question, request a secret or ask an owner to approve an agent change (`src/next/chat/AskCard.tsx`, `cards.ts`, `cardAnswers.ts`; `server/src/fork/cards.ts`, `cardsPrompt.ts`, `askAgain.ts`, `agentChanges.ts`), onto this repo's API. Add them to the fork-only exceptions in AGENTS.md, and add a room's unanswered cards to its red count.

## Done when

- [x] `src/desktop/`, `src/styles/globals.css`, `tailwind.config.ts` and `postcss.config.js` are gone, and `src/mobile/` holds only modules that `src/next/` imports.
- [x] `src/next/styles/tokens.css` has no legacy remap, and no file uses a classic CSS variable such as `--paper-rgb`, `--skype-rgb` or `--chrome-*`.
- [x] `useApp` holds no navigation state, and `src/next/router.ts` no longer projects the route into it.
- [x] `src/locales/ko.ts` has every key that `src/locales/en.ts` has.
- [x] opgginc's `src/next/AGENTS.md` is ported beside the code, without its "Isolation" and "Fork-only data" sections.
- [ ] Each item under "Later" is done, or the maintainer has moved it out of this branch.

Then delete this file and the "Design renewal" section of AGENTS.md, and ask the maintainer to merge the branch into `main`.
