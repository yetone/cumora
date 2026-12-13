# AGENTS.md

- Read [DESIGN.md](DESIGN.md) before you build, change or review UI.
- Run the checks in [CONTRIBUTING.md](CONTRIBUTING.md#before-you-open-a-pr) before you open a PR.

## Design renewal

The `design-renewal` branch replaces the app UI with the redesign from [opgginc/cumora](https://github.com/opgginc/cumora), a private fork whose new UI lives in `src/next/`. The branch is versioned 0.20.0 and ships as v0.20.0. The rules below hold for every change on it.

- Keep every feature. No commit removes or breaks one, even for a while. A classic screen keeps working, hosted inside the new shell if needed, until its replacement does everything it did on desktop and on a phone.
- Delete the old design instead of keeping it. The stage that lands a replacement deletes the classic code it replaces. Leave no `legacy/` or `classic/` copy, no commented-out code, and no switch back to the old UI.
- Fix a classic screen that is not replaced yet in its classic markup and classic CSS variables. Move it to `nx-` classes only in the stage that replaces it. Its colors and font come from the legacy remap in `src/next/styles/tokens.css`, so fix a wrong color there, not in the screen.
- New screens navigate through `src/next/router.ts`; only classic screens write the navigation state in `useApp`. The stage that replaces the last classic writer of a `useApp` navigation field deletes that field.
- Design each screen in the look that opgginc/cumora's `src/next/` actually ships ([DESIGN.md](DESIGN.md)). Show the maintainer three designs, build the one they pick, then compare it part by part with the same screen in opgginc/cumora's `src/next/` and keep the better code. Start the next screen only after the maintainer approves the last one.
- Take no fork-only features, except the ones the maintainer asked for: the chat-list categories, and the room panel's Routines and Members tabs (built on this repo's calendar and room APIs). Leave out calls to the fork's own API (`/fork/...`, served by `server/src/fork/`) and the fork's Modern/Classic choice (`designPref.ts`, `auth/DesignChoice.tsx`). If a screen needs a server change, ask the maintainer first.
- The app gains a Korean locale on this branch. Every string a renewed screen shows has English, Simplified Chinese and Korean text.
- opgginc's `src/next/AGENTS.md` explains its code. Do not follow its "Isolation" and "Fork-only data" sections: they protect a classic UI and fork data that this repo does not keep.
- Keep opgginc's paths and names (`src/next/`, `nx-` classes), so fork code drops in wherever it wins the comparison.
- Take one stage of [docs/DESIGN_RENEWAL.md](docs/DESIGN_RENEWAL.md) at a time and follow its steps.

### Branch and version

- Work in a local git worktree on a branch from `design-renewal`. When the maintainer approves a stage, merge it into `design-renewal` locally. Open a pull request only when the maintainer asks for one.
- Push `design-renewal` whenever it changes. Push no other branch unless the maintainer asks for it.
- Bring `main` in with `git merge origin/main`, never a rebase. When `main` changed a classic file that this branch has deleted, apply the change to the screen that replaced it. Keep the version at 0.20.0.
- Do not create or push a `v*` tag: a tag publishes a desktop release. The maintainer releases v0.20.0 after this branch merges into `main`.
- When every item under "Done when" in docs/DESIGN_RENEWAL.md holds, delete that file and this section, then ask the maintainer to merge the branch.
