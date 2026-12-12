# Design

The app UI follows what the redesign of [opgginc/cumora](https://github.com/opgginc/cumora) actually ships in `src/next/` as of commit `7ad3acd`: its screens, its components and the CSS in `src/next/styles/`. Read the same screen there before you design one here. Where the fork's shipped screen and a rule below disagree, follow the screen, unless that drops a feature or breaks a rule in AGENTS.md.

The rules below are the fork's own design rules, from its `src/next/AGENTS.md`. Port later changes to them into this file.

## Building blocks

- The UI is plain CSS with `nx-` classes, not Tailwind or shadcn. `src/next/styles/tokens.css` decides which tokens exist and what they hold.
- Build menus, dialogs, tooltips, segmented controls and switches on the primitives in `src/next/ui/primitives.tsx`.
- A closed menu, dialog or panel is `inert` or unmounted, not only transparent. Dark mode is the `dark` class on `<html>`.
- Never write chat or agent text into `innerHTML`.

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
