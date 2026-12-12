# Design renewal

What the `design-renewal` branch still has to replace. [AGENTS.md](../AGENTS.md) holds the rules and [DESIGN.md](../DESIGN.md) the design.

## Steps

Start with the app shell row: the new shell hosts every classic screen that is not replaced yet, on desktop and on a phone. Then take one row per PR:

1. Before you change code, list in the PR description every feature of the row's classic code: each action, setting, state, gesture and shortcut, on desktop and on a phone, and each string. opgginc/cumora forked from this repo at `ae9e21e`, so its redesign lacks what was added here since. `git log ae9e21e..origin/main -- <classic files>` shows it.
2. Show the maintainer three designs for the row, drawn with the tokens in `src/next/styles/tokens.css`, each placing every feature on the list. Wait for their pick.
3. Build the pick from DESIGN.md. Then compare it part by part with the row's screen in opgginc/cumora, keep the better code, and say in the PR description which parts came from the fork and why. In an opgginc/cumora checkout, `grep -rlE "/fork/" src/next --include='*.ts' --include='*.tsx'` lists the files that call the fork's own API; leave those calls out.
4. Check every feature on the list in the new UI, on desktop and in a phone layout, in light and dark mode, in English, Simplified Chinese and Korean.
5. In the same PR, delete the row's classic code and the components, styles and strings that nothing else uses. Update any doc that describes the replaced screen, and delete the row below.
6. When the PR keeps fork code, end the commit message with the trailer `Ported-from: opgginc/cumora@<sha>`.
7. Start the next row only after the maintainer approves this PR.

## Rows

Paths in the right column are under opgginc/cumora's `src/next/`.

| Classic part | Replacement |
| --- | --- |
| App shell: the classic mounts in `src/App.tsx`, `src/desktop/DesktopApp.tsx`, `Rail.tsx`, `TitleBar.tsx`; `src/mobile/MobileApp.tsx`, `MobileTabBar.tsx` | `NextApp.tsx`, `router.ts`, `layout.ts`, `styles/` |
| Sign-in: `src/components/AuthScreen.tsx` | `auth/SignIn.tsx` |
| Onboarding: `src/desktop/Onboarding.tsx` | None; build from DESIGN.md |
| Chat list: `src/desktop/ConversationsPane.tsx`, `src/mobile/MobileChatList.tsx` | `chat/Sidebar.tsx`, `chat/RecentRooms.tsx` |
| Conversation: `src/desktop/ChatPane.tsx`, `src/mobile/MobileChat.tsx` | `chat/ChatView.tsx`, `chat/MessageList.tsx`, `chat/Composer.tsx` |
| Room panel, threads and peeks: `src/desktop/InfoPane.tsx`, `ThreadDrawer.tsx`, `*PeekPane.tsx`; `src/mobile/MobileParticipantInfo.tsx` | `panel/` |
| Whispers: `src/desktop/WhispersView.tsx`, `src/mobile/MobileWhispers.tsx` | `sections/whispers/` |
| Agents: `src/desktop/AgentsView.tsx`, `src/mobile/MobileAgents.tsx` | `sections/agents/` |
| Boards: `src/desktop/BoardsView.tsx` | `sections/boards/` |
| Calendar: `src/desktop/CalendarView.tsx`, `src/mobile/MobileCalendar.tsx` | `sections/calendar/` |
| Docs: `src/desktop/DocumentsView.tsx` | `sections/docs/` |
| Library: `src/mobile/MobileLibrary.tsx` | `sections/library/`, which still renders the classic `MobileCalendar`; use the Calendar row's replacement there |
| Shipping: `src/desktop/ShippingView.tsx` | `sections/shipping/` |
| Observability: `src/desktop/ObservabilityView.tsx` | `sections/observability/` |
| Convene: `src/desktop/ConveneView.tsx`, `src/mobile/MobileConvene.tsx` | `sections/convene/` |
| Me: `src/desktop/MeView.tsx`, `src/mobile/MobileMe.tsx` | `sections/me/` |
| Mobile helpers: the rest of `src/mobile/` | Keep what `src/next/` imports, such as `useSwipeBack.ts`; delete the rest with the last screen that uses it |
| Classic components the redesign still renders: `src/components/Message.tsx`, `AgentEditor.tsx`, `EventEditor.tsx`, `DocumentEditor.tsx` and the rest it imports from `@/components/` | None; move them onto the new tokens or rebuild them, by DESIGN.md |
| Admin console: `src/admin/` | None; build from DESIGN.md |
| Public web shell: `src/web/WebShell.tsx` | None; build from DESIGN.md |
| Classic styles: `src/styles/globals.css` (imported by `src/main.tsx`), the fonts and boot colors in `index.html`, `tailwind.config.ts`, `postcss.config.js` and their packages | None; delete or replace once nothing uses them |

The marketing site in `website/` is not part of the renewal.

## Done when

- `src/desktop/`, `src/styles/globals.css`, `tailwind.config.ts` and `postcss.config.js` are gone, and `src/mobile/` holds only modules that `src/next/` imports.
- `src/next/styles/tokens.css` has no legacy token remap, and nothing uses the `nx-legacy` class.
- opgginc's `src/next/AGENTS.md` is ported beside the code, without its "Isolation" and "Fork-only data" sections.

Then delete this file and the "Design renewal" section of AGENTS.md, and ask the maintainer to merge the branch into `main`.
