# AGENTS.md

- Read [DESIGN.md](DESIGN.md) before you build, change or review UI, and [src/app/AGENTS.md](src/app/AGENTS.md) before you change code under `src/app/`.
- Run the checks in [CONTRIBUTING.md](CONTRIBUTING.md#before-you-open-a-pr) before you open a PR.

## Language

- Write every commit message in English: the subject, the body and the trailers. This holds for every commit on a branch, because each one reaches `main` as itself or inside the squash merge's message.
- Write PR titles and bodies, code comments, identifiers and docs in English.
- Other languages are fine in data: UI translations (see [docs/I18N.md](docs/I18N.md)), test fixtures, prompts, regular expressions and examples quoted in a comment or doc.

## Patch Log

### 2026-12-20 — Add pure-Cumora Coding Machines (BYOA Claude/Codex worktrees + T3 Code MCP)
- **File(s)**: `shared/coding.ts`, `server/src/coding.ts`, `server/src/agents/computer/coding-worker.ts`, `server/src/agents/computer/engine.ts`, `server/src/agents/computer/daemon.ts`, `server/src/agents/computer/control-event.ts`, `server/src/agents/computer/control-bus.ts`, `server/src/asks.ts`, `server/src/api/router.ts`, `server/src/agents/cli.ts`, `server/src/db/migrations/0019-coding-sessions.ts`, `server/src/db/migrations/manifest.ts`, `server/src/db/migrate.ts`, `server/src/index.ts`, `server/src/redis.ts`, `server/src/ws.ts`, `server/src/__tests__/coding.test.ts`, `server/src/__tests__/coding-worker.test.ts`, `server/src/__tests__/schema-migrations.test.ts`, `server/src/__integration__/coding.test.ts`, `docs/BYOA.md`, `AGENTS.md`
- **Symptom**: Pure Cumora (`yetone/cumora`) lacked native coding-machine delegation without an external T3 Code deployment, and agents could not run sandboxed local Claude/Codex worktrees or approval-gated external git mutations (`push`, `pr`, `delete_branch`).
- **Root cause**: BYOA chat engines confine agents to `~/.cumora/agents/<id>` without network or repo access, and `yetone/cumora` had no `CodingBackend` abstraction, repository registry, worktree worker, or owner/admin-hardened publication approval flow.
- **Fix**: Implemented Option B (backend + BYOA daemon + T3 Code Streamable HTTP MCP adapter + `cumora coding` CLI + migration `0019_coding_sessions`, zero `src/` UI edits, zero new env vars). Enforced read-only `repoGitDir`, `O_NOFOLLOW` `<worktree>/.git` verification, hardened Claude/Codex worktree sandboxes (respecting `providers.json` and `~/.codex/config.toml`), atomic owner/admin approval handling inside `answerAsk`, tightly scoped `coding_trust` (excluding `delete_branch`), and DNS-pinned Tailscale-safe T3 SSRF protection.
- **Verification**: `npm run lint`, `npm run typecheck`, `npm run server:typecheck`, all 4 `guard:*` scripts, `node agent-cli/build.mjs`, `npm run build`, 37 unit/API-contract tests, 29 PG16+Redis integration tests (applying migrations 1–19 including `coding.test.ts`, `asks-cli.test.ts`, `agent-change.test.ts`, `message-asks-cascade.test.ts`), and live real Claude Code + Codex end-to-end worktree smoke tests.
- **Follow-up**: wire `GET /api/conversations/:id/coding`, `GET /api/coding/sessions/:id`, and `coding.updated` into the room panel's Coding tab in a dedicated UI PR.
