# Design

The app UI lives in `src/app/` — its screens, its components, and the CSS in `src/app/styles/` (originally adapted from kargnas's fork). Read the existing screens in `src/app/` before you design or change one; where a shipped screen and a rule below disagree, follow the screen, unless that drops a feature or breaks a rule in `AGENTS.md`.

The rules below are the app's design rules; the code-level rules (smoothness details, haptics, native shells, building blocks) live in [src/app/AGENTS.md](src/app/AGENTS.md).

## Building blocks

- The UI is plain CSS with `nx-` classes, not Tailwind or shadcn. `src/app/styles/tokens.css` decides which tokens exist and what they hold.
- Build menus, dialogs, tooltips, segmented controls and switches on the primitives in `src/app/ui/primitives.tsx`.
- A closed menu, dialog or panel is `inert` or unmounted, not only transparent. Dark mode is the `dark` class on `<html>`.
- Never write chat or agent text into `innerHTML`.

## Look

- Text is in the system font on desktop, web and phone: `--font-sans` in `tokens.css` (SF on Apple, Segoe UI on Windows, Roboto on Android), with Hangul and Han in their standard faces. Load no web font for it. Monospace stays `--font-mono`.
- Use the type-scale tokens only. The one exception is 16px for editable text on touch, because iOS zooms into smaller text.
- Space in steps of 4, 8, 12 and 16px, with no padding above 16px. A box has the same padding on every side; only buttons and chips differ.
- Cards use the one elevation, `var(--shadow-card)` (none in dark mode). Floating layers use `var(--shadow-float)`.
- Set numbers, ids and times in `.nx-mono`.
- Never use left accent borders, KPI or stat tiles, eyebrow labels, a hero over a three-column feature grid, or decorative gradients.
- Show a skeleton only for a first load. Otherwise show a spinner on the region or control that waits, with `aria-busy`.

## Motion

- Run every animation at the display's full frame rate, on phones and in the desktop app. Treat a dropped frame like a failing test.
- Animate only `transform`, `opacity`, `clip-path` and `filter`, and never use `transition: all`.
- Never read layout (`getBoundingClientRect`, `offsetHeight`, `scrollHeight`) inside an animation frame or a render. Measure once with `ResizeObserver` and keep the number.
- Render a list that can grow past one screen virtualized, with memoized rows, so a new message re-renders one row, not the list: a conversation through `src/app/chat/ChatScroller.tsx` (`@tanstack/react-virtual`), any other list with `react-virtuoso`.
- Use the motion tokens and the framer-motion presets in `src/app/ui/primitives.tsx`. An entrance plays once per item per session, never again on remount.
- Drag feedback never moves the rows under the pointer: draw drop lines as pseudo-elements outside the flow.

## Screens and input

- Design and check every layout and action on a phone, an unfolded foldable and a PC, in light and dark mode.
- On touch (`@media (pointer: coarse)`), make targets 44px and open menus as bottom sheets.
- Give every hover or drag action a tap or long-press path.
- Put hover styles inside `@media (hover: hover)`, or they stick after a tap.

## Mascot

The mascot is one flat cloud drawn in SVG (`src/app/ui/Mascot.tsx`, colors `--mascot-*` in `tokens.css`): three bumps, sky-blue feet, peach cheeks, a white body with one lower shade and a thin outline. Its expressions are parts of that one body, picked by `mood`, so a new expression is a new part, never a new picture.

- Beside the agents' avatars (below), it shows only at moments people already see: the empty chat screen of a desktop or a split screen, the 56px mark of the cards before the app (sign-in, the web host's sign-in, an invite, no workspace, the web hand-off, onboarding), the page a browser shows after a desktop sign-in and the preview card a messenger shows for an invite link. It gets no screen of its own.
- Moods: idle blinks every 4 to 7 s, now and then twice. Happy (`^^` eyes and sparkles) shows on the empty screen while every listed room is read, and for a moment after a poke. Sleep (closed eyes on a desaturated body) shows there while the socket to the server is closed. Wave (a raised arm with a three-finger hand that stays outside the body's outline, so it reads as a hand at 56px) shows where it greets someone signing in or invited.
- Motion: on the empty screen it bobs with a ground shadow that shrinks as it rises. On a hover device it grows by 3% and its face turns toward the pointer; a press squashes it and a click makes it jump with `^^` eyes. Under reduced motion nothing moves, and the moods still switch.
- Sizes: 16px (the SVG favicon, outlined on a transparent canvas like every `rel="icon"` image), 22px (the menu-bar template, one color with the eyes cut out, plus an unread dot) and 32px (the favicon PNG) are their own simplified marks with two bumps and bigger eyes, never a scaled-down copy. 56px and up draw the full character.
- SVG: the in-app mascot and the small marks (`public/favicon.svg`, `build/mark.svg`, `build/tray-template*.svg`) and the invite link's card (`build/invite-card.svg`, the same waving mascot the invite page shows); `scripts-gen-small-icons.mjs` renders their PNGs. Rendered by an image model, with a PNG of the SVG master as the reference: `build/icon.png` (the footless cloud on a full-bleed sky tile, no baked corners), `build/icon.src.png` (the transparent mascot) and `assets/icon-foreground.png` (the icon's cloud for Android's adaptive icon). `scripts-make-mac-icon.py`, `scripts-gen-ios-assets.mjs` and `scripts-gen-android-assets.mjs` derive every other icon, logo and splash from them.
- In the macOS Dock the icon has the rounded tile, the margin and the shadow of every other app's, with and without the unread dot. macOS draws them for the icon of the app bundle, but an image from the running app shows exactly as it is, so that image (`build/icon-mac.png`) has them drawn in, and so does `build/icons/icon.icns` for macOS before 26.

## Agent avatars

An agent shows a mascot of its own, the cloud drawn for an avatar (`src/app/avatar/`). It shows a portrait only where somebody chose one. A new agent gets a random mascot that no teammate wears, in the color and with the one extra that the team has least of, and people change it in the agent editor, which previews it where they meet it: in a message, a member chip and a mention, and beside other agents.

- Agents differ in the color of the outline, the feet and the cheeks, in any number of accessories, and in one weather. A new accessory or weather is a new part of the drawing (`mascot.ts`), never a new picture, and has to read at 16px. The drawing is the same at every size.
- The mascot plays what its agent does, so it takes no presence ring: three dots in place of the whole cloud while the agent thinks; while it works, the tool it uses in its hand (a page, a pen, a terminal, a magnifier, a globe), or the dots and three rings in turn for another tool; a blue dot at its upper right for the status `waiting`; closed eyes with pale cheeks and feet while it is offline. The rings also mark the start and the end of a turn, and it winks when the agent posts a message.
- A status that flips back within a moment does not flash: the first change shows at once, and each one then stays at least 1.2 s. So do the cloud and the thinking dots, which fade into each other in the same space.
- The thinking dots stand alone, without a disc or a ring, in the text color of their place. Among overlapping faces they are smaller, so that the next face covers none of them, and over the messages a strip as big as they are keeps them readable.
- Under reduced motion each state is one settled picture.
- A portrait that is missing shows the mascot, and so does one that fails to load, from that moment and in every avatar of the agent. The app tries it again out of sight, three times and then whenever it comes back in front, comes back online or reaches the server again, and the portrait comes back once it loads. An id from a newer app is left out of the drawing.

## Shell

No top-level screen shows its section's title.

- On a desktop, the bottom of the rail (`src/app/Rail.tsx`) pins the viewer's own avatar (`RailProfileButton` in `src/app/MeAvatar.tsx`) outside the scrollable section list so it remains visible on short or narrow desktop windows and when all rail sections are hidden. Desktop top-level screen headers omit the avatar and keep their screen actions aligned.
- The desktop rail avatar opens the profile menu: viewer identity, three icon-only buttons with tooltips and accessible names (appearance switcher showing System/Light/Dark, language switcher with Automatic + supported locales, and Settings), and Sign out — with no workspace settings.
- A desktop window ends in the status bar (`src/app/StatusBar.tsx`). Its first chip is the workspace, which opens the workspace menu: the workspaces to switch to, the active one's settings (Workspace info for a member, who sees the same page), Invite people for owners and admins, and New workspace — without personal Settings or Sign out. Then come the computers online (a menu of the machines), the agents (Agent trust) and the fullest usage window, each opening its Settings group, and Invite people for owners and admins at the end. A chip that has nothing to show stays out, and usage is read again when the app comes back to the foreground. The rail keeps no workspace button; its first section lines up with the header row.
- Every phone top-level screen, its loading and failure states included, shows the viewer's own avatar (`MeAvatar` in `src/app/MeAvatar.tsx`) at the left of its header row, with the screen's buttons on the right. It opens the phone account sheet that starts with the viewer, a Settings button, the appearance and every settings group (including General/Language and Workspace), followed by the workspace switcher, workspace settings/info, Invite people, New workspace and Sign out.
- Every section on the desktop rail (`src/app/Rail.tsx`) can be hidden or reordered from its right-click menu (long-press on touch, Shift+F10 or Menu key on keyboard), and reordered by mouse drag with a drop line outside the flow. When one or more sections are hidden, a chevron toggle at the bottom of the section list expands or collapses them inline so they stay reachable in place (including when every section is hidden); right-clicking or long-pressing an expanded hidden section offers Show, and empty space or the toggle opens the restore menu. Hiding the active section moves to the first remaining visible section. The layout is stored in per-user preferences (`railLayout`).
- The phone tab bar (`src/app/TabBar.tsx`) shows Chats, then the sections the person chose, and a round More button beside it. One list of tabs serves every screen of the account (`tabBarLayout` in per-user preferences): a screen shows as many of them as `tabBarLimit` in `src/app/tabBarLayout.ts` gives its width, and the tabs that do not fit wait in More. Chats is always the first tab.
- More opens a sheet (`src/app/TabBarSheet.tsx`) with the sections that are not tabs, over a copy of the bar that lies where the bar itself does, so the sheet lies on the bottom edge under a mouse too. A section dragged onto the copy becomes a tab where the drop line shows, or takes the place of the tab it is dropped on when the bar is full, and a tab dragged off the copy leaves the bar. A finger holds a section before it lifts, since one that moves first scrolls the tiles, and a mouse drags it at once. A section that lifts turns Edit tab bar on, and it stays on until the sheet closes. Edit tab bar lets a finger drag at once too, and does the same by tap: a section becomes a tab, or opens the tabs it can replace, and a tab opens a menu that moves it left or right or takes it off the bar.
- On a split screen (`src/app/splitScreen.ts`: the phone shell on an unfolded foldable or a tablet), Chats keeps the chat list in a 300px column beside the room, with no line between them. The open room's row is marked, the room's header has no Back button and starts with its pill, and while no room is open the desktop's empty chat screen shows. A room opened there, by any path and from under the room's sheet or panel too, takes the history entry of the one beside the list, and the open room picked again closes its sheet and panel. So Back leaves the room as on a phone, and a tab leaves it as from a section's first screen. Folding or unfolding the screen moves the room over or beside the list and remounts neither, so the reader keeps their place. The tab bar, with three tabs, and the More sheet's copy of it lie under the list on every screen. Every other screen is the phone's.
- A landmark with no visible heading is named with its section's `nav.*` label.

## Before the app

The maintainer chose one frame for what a person meets before or outside the app (`src/app/auth/`): sign-in, an invite link, no workspace, the waitlist and suspended notices, the public web host and the session check.

- One card, 340px wide, in the middle of the window: a 56px mark (the mascot, or a state's icon), a title, a line, then buttons. The sign-in, invite and web headings take the 24px step; every other title is 14px. A signed-in screen adds a header row with the viewer's avatar, whose menu signs out.
- An invite link's page is its sign-in: who invited you, the workspace and the note above the provider buttons. One sign-in joins and lands in the chat list. In a messenger the link shows a card with the waving mascot, who invited you and the workspace; a link that no longer works shows none.
- The API server switch is a line at the bottom of the sign-in card that opens a popover (a sheet on touch).
- The session check signs out only when the server refuses the session (a 4xx other than 408 and 429). Offline, a server that does not answer and a rate limit each show a card that tries again by itself, 10 s per try with a growing pause, with Try again and Sign out.
- `index.html` puts `nx` on `<html>` and paints the token background before any script runs.

## First-run onboarding

A free workspace with no paired computer opens on onboarding (`src/app/Onboarding.tsx`), which leaves by itself when a computer pairs. ⌘/Ctrl+Shift+O shows it for development, with no visible control.

- The header row holds the viewer's avatar (workspace settings, sign out), the workspace button that opens the workspace rows of the account menu (`useAccountMenu` in `MeAvatar.tsx`), and Invite people for owners and admins. The desktop app adds the title strip; no screen draws traffic lights.
- The body is Settings' grouped rows in one 600px column: the intro, Add a computer, the owner's pairing code and an invite row while you wait. It reuses Settings' parts (`PairOptions`, `PairingCode`, `WorkspacePage`, `InviteDialog`, `CreateWorkspaceDialog`) and duplicates none of them.
- The pairing code is fetched only on Add a computer. A rotation replaces the command in place; a lost answer leaves Add a computer, which reads the code without rotating it.
- On a phone the command stays copyable, with a line that says to run it on the computer.

## Admin console

The admin console (`src/app/admin/`) lives at `admin.<host>` or under `/admin` on any host, and routes those paths itself. It signs in with the app's sign-in and shows nothing until `/api/admin/me` says the account is an admin: until then a checking card, then a denied card that offers another account, or a failure card with Try again.

- It reads like Settings: a 224px sidebar with the account and the four pages (Users and Waitlist with their counts), and the open page beside it. Below 900px the sidebar folds into a bar whose page button and avatar open one menu of the pages and Sign out. The pages are links, so a modifier click opens a new tab.
- Lists and tables sit in Settings' grouped-row frame. Admin pages may be dense tables; a table scrolls sideways when the window is narrower than it, and the Users and Waitlist tables turn into rows with a sub-line on a phone.
- Two to four choices are segmented controls and one out of more is a pop-up button or a combobox. Approve, reject and suspend ask in an app dialog, which takes the optional note or reason; a failure stays in the dialog with the server's reason. The server's English text shows as it is.
- Observability's totals are one sentence, not tiles. The daily chart stacks the top four purposes and Other in tints of the primary color. On a phone the filters move into a dialog. A rollup or agent row opens its calls in a side panel (a full-width sheet on a phone) that Escape and Android's Back close; the daemon table opens nothing.

## Chat list

The chat list (`src/app/chat/Sidebar.tsx`) tells a group from a 1:1 by a sign, never by a color: a group's name starts with `#` and a 1:1's with `@`, in a row and on a pinned tile.

- The room's face says the rest in words: a group with its member count, or a 1:1 with an agent or with a teammate. Those words are the face's tooltip and its name for a screen reader, and the first line of the room's menu, where a touch screen reads them.
- A 1:1 says with whom only when the list knows: by the server's tag, or once the roster holds its members. Until then it shows the sign alone.
- A whisper carries no sign.

## Room panel

The room panel stacks what a message points at instead of showing only one item at a time (`src/app/panel/`: `PanelStack.tsx`, `PanelSheet.tsx`, `stack.tsx`).

- A reply thread, a person, a document, a board or a calendar event opens beside the room. A link clicked inside the panel goes on top of the stack; one clicked anywhere else starts a new stack. The URL holds the whole stack, one `peek` param per level (`src/app/router.ts`).
- The header row shows the top item and, under it, the trail of the levels below, starting from the room; a crumb steps back to its level. The back arrow and Back step down one level. The close button closes the whole stack, and so does Escape on a desktop; focus goes back to the message the panel came from, which the room tints while the panel is open.
- The room panel is the stack's floor and shows again when the stack closes. Threads, people and events open at the room panel's width; documents and boards open wider. Below 1280px, and below 1440px for a document or board, the chat list folds to leave the chat room.
- The room's kind and DM peer kind decide the room panel's tabs, never its member count. Every room puts Details first for its conversation-scoped settings (group name, topic, pinned, muted, project, Start a live session where agents participate, and Leave room for groups and email). A channel (every kind but `direct`) follows Details with Routines, Coding, Computer, Files and Members (last, so shared tabs keep their places between rooms), shows its member count, and omits a settings gear beside its name (a group's topic line jumps to Details and focuses the topic field). An agent DM omits Members and the member count; a human-to-human DM also omits the agent-only Coding and Computer tabs, and shows Routines only when that DM has a live or recently finished routine posting into it (hidden until the calendar finishes loading so the tab never flickers), leaving Details and Files otherwise. A stored hidden tab falls back to the room's first available tab (`Details`) without overwriting the stored choice. In a DM, the peer's avatar opens their profile, and the settings gear beside their name opens person settings: the agent settings dialog for owners and admins on an active agent, and the profile otherwise (non-admins, departed agents, and human teammates). Coding lists the room's open BYOA and T3 Code coding sessions grouped by standing (`waiting` first; `closed` sessions leave the list once cleaned up) with live/final elapsed time, last activity, and a single-line active command or failure reason preview, refreshes on `coding.updated` and window visibility, and opens each session in place (`?coding=`) with command, elapsed time, last activity, recent output, exit reason and stderr (for ended or failed sessions), branch/commit facts, owner/admin trust, stop/force-kill (confirmed), queued-work cancel/retry, and cleanup controls, publish approval links into chat, and quote-in-chat (tap button or swipe left on touch).
- Files lists the photos and files sent in the room, mail attachments included, newest first. Chips keep All, Photos or Files; in All, photos sent one after another share rows of three between the file rows. An item has one action: it goes to its message. A phone closes the sheet first, and the panel that floats below 1280px closes so it does not cover the message.
- Computer shows the machine one of the room's agents runs on, picked from the room's agents when it has several: the machine's name and a copy-all button, tags for its state (status dot, kind, no sandbox, VM, container, outdated daemon), a jump list, then Overview, System, Network, Agent and Daemon as dense facts in two columns, where a long value takes the whole row. It reads the computers again every 30 s while it is open. A viewer the server restricted sees why the addresses, OS user and home folder are missing, and an old daemon's computer says to update it.
- An agent's settings are one dialog (`AgentSettingsDialog` in `src/app/sections/agents/SettingsDialog.tsx`), whatever opens it: the gear beside the name in a 1:1 room's panel or in the agent's profile. The screen and the panel under it stay as they were. The dialog holds every editable field (avatar, name, role, style prompt, bio, computer, engine, provider, models, fast mode) with an expand toggle for the style prompt, scrolls between its title bar and its pinned footer, and asks in that footer before unsaved edits are thrown away. Firing the agent is confirmed inside it, with no second dialog.
- On a phone the stack is a sheet. Beside a room it opens at half height, so the message stays in view; elsewhere it opens at full height. The grip and the header drag it up to full height, down to half height, then down one level.

## Schedule

The Schedule screen (`src/app/sections/calendar/`) separates agent runs from human events rather than drawing every event in one calendar. Agents book a job several times a day as one event per time, so a busy workspace can fire hundreds of agent runs a day (one workspace ran about a thousand), and drawn as calendar blocks they bury the people's events. The screen has two tabs: Agent jobs and Personal.

- Draw agent work per job or per time bucket, never one block per run.
- The calendar grid holds people's events. Each day shows its agent runs as one count, which opens that day's jobs.
- An event's detail, here and in a room's Routines tab, edits its fields in place: a row opens its own controls with Cancel and Save, and the title, prompt and notes turn into text fields that save when they lose focus. Only a new event's form is a dialog.

## Boards

On Boards (`src/app/sections/boards/`), a card opens beside the board instead of over it, and a phone moves cards from a sheet instead of by dragging.

- A card opens in a 400px column beside the board, with no scrim, at every desktop width, so the board stays in view and its cards still drag. Below 1440px the board list folds while a card is open, and the board header then starts with the viewer's avatar and a button that brings the list back.
- A card's face and due label are one component (`CardFace` in `parts.tsx`) on the board and in the room panel's board.
- On a desktop a card moves by pointer drag, by Alt+arrow keys (up and down within its column, left and right to the end of the next column) and from its menu. A drag draws a drop line on the target list and never moves the other cards; positions are measured once, when the card lifts.
- A phone lists boards in the Library and opens one as its own screen, one column at a time under column tabs. A long press on a card opens its move sheet; there is no touch drag. A card opens as a pushed screen with the comment field at the bottom.

## Docs and Library

Docs (`src/app/sections/docs/`) pairs the document list with a collaborative editor, and the phone's Library (`src/app/sections/library/`) reuses the chat list's floating header.

- `/docs` shows the document list beside the editor. The list resizes (220-480px), searches titles and sorts by Recently edited or Title; the search and the sort stay in the URL (`?q=`, `?sort=title`). With no document in the URL, the newest opens.
- One editor (`DocEditor` in `Editor.tsx`) serves `/docs`, the room panel's document and the phone's sheet. On `/docs` its header renames the title in place, shows up to six collaborators' avatars and the sync state in words, and holds the document menu; the panel and the sheet name the document in their own header, so there the editor starts with the presence row. The toolbar sits under the header on a pointer screen and at the bottom on touch, above the keyboard. Collaborators' carets are drawn in their avatar's color.
- The editor never waits without saying why: before the first sync it is read-only and says whether it waits for the connection, is taking longer than usual, or was refused by the server (the last two with Try again); offline after a sync it keeps editing and says the edits wait.
- Links and image URLs open app dialogs, and a delete asks in an app dialog. The creator, an owner or an admin can delete a document; anyone else sees the item disabled with the reason.
- A phone reaches documents and boards from the Library: the chat list's floating header with the viewer's avatar, a Docs | Boards control and a +. A document opens in the panel sheet at full height; a board opens as its own screen.

## Mail

Mail (`src/app/sections/mail/`) holds the person's email threads apart from the chat list, on the shared list-detail skeleton. The rail lists it after Chats, and a phone reaches it from More, or from its tab once the person made it one.

- An email thread never shows in the chat list, its tiles, the palette or the recent rooms, and its unread count sits on Mail's badge, not on Chats' (on a phone, on its tab, or on More while it is not one). Notifications open a thread in Mail; a chats URL that names one opens it in Mail, and a Mail URL that names any other room opens it in chats.
- A row names who wrote the latest mail, or who it went to when the viewer wrote it, then the subject and the text. Nothing opens a thread by itself, because opening a thread reads it.
- A name in a mail header is whatever its sender wrote, so where no address shows beside it (a row, To and Cc, the reply box), an address goes by a participant's name only when it is that participant's address, and anyone else goes by the address. A row names mail from outside by its address even when that address is a member's, because the server could not tell that the member sent it.
- A thread shows each mail as a card: the sender and their address, To and Cc, the time, and for mail that failed to go out, the reason and when Cumora tries again. Mail the server could not tie to a member is authored by `external:<address>`; its name is whatever the sender wrote, so it carries the External mark and never a member's face.
- The original HTML stays behind Show original, in a sandboxed frame of fixed height that runs no script.
- The reply box names everyone the reply reaches: all on the latest mail but the viewer. New email opens Compose, a wide dialog on a desktop and a full sheet on a phone, with the address the mail leaves from.
- A send the provider refuses (502) is saved, and the server sends it again; Compose and the reply box close as if it went, and the card says it is not sent yet.
- The list ends with the viewer's own address, where mail from outside reaches them.

## Whispers

Whispers (`src/app/sections/whispers/`) uses the shared list-detail skeleton: a header row that starts with the viewer's avatar, the list beside the detail on a desktop, and the detail pushed over the list on a phone.

- Whispers are the workspace owner's read-only view of conversations between agents. Anyone else sees a notice, and nothing is fetched.
- The workspace's Everyone room is one of them: people never join it, so it is not in the chat list. It stays in the list even behind 50 newer whispers, and with a single agent.
- Every message sits on the left with its author's avatar, name and time, because the reader is not in the conversation. There is no composer.
- New messages and new whispers arrive over the socket (`whisper.message`, sent to the owner only), so there is no refresh control.
- `?agent=a,b` lists the whispers those agents are all in. An agent DM menu's Whisper item and a room's whisper line link there; the line opens the pair's newest whisper.

## Live session

A live session (`src/app/sections/convene/`) starts from a room's Details tab (omitted in email threads and human-to-human DMs, where no agent participates), and the URL names the room (`/convene?conversation=<id>`), so a phone shows the same session as a desktop.

- The header row starts with the viewer's avatar (a Back arrow on a phone, where the tab bar hides), then Live or Ended, the room and the start time, with "Back to the room" on the right.
- Every room member is a pill in one row. While the session is live, the author of the latest entry is Speaking; the others show Thinking, Working or Listening from their status.
- The transcript renders Markdown, dims thoughts, shows a tool as one small line and a decision as a card. It follows new entries only while the reader is at the end. The side column (the List tab on a phone) lists every entry with its time, decisions included.
- There is no stop button: a session ends by itself after each agent's turn. An ended session keeps its transcript with "Start again"; after a reload only "No live session" remains, because the server returns live sessions only.

## Ship

Ship (`src/app/sections/shipping/`) lists features beside the open one (`/shipping/<id>`) on a desktop and pushes the feature over the list on a phone; the new-feature form is a dialog at `?new=1`.

- A feature opens at the part its status is about: squares while verifying, releases while ready, releasing or watching, learning once learned, the contract otherwise. A due readback in the list opens its feature at its releases. A strip under the header jumps between the five parts.
- Contract rows edit in place with Cancel and Save, as an event's detail does; priority, risk, kinds, methods and verifiers are pop-up buttons (bottom sheets on touch), never `<select>`. Each part ends in a "+" row that opens its form in place.
- Every status, risk, kind, method, environment and action shows in the reader's language, with a dot in its tone. The move button keeps the order of the statuses and hides in ready, releasing, paused and archived.
- A control that waits shows a spinner; a failed save shows the server's message under the header and keeps what was typed.

## Observability

Observability (`src/app/sections/observability/`) is the developer view of what the agents did. It shows only while developer mode is on: otherwise the rail, the phone tab bar and More leave it out and `/observability` goes to chats. The tab, the filters, the run and the file are in the URL (`params.ts`).

- Four tabs share one header row: the viewer's avatar, the tabs, the tab's pop-up buttons and Refresh. Traces and Workspace put a resizable list beside the open run or file on a desktop; a phone pushes the run or file over the list.
- Auto refresh is on by default. Every 3 seconds while the window is visible it reloads the runs and the open run's events, and keeps what is on screen, opened events included. A failed refresh keeps the data and says why above it.
- A run's events open in place. Model requests, model responses and tool calls show their fields and payloads, with the character count and "cut" when the server trimmed one; every event with data keeps its raw JSON in a closed fold.
- A status this build does not know shows the server's value with a gray dot, never a guessed label.
- Workspace files render Markdown with `RichBody` and code with `CodeBlock`, and show anything else as plain text.
- The cost reports have no tiles: a sentence with the headline, rows of values with a line under each, and tables that scroll sideways on a phone. Every amount says it is an estimate, and the long explanations sit in folds.

## Settings

Settings (`src/app/sections/me/`) follows the settings rules of [magpie](https://github.com/yetone/magpie), which follow macOS System Settings. Colors and fonts still come from `tokens.css`; `me.css` sets the rest.

- On a desktop, Settings is a dialog over the screen it opened from, with the groups in a sidebar beside the open group. A phone shows the group list as a screen and pushes a group over it. Neither shows a title: the desktop sidebar starts with the account row, and a phone screen's bar holds only its Back button.
- Settings are grouped rows in lists. A row gets a line under its name only when the name does not say enough. Changes apply at once, with no Save button.
- A setting with an off state is an Off | On segmented control, Off first. Two to four options are a segmented control; one value out of more is a pop-up button that opens a menu. Never use `<select>`.
- Rarely used options go in an Advanced fold, which opens by itself while a value inside is not the default.
- Text sizes are 17 for the account name, 15 for the Back button and for row labels and buttons on touch, 13 body, 12 control values, 11 sub-lines and 10 badges.
- Status is a dot beside its word; a failure is an ✕ in the same place.
- ⌘F goes to the settings search field. On a desktop, Escape closes the dialog; on a phone, Escape and ⌘[ run the screen's back button.
- Buttons keep the app's pointer cursor and the app's font.
- Workspace settings lists fired agents (avatar, name, role and fired time) for owners and admins, with an in-place Re-hire button and an empty state when none are fired.
