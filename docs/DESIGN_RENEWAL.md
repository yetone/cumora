# Design renewal

What the `design-renewal` branch still has to replace. [AGENTS.md](../AGENTS.md) holds the rules and [DESIGN.md](../DESIGN.md) the design.

## Steps

Take the stages below in order, one at a time. The shell in `src/next/NextApp.tsx` hosts every classic screen that is not replaced yet through `src/desktop/DesktopApp.tsx` and `src/mobile/MobileApp.tsx`; each stage takes its screens out of those two. For each stage:

1. Before you change code, list every feature of the stage's classic code: each action, setting, state, gesture and shortcut, on desktop and on a phone, and each string. Put the list in your report to the maintainer and in the stage's commit message. opgginc/cumora forked from this repo at `ae9e21e`, so its redesign lacks what was added here since. `git log ae9e21e..origin/main -- <classic files>` shows it.
2. Read the stage's screens, components and CSS in an opgginc/cumora checkout. Show the maintainer three designs drawn in that look, with the tokens in `src/next/styles/tokens.css` and the fork's own component styles. One of them follows the fork's screen with this repo's missing features added. Each places every feature on the list. Wait for their pick.
3. Build the pick from DESIGN.md. Then compare it part by part with the stage's screens in opgginc/cumora, keep the better code, and say in the commit message which parts came from the fork and why. In an opgginc/cumora checkout, `grep -rlE "/fork/" src/next --include='*.ts' --include='*.tsx'` lists the files that call the fork's own API; leave those calls out.
4. Run the checks in [CONTRIBUTING.md](../CONTRIBUTING.md#before-you-open-a-pr), and check every feature on the list in the new UI, on desktop and in a phone layout, in light and dark mode, in English, Simplified Chinese and Korean.
5. In the same stage, delete the stage's classic code and the components, styles and strings that nothing else uses. Update any doc that describes the replaced screens, and delete the stage below.
6. When a commit keeps fork code, end its message with the trailer `Ported-from: opgginc/cumora@<sha>`.
7. Report the stage to the maintainer. Once they approve it, merge it into `design-renewal` and start the next stage.

## Stages

Paths in the right column are under opgginc/cumora's `src/next/`.

| Stage | Classic code | Fork code to compare |
| --- | --- | --- |
| 4. Settings | `src/desktop/MeView.tsx`, `src/mobile/MobileMe.tsx`, `src/components/CompanySwitcher.tsx` | `sections/me/` |
| 5. Agents | `src/desktop/AgentsView.tsx`, `src/mobile/MobileAgents.tsx`, `src/components/AgentEditor.tsx` | `sections/agents/` |
| 6. Schedule | `src/desktop/CalendarView.tsx`, `src/mobile/MobileCalendar.tsx`, `src/components/EventEditor.tsx` | `sections/calendar/` |
| 7. Room panel, threads and peeks | `src/desktop/InfoPane.tsx`, `ThreadDrawer.tsx`, `*PeekPane.tsx`; `src/mobile/MobileParticipantInfo.tsx`, `MobileChatInfo.tsx`; `MessageRow` in `src/components/Message.tsx` | `panel/` |
| 8. Boards, docs and library | `src/desktop/BoardsView.tsx`, `DocumentsView.tsx`; `src/mobile/MobileLibrary.tsx`; `src/components/DocumentEditor.tsx` | `sections/boards/`, `sections/docs/`, `sections/library/`, which still renders the classic `MobileCalendar`; use stage 6's screen there |
| 9. Whispers, convene, shipping and observability | `src/desktop/WhispersView.tsx`, `ConveneView.tsx`, `ShippingView.tsx`, `ObservabilityView.tsx`; `src/mobile/MobileWhispers.tsx`, `MobileConvene.tsx`; `src/components/WhisperRoom.tsx` and the `CodeBlock` and `SystemRow` it and `ObservabilityView.tsx` take from `Message.tsx`; the hosts `src/desktop/DesktopApp.tsx` and `src/mobile/MobileApp.tsx` | `sections/whispers/`, `sections/convene/`, `sections/shipping/`, `sections/observability/` |
| 10. Sign-in, onboarding, admin console, public web shell and classic styles | `src/components/AuthScreen.tsx`, `src/desktop/Onboarding.tsx` and its `TitleBar.tsx`, `src/admin/`, `src/web/WebShell.tsx`; `src/styles/globals.css` (imported by `src/main.tsx`), the fonts and boot colors in `index.html`, `tailwind.config.ts`, `postcss.config.js` and their packages | `auth/SignIn.tsx`; nothing for the rest |

Each stage also moves onto the new tokens, or rebuilds, the classic components from `src/components/` that its screens render, and deletes the `src/mobile/` helpers that nothing uses after it. Stage 10 takes what is left.

The renewed conversation in `src/next/chat/` still renders these classic components: `RichBody`, `SystemRow` and the artifact cards from `src/components/Message.tsx`, and `PollComposer`, `PollBubble`, `LinkPreview`, `ImageViewer`, `RichInput` and `TwEmoji`. Stage 9, the last stage whose screens import `Message.tsx`, moves those pieces into `src/next/` and deletes the file; stage 10 restyles the rest.

The marketing site in `website/` is not part of the renewal.

## Later

The maintainer asked for these after the stages above. Ask them before you change the server for either.

- **Mention counts.** The chat list shows a room's unread messages that mention the person by name as a red count in place of its unread dot (`unreadMentions` on `Conversation` in `src/types.ts`). The server does not count them yet: add the count to the conversation list next to `unreadCount`, map it in `fromApi` in `src/stores/conversations.ts`, and raise it in `applyIncomingMessage` when a message that mentions the person arrives.
- **Question cards.** Port opgginc/cumora's cards under agents' messages, which ask a question, request a secret or ask an owner to approve an agent change (`src/next/chat/AskCard.tsx`, `cards.ts`, `cardAnswers.ts`; `server/src/fork/cards.ts`, `cardsPrompt.ts`, `askAgain.ts`, `agentChanges.ts`), onto this repo's API. Add them to the fork-only exceptions in AGENTS.md, and add a room's unanswered cards to its red count.

## Done when

- `src/desktop/`, `src/styles/globals.css`, `tailwind.config.ts` and `postcss.config.js` are gone, and `src/mobile/` holds only modules that `src/next/` imports.
- `src/next/styles/tokens.css` has no legacy remap, and no file uses a classic CSS variable such as `--paper-rgb`, `--skype-rgb` or `--chrome-*`.
- `useApp` holds no navigation state, and `src/next/router.ts` no longer projects the route into it.
- `src/locales/ko.ts` has every key that `src/locales/en.ts` has.
- opgginc's `src/next/AGENTS.md` is ported beside the code, without its "Isolation" and "Fork-only data" sections.
- Each item under "Later" is done, or the maintainer has moved it out of this branch.

Then delete this file and the "Design renewal" section of AGENTS.md, and ask the maintainer to merge the branch into `main`.
