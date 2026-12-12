# Design

The app UI follows the redesign of [opgginc/cumora](https://github.com/opgginc/cumora) as of commit `7ad3acd`: its `DESIGN.md` and the design rules of its `src/next/AGENTS.md`. Port later changes to those rules into this file.

## Source

- Read the `design-frontend-sangrak` skill 0.9.1 ([kargnas/skills@fdd5749](https://github.com/kargnas/skills/tree/fdd57498056933c6026153222be604071f25b7c2/skills/design-frontend-sangrak)) before you build, change or review UI. Its rules apply unless this file or an `AGENTS.md` has a rule on the same point.
- The UI is plain CSS with `nx-` classes, not shadcn or Tailwind. Skip the skill's Stack section and map its Tailwind classes onto the same-named tokens.
- `src/next/styles/tokens.css` decides which tokens exist and what they hold. Where the skill or its transitions guide lists other values or more tokens, the file wins.
- The skill's transitions guide is a reference, not code to paste. Rebuild a recipe with the motion tokens, and build menus and dialogs on `Menu` and `Dialog` from `src/next/ui/primitives.tsx`.
- Do not carry the recipes' bugs over. A closed menu, dialog or panel is `inert` or unmounted, not only transparent. Dark mode is the `dark` class on `<html>`, not `data-theme`. Recipe 13's `cubic-bezier()` parser rejects the spaced values the recipe uses, and its reduced-motion guard does not stop its `requestAnimationFrame` loop. Recipe 32 writes `innerHTML`, so it never receives chat or agent text.
- Where the skill fetches the Vercel guidelines, fetch `command.md` at [`434b7f9`](https://raw.githubusercontent.com/vercel-labs/web-interface-guidelines/434b7f91364665f2f733b310ec54809bf8f37937/command.md) instead of `main`.

## Look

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
- Render a list that can grow past one screen with `react-virtuoso` and memoized rows, so a new message re-renders one row, not the list.
- Use the motion tokens and the framer-motion presets in `src/next/ui/primitives.tsx`. An entrance plays once per item per session, never again on remount.
- Drag feedback never moves the rows under the pointer: draw drop lines as pseudo-elements outside the flow.

## Screens and input

- Design and check every layout and action on a phone, an unfolded foldable and a PC, in light and dark mode.
- On touch (`@media (pointer: coarse)`), make targets 44px and open menus as bottom sheets.
- Give every hover or drag action a tap or long-press path.
- Put hover styles inside `@media (hover: hover)`, or they stick after a tap.
