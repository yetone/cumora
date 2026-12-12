# Design renewal

What the `design-renewal` branch still has to replace. [AGENTS.md](../AGENTS.md) holds the rules and [DESIGN.md](../DESIGN.md) the design.

## Steps

Take the stages below in order, one per PR. The stage 1 shell hosts every classic screen that is not replaced yet, on desktop and on a phone. For each stage:

1. Before you change code, list in the PR description every feature of the stage's classic code: each action, setting, state, gesture and shortcut, on desktop and on a phone, and each string. opgginc/cumora forked from this repo at `ae9e21e`, so its redesign lacks what was added here since. `git log ae9e21e..origin/main -- <classic files>` shows it.
2. Show the maintainer three designs for the stage, drawn with the tokens in `src/next/styles/tokens.css`, each placing every feature on the list. Wait for their pick.
3. Build the pick from DESIGN.md. Then compare it part by part with the stage's screens in opgginc/cumora, keep the better code, and say in the PR description which parts came from the fork and why. In an opgginc/cumora checkout, `grep -rlE "/fork/" src/next --include='*.ts' --include='*.tsx'` lists the files that call the fork's own API; leave those calls out.
4. Check every feature on the list in the new UI, on desktop and in a phone layout, in light and dark mode, in English, Simplified Chinese and Korean.
5. In the same PR, delete the stage's classic code and the components, styles and strings that nothing else uses. Update any doc that describes the replaced screens, and delete the stage below.
6. When the PR keeps fork code, end the commit message with the trailer `Ported-from: opgginc/cumora@<sha>`.
7. Start the next stage only after the maintainer approves this PR.

## Stages

Paths in the right column are under opgginc/cumora's `src/next/`.

| Stage | Classic code | Fork code to compare |
| --- | --- | --- |
| 1. App shell, and the Korean locale | The classic mounts in `src/App.tsx`; `src/desktop/DesktopApp.tsx`, `Rail.tsx`, `TitleBar.tsx`; `src/mobile/MobileApp.tsx`, `MobileTabBar.tsx` | `NextApp.tsx`, `router.ts`, `layout.ts`, `styles/`, `ui/` |
| 2. Chat list | `src/desktop/ConversationsPane.tsx`, `src/mobile/MobileChatList.tsx` | `chat/Sidebar.tsx`, `chat/RecentRooms.tsx` |
| 3. Conversation | `src/desktop/ChatPane.tsx`, `src/mobile/MobileChat.tsx`, `src/components/Message.tsx` | `chat/ChatView.tsx`, `chat/MessageList.tsx`, `chat/Composer.tsx` |
| 4. Settings | `src/desktop/MeView.tsx`, `src/mobile/MobileMe.tsx` | `sections/me/` |
| 5. Agents | `src/desktop/AgentsView.tsx`, `src/mobile/MobileAgents.tsx`, `src/components/AgentEditor.tsx` | `sections/agents/` |
| 6. Schedule | `src/desktop/CalendarView.tsx`, `src/mobile/MobileCalendar.tsx`, `src/components/EventEditor.tsx` | `sections/calendar/` |
| 7. Room panel, threads and peeks | `src/desktop/InfoPane.tsx`, `ThreadDrawer.tsx`, `*PeekPane.tsx`; `src/mobile/MobileParticipantInfo.tsx` | `panel/` |
| 8. Boards, docs and library | `src/desktop/BoardsView.tsx`, `DocumentsView.tsx`; `src/mobile/MobileLibrary.tsx`; `src/components/DocumentEditor.tsx` | `sections/boards/`, `sections/docs/`, `sections/library/`, which still renders the classic `MobileCalendar`; use stage 6's screen there |
| 9. Whispers, convene, shipping and observability | `src/desktop/WhispersView.tsx`, `ConveneView.tsx`, `ShippingView.tsx`, `ObservabilityView.tsx`; `src/mobile/MobileWhispers.tsx`, `MobileConvene.tsx` | `sections/whispers/`, `sections/convene/`, `sections/shipping/`, `sections/observability/` |
| 10. Sign-in, onboarding, admin console, public web shell and classic styles | `src/components/AuthScreen.tsx`, `src/desktop/Onboarding.tsx`, `src/admin/`, `src/web/WebShell.tsx`; `src/styles/globals.css` (imported by `src/main.tsx`), the fonts and boot colors in `index.html`, `tailwind.config.ts`, `postcss.config.js` and their packages | `auth/SignIn.tsx`; nothing for the rest |

Each stage also moves onto the new tokens, or rebuilds, the classic components from `src/components/` that its screens render, and deletes the `src/mobile/` helpers that nothing uses after it. Stage 10 takes what is left.

The marketing site in `website/` is not part of the renewal.

## Done when

- `src/desktop/`, `src/styles/globals.css`, `tailwind.config.ts` and `postcss.config.js` are gone, and `src/mobile/` holds only modules that `src/next/` imports.
- `src/next/styles/tokens.css` has no legacy token remap, and nothing uses the `nx-legacy` class.
- `src/locales/ko.ts` has every key that `src/locales/en.ts` has.
- opgginc's `src/next/AGENTS.md` is ported beside the code, without its "Isolation" and "Fork-only data" sections.

Then delete this file and the "Design renewal" section of AGENTS.md, and ask the maintainer to merge the branch into `main`.
