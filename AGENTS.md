# AGENTS.md

- Read [DESIGN.md](DESIGN.md) before you build, change or review UI.
- Run the checks in [CONTRIBUTING.md](CONTRIBUTING.md#before-you-open-a-pr) before you open a PR.

## Design renewal

The `design-renewal` branch replaces the app UI with the redesign from [opgginc/cumora](https://github.com/opgginc/cumora), a private fork whose new UI lives in `src/next/`. The branch is versioned 0.20.0 and ships as v0.20.0. The rules below hold for every change on it.

- Keep every feature. No commit removes or breaks one, even for a while. A classic screen keeps working, hosted inside the new shell if needed, until its replacement does everything it did on desktop and on a phone.
- Delete the old design instead of keeping it. The PR that lands a replacement deletes the classic code it replaces. Leave no `legacy/` or `classic/` copy, no commented-out code, and no switch back to the old UI.
- Fix a classic screen that is not replaced yet in its old style. Restyle it only in the PR that replaces it.
- Port the design from opgginc/cumora's `src/next/` instead of designing anew. Where it has no redesigned screen, build one from [DESIGN.md](DESIGN.md).
- Port the design, not the fork's features. Leave out calls to the fork's own API (`/fork/...`, served by `server/src/fork/`), the fork's Modern/Classic choice (`designPref.ts`, `auth/DesignChoice.tsx`) and its Korean locale (`locales/ko.ts`). If a screen needs a server change, ask the maintainer first.
- opgginc's `src/next/AGENTS.md` explains its code. Do not follow its "Isolation" and "Fork-only data" sections: they protect a classic UI and fork data that this repo does not keep.
- Keep opgginc's paths and names (`src/next/`, `nx-` classes), so later changes there port as file copies.
- Take one row of [docs/DESIGN_RENEWAL.md](docs/DESIGN_RENEWAL.md) per PR and follow its steps.

### Branch and version

- Start renewal branches from `design-renewal`, and open their PRs against it.
- Bring `main` in with `git merge origin/main`, never a rebase. When `main` changed a classic file that this branch has deleted, apply the change to the screen that replaced it. Keep the version at 0.20.0.
- Do not create or push a `v*` tag: a tag publishes a desktop release. The maintainer releases v0.20.0 after this branch merges into `main`.
- When every item under "Done when" in docs/DESIGN_RENEWAL.md holds, delete that file and this section, then ask the maintainer to merge the branch.
