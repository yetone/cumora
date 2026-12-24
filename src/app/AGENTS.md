# `src/app/`: rules for changing it

`src/app/` is the app's whole UI: the signed-in shell (`AppShell.tsx`), its sections, the room panel, the screens before the app (`auth/`), the admin console (`admin/`) and the notifications (`notify/`). [DESIGN.md](../../DESIGN.md) decides how each screen looks and behaves; this file says how to change the code without breaking the feel.

## Smoothness comes first

The app must feel native. Every animation runs at the display's full frame rate, on phones and in the desktop app. A change that makes motion stutter is a regression even when it is otherwise correct, so treat jank like a failing test. DESIGN.md's Motion rules hold; on top of them:

- Nothing that runs every frame reads layout. The one accepted read is a notice run closed from under its list (`chat/NoticeRun.tsx`): after that click it measures the row once more in the next frame, because the list draws the rows its new scroll shows a frame later and no observer reports that move. It reads once per click, never per frame.
- A screen, sheet or drawer slides on the compositor: by a CSS transition (`PushStack`, the recent rooms panel) or by a whole `transform` in framer-motion (`SHEET_SLIDE`), never by its `x` or `y`, which the page's thread moves. What slides in renders meanwhile and holds that thread for several frames. Work that would hold up a slide a finger has just let go of waits for `afterFrame` (`hooks.ts`).
- Anything that expands draws its content at once and fades it in with `nx-rise`. Never animate height, and never use framer-motion's `height: 'auto'`.
- The agents' mascots (`avatar/`) are the one exception to DESIGN.md's list of what may animate: they rewrite SVG attributes in every drawing, because that is the animation. Keep their cost bounded: one loop for all avatars (`avatar/director.ts`) at 30 drawings a second, no React render per drawing, and no write to a part that is hidden or does not change. Nothing is drawn for an avatar off screen or under another screen, nor right after a touch or Back, when a screen may be moving.
- Give a scroller a standard scrollbar: `nx-scroll`, or a `scrollbar-width` of its own. The `::-webkit-scrollbar` rules in `styles/tokens.css` reach any scroller without one, and Chrome paints those on the main thread at every scrolled frame. Nothing inside a scroller, hidden or not, reaches past its edge: the overflow adds a scrollbar that comes and goes with the rows a virtualized list mounts.
- A list that can grow past a screen is virtualized, with memoized rows that select their own slice of a store. A conversation (a room's transcript, a reply thread) scrolls in `chat/ChatScroller.tsx`, which keeps its scroll through `@tanstack/react-virtual`; every other list, the chat list included (`chat/Sidebar.tsx`), uses `react-virtuoso`. A new message, a streaming reply or a reaction re-renders one row, and a store update that does not change the list re-renders none.
- Before you hand it over: scroll a long room, open and close the keyboard, drag a room, and record a performance trace (no long tasks, frames at 16.7 ms or better). Check a phone change on a real device, not only in a desktop browser.

## Every layout and action, on three screens

Design and check every layout and action on a phone, an unfolded foldable or tablet, and a PC.

- The layout follows `useIsMobile()` (`lib/utils.ts`): the native apps and windows narrower than 768px get the phone shell (`PhoneShell.tsx`, `TabBar.tsx`), everything else the desktop shell with the rail.
- A phone shell 600px or wider, on a screen whose shorter side is 600px or more, is a split screen (`useSplitScreen()` in `splitScreen.ts`): an unfolded foldable or a tablet, upright or on its side. Chats keeps the list beside the room there, and the tab bar lies under the list. The rule reads the screen's shorter side, not the window's, so a phone on its side stays one column and a keyboard that shortens the window does not end the split.
- Touch behavior follows `useCoarse()` (`(pointer: coarse)` in CSS), not the width. A browser on a tablet or an unfolded foldable 768px or wider lands in the desktop layout with a coarse pointer, so the desktop layout needs no hover-only or drag-only action and 44px targets on touch too.
- An action on one screen needs a way to do it on the others: a mouse drag needs a long-press menu entry on touch, a hover reveal needs a tap path. The one exception is resizing a column (`components/ResizeHandle.tsx` with `lib/useResizableWidth.ts`): it is mouse-only, and touch screens keep the default widths.

## Haptics

The native apps vibrate only where it tells the user something. Use `haptic(kind)` from `haptics.ts`, never `@capacitor/haptics` or `lib/native.ts` directly. It plays through `@capacitor/haptics` on iOS and Android and does nothing on the web and in the desktop app. The chat list's pull to refresh and row swipe (`@/mobile/PullToRefresh`, `@/mobile/SwipeableRow`) still play `lib/native.ts`'s `selectionHaptic` and `tapHaptic`; move them to `haptic()` when you change them.

| Kind | When |
| --- | --- |
| `press` | A tap on an element marked `data-haptic`. Only the touch layer fires it. |
| `hold` | A press turned into a hold: a long-press menu, a drag lift. |
| `threshold` | A swipe reached the point where letting go acts, such as a message swiped far enough to reply. |
| `sent` | A message leaves: the composer sends it, or a failed one is retried. |
| `received` | Someone else's message arrives in the room on screen. |
| `success` / `error` | An action the user waited on (its button shows busy) finished or failed. |

- Touch haptics are opt-in. The touch layer (`bindPressHaptics`, bound once in `AppShell`) plays one `press` per tap on an element marked `data-haptic`. Mark only places the screen answers late or barely: a room, a section of the tab bar or the rail, the viewer's avatar, a list row that opens its detail, a reaction chip. A click on every button was too much.
- A finger that lands inside a scroller may be starting a scroll, so its `press` waits for the tap's click. Moving more than 8px, a `pointercancel` or a `hold` ends the touch silently, and so does a lift without a click.
- `received` is the only haptic without a touch. `useReceivedHaptic` in `chat/ChatView.tsx` plays it on the live `message.new` event for someone else's message in the room on screen, while the app is visible and the room is not muted, at most once every 2 seconds. Opening a room and the catch-up after a reconnect play nothing.
- Fire `hold`, `threshold`, `sent`, `success` and `error` at the interaction, in the handler that changes the screen, never in a store or an effect. `useHold` fires `hold`, the row swipe (`useSwipe` in `hooks.ts`) fires `threshold`, and `ConfirmDialog` fires `success` or `error` for its action.
- Nothing vibrates for scrolling, typing, hover, opening or closing a sheet, store updates, timers or a copy that worked.

## Native shells

- Android's WebView shrinks the layout viewport when the keyboard opens; iOS (Capacitor `Keyboard.resize: 'none'`) does not. Lift bottom-anchored UI by `var(--nx-kb)`, which is the keyboard height on iOS only. Never read `--kb-height` directly.
- The bottom safe area can be 0 on Android with gesture navigation; do not rely on it for spacing.
- Android's Back key reaches the page as `cumora:hardware-back` (`HARDWARE_BACK` in `hardwareBack.ts`). The shell (`useShellRoute` in `router.ts`) answers it by closing the panel's top item, then leaving the screen, then the section. Anything that covers the screen and closes on Escape claims Back first with `claimHardwareBack`, as every `Dialog` and the image viewer do. The newest claim answers first.

## Building blocks

- `router.ts`: the URL is the state. Build links with `href` and `withRoute`, move with `navigate(to, { replace, mark })`, `goBack(fallback)` and `linkClick`, and read with `useRoute()` or `getRoute()`. The room panel's stack lives in the URL (`openPeek`, `popPeek`, `jumpPanel`, `closePanel`). A screen marks a history entry with `navigate`'s `mark`, never with module state.
- The router also remembers the room the chats screen showed last (`selectedRoom()`), which the rail's Chats link reopens, and the room a person can see (`roomInView()`). Only `roomInView()` may mark messages read. `useApp` (`stores/app.ts`) holds composer state only; keep navigation out of stores.
- A phone screen pushed over another is a `PushStack` (`@/mobile/PushStack`): the top one slides in and follows a swipe to the right (`@/mobile/useSwipeBack`), and the one under it is inert. With `split`, as Chats on a split screen, the two lie side by side in the same elements, with no slide and no swipe, and both stay live; a screen that folds or unfolds remounts neither. A gesture inside it that takes sideways swipes (the row swipe in `swipe.ts`, the recent rooms swipe in `chat/recent.ts`) listens natively on its own element, picks its direction at the same `DIRECTION_THRESHOLD`, and stops the propagation of the moves it takes: React runs its handlers at the root, too late to keep the pushed screen still. The recent rooms swipe leaves a swipe that starts within `EDGE` of either side to Android's back gesture, and stops the hold of the row under the finger with `cancelHold`.
- `ui/primitives.tsx`: `IconButton`, `Segmented`, `Switch`, `Menu` and `useMenu`, `PopButton`, `Dialog`, `Kbd`, `Spinner`, `Portal`, `TooltipLayer` and `useTooltip`, `useCoarse`, and the framer presets. Also `ui/Avatar.tsx`, `ui/icons.tsx`, `ui/Combobox.tsx`, `ui/DateTime.tsx`, `hooks.ts` (`useNow`, `useHold`, `useSwipe`, `afterFrame`, `useLastPresent`, `useListLoad`, `openPalette`) and `format.ts` (dates in the viewer's time zone). A question before an action is `ConfirmDialog` in `chat/RoomDialogs.tsx`; never `window.confirm`, `prompt` or `alert`.
- framer-motion 11 never releases a `layout`, `layoutId` or `drag` element that unmounts inside an `AnimatePresence` child, so that presence never finishes its exit and leaves an invisible layer over the page. Put such an element that mounts and unmounts while its screen stays inside `<PresenceContext.Provider value={null}>`, as `Segmented`'s pill does.
- `avatar/`: an agent's mascot, whose ids are in `shared/mascot.ts`. `mascot.ts` draws it as text, and what that file imports stays free of the DOM and of `@/`, so the server can draw it too. It copies the outline and the colors of `ui/Mascot.tsx`, and `tests/mascot.test.ts` fails when the two differ. The numbers in `motion.ts` are measurements of a video: never round or tidy them.
- A section owns its folder, `sections/<name>/`, with its stylesheet. `AppShell.tsx` picks a desktop section from the route and `PhoneShell.tsx` a phone one.
- CSS: every class starts with `nx-` (`nx-<section>-*` inside a section). The tokens and the base reset live under `html.nx` in `styles/tokens.css`, and `index.html` puts `nx` on `<html>` before the first paint. Write no global selector outside `html.nx`. A screen imports its stylesheet before `./document`, so `ui.css` wins the ties.
- Strings go through `useT()` from `@/lib/i18n`. English (`locales/en.ts`) is the source; `zh-CN.ts` and `ko.ts` carry every key it has, so a new key needs both translations in the same change. Delete a key in every locale when its last use goes. Strings hold no markup.
- zustand v5 compares selector results by identity: a selector that builds an object or an array needs `useShallow`, or the component re-renders forever.

## Before you hand a change over

1. The checks in [CONTRIBUTING.md](../../CONTRIBUTING.md#before-you-open-a-pr) pass.
2. The change works on a phone, an unfolded foldable and a PC, in light and dark, in English, Simplified Chinese and Korean.
3. The smoothness checks above pass on the device the change affects.
