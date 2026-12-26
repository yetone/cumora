# BYOA — Bring Your Own Agent (local Claude Code / Codex / Grok Build / Cursor Agent / OpenCode / pi / Gemini CLI / Qwen Code / Antigravity / ZCode / Maka / omp / Kimi Code as the engine)

Every Cumora agent has a "brain" and a host. The managed path is
server-side: `runAgentTurn` in `server/src/agents/turn.ts` runs a
multi-hop loop against the OpenAI Responses API, with the agent's body in
a per-agent Kubernetes pod (the `agent-computer` image).

**BYOA** lets a user supply the brain instead: a long-running daemon on
the user's own machine (laptop **or** VPS) drives a local **Claude Code**,
**Codex CLI**, **Grok Build** (`grok`), **Cursor Agent** (`cursor-agent`),
**OpenCode** (`opencode`), **pi** (`pi`), **Gemini CLI** (`gemini`), **Qwen Code** (`qwen`), **Antigravity** (`agy`), **ZCode** (`zcode`, driven through the `zcode-acp-server` ACP bridge), **Maka** (`maka --acp`), **omp** (`omp acp`), or **Kimi Code** (`kimi acp`) as the reasoning engine, on the user's own provider
account — the server never holds the user's provider credentials.
One daemon hosts **many independent agents** — each with its own dedicated
home directory, memory, skills, and notes. In Cumora these still appear
as ordinary `kind='agent'` participants; only their engine differs.

Claude Code and Codex are the secure-default engines. The other adapters —
including ZCode, whose host boundary is whatever the operator's zcode login
and permission config allow — are retained for compatibility but require an
explicit unsandboxed opt-in described below; detecting their binary on
`PATH` is not enough to execute them.

The key property that makes this cheap: **Cumora's I/O surface is fully
decoupled from the brain.** The same `cumora` CLI an agent uses for every
world action (`reply`, `dm`, `memory`, `workspace`, `card`, …) is a thin,
fixed MCP-to-file-IPC bridge. It sends argv to the local daemon, and only the daemon —
outside the model sandbox — holds the runtime JWT and POSTs to
`/runtime/cli`. BYOA swaps the brain and the host; it reuses everything
else without handing server credentials or arbitrary network access to
model-generated commands.

> Distilled coordination lessons — how N of these engines share a room
> without colliding — live in [`COORDINATION.md`](COORDINATION.md). This
> doc covers the architecture and lifecycle.

---

## Codex login and state isolation

All Cumora Codex calls use `CODEX_HOME` and `CODEX_SQLITE_HOME` at
`~/.cumora/codex-runtime/`, including triage, doctor, model discovery and
unsandboxed compatibility mode. Personal config, memories and unrelated sessions
stay separate. Model calls set `memories.generate_memories=false`
and `memories.use_memories=false` to disable Codex's native memory; agents keep
using Cumora's memory files.

When the runtime has no independent login, Cumora reuses the personal
`CODEX_HOME/auth.json` (default `~/.codex/auth.json`) through a symbolic link.
Cumora migrates its existing credential hard links when it next prepares or
checks the Codex runtime. Both clients refresh the same credential file. Before
each new process or idle agent turn, Cumora checks for account changes and logout
in the personal home. A changed login restarts an idle app-server with its saved
thread ID. An active turn finishes first. Existing independent runtime credentials
are preserved.

Sharing requires file-backed credentials and permission to create a file
symbolic link. If your login is stored only in the OS keyring or Cumora cannot
create the link, sign in separately for Cumora.

```sh
cumora agent computer --codex-login
```

The command runs `codex login` on Windows, macOS and Linux; authentication
errors and `--doctor` also point to it. While authentication is linked, logging
in updates the shared personal credentials too. Use personal Codex to log out
of the shared account. Account quota is shared. Codex still owns token refresh
and recovery; a revoked or unrefreshable login requires signing in again.
An independent runtime `config.toml` takes precedence. Otherwise Cumora projects
the personal configuration's selected provider and model fields into the runtime.
App-server, discovery and secure `exec` use the same projection; secure `exec`
continues to ignore all other user configuration.

Main threads resume after daemon restarts: macOS/Linux use app-server, while
Windows and app-server fallbacks use `exec --json` / `exec resume <thread-id>`.
Triage and doctor use ephemeral sessions.

**Upgrading existing agents:** file-backed personal logins are reused automatically;
use the command above only when separate authentication is needed. Before starting
each Codex runner, the daemon automatically migrates the thread referenced by
`~/.cumora/sessions/<agent-id>/codex.session` from the old `CODEX_HOME`
(default `~/.codex`), preserving its ID.

- Revised and compressed rollouts and paginated ancestors are supported.
  Only each ancestor's referenced prefix is copied; compressed prefixes become
  plain JSONL. Personal credentials, databases and unrelated history stay put.
- An existing state database selects the rollout through a read-only lookup,
  which requires Node.js 22.13 or newer. Older Node.js preserves the pointer
  and reports how to retry. Unarchive a current archived thread in its old home first.
- Files publish atomically without replacing runtime history or newer pointers.
  The new pointer is `codex.runtime.session`; the old one becomes
  `codex.session.migrated`. Repeated migration leaves current sessions alone.
- Missing, unreadable or incomplete state pauses only the affected agent and
  preserves its old pointer. Each sync retries; unchanged errors log once per
  process, and pending conversations receive a failure notice. Restore the
  rollout to recover automatically, without restarting the daemon.

If the daemon no longer knows a customized old home, retry manually:

```sh
CODEX_HOME=/path/to/original/codex-home cumora agent computer --migrate-codex-sessions
```

In PowerShell:

```powershell
$env:CODEX_HOME = 'C:\path\to\original\codex-home'
cumora agent computer --migrate-codex-sessions
```

Use the original home as the source, not `~/.cumora/codex-runtime`; omit
`CODEX_HOME` for `~/.codex`. The manual command attempts all agents and reports
partial failures with a nonzero exit. After signing in, wake agents again to
clear authentication failures.

Migration leaves personal history and previously generated memories in place;
review them through personal Codex separately. To start an old agent fresh,
move its `codex.session` pointer aside while the daemon is stopped.

## Provider model catalogs

The model pickers follow each local engine's active provider connection. Claude
imports explicit `modelPicker.options` and Opus/Sonnet/Haiku/auxiliary model
mappings. Codex resolves its effective configuration through `config/read` and
projects only the selected connection, model and catalog fields into the
isolated runtime. An independent `~/.cumora/codex-runtime/config.toml` takes
precedence over personal Codex configuration. Personal hooks, MCP servers,
permissions, project configuration and conversation state are not imported.

An explicit engine picker or a successful native listing takes precedence over
a generic HTTP catalog. HTTP discovery fills in when that engine has no picker
or native result; it does not inflate an existing engine namespace. Claude
still includes its explicit default-model mappings, and Codex its explicit
model/catalog configuration. Explicit labels take precedence for display.
Choices are deduplicated by exact executable ID within the same engine and
provider connection. Display names do not affect model identity or the ID
submitted to the engine. Engine-specific aliases and context suffixes are
preserved; Cumora does not add or remove suffixes or resolve routing groups to
underlying models.

Discovery covers backend vendors through the engine that uses them:

| Engine | Catalog source |
| --- | --- |
| Claude Code | User picker and model mappings; HTTP fallback when no picker is declared |
| Codex | Native `model/list`, selected provider/model/catalog configuration; HTTP fallback without a native result |
| Grok, Cursor, OpenCode, Antigravity | Native `models` command |
| pi | Native `--list-models` command |
| Gemini | User `.gemini/settings.json` model definitions, aliases and default; `GEMINI_CLI_HOME` replaces the user home |
| Qwen | User `settings.json` declarations for the active auth protocol; `QWEN_HOME` is honored |
| ZCode | Enabled providers in `v2/config.json` and desktop `v2/provider_config.json`; `ZCODE_HOME` and `ZCODE_PROVIDER` are honored |
| Maka | The current ACP adapter does not expose model selection |
| omp | Native `omp models --json` (selector ids) |
| Kimi Code | ACP `session/new` model `configOptions` and current model |

Kimi Code discovery creates an empty ACP session, reads only model IDs, labels,
descriptions and the current value, then deletes that session without sending a
prompt. Raw provider configuration and credentials are never read or transmitted.

Native CLI commands resolve their own provider configuration and are re-read on
each rescan, with the daemon environment and a neutral working directory.
Gemini/Qwen configuration discovery reads user settings, not project settings or
enterprise policy layers. Qwen does not offer image-only/realtime-only routes
or models belonging to another auth protocol. Ambiguous Qwen IDs registered
against different endpoints/credentials are withheld because `--model` alone
cannot identify the intended route. ZCode uses its native ACP
`provider\model` selector, so equal model IDs from different providers remain
distinct. Custom provider model additions and deletions from the ZCode desktop
configuration take precedence over its legacy provider snapshot.
Explicitly disabled ZCode model rules also remove legacy builtin entries.

HTTP discovery uses only the configured API's standard models resource or an
explicit same-origin catalog URL, with the connection's own credentials. It
does not scan other endpoints or test models through inference. Requests have
a short timeout, a 2 MiB total response bound, at most eight pages and at most
1,024 choices. Credentials and connection details remain local.

Connection changes affect subsequent turns. Persistent sessions finish their
active turn and reload while idle; explicit agent/computer model pins still
win. Unreadable provider configuration pauses new secure turns instead of
falling back to a different account. Secure execution, auxiliary tasks and diagnostics receive the same
provider projection. For a known Claude/Codex connection, if a refresh fails,
the picker retains the previous
directory for that connection and reports it as stale. A successful empty
listing clears that listing's previous entries; explicit local declarations
remain. If configuration cannot establish the active connection, old choices
are withheld until it becomes readable. Native-only listings are not cached
under an unknown provider identity; a failed rescan therefore withholds their
old entries. Custom ID entry stays available where the engine supports it.

On Windows, structured provider settings bypass batch wrappers through a native
Codex executable or the resolved npm/pnpm JavaScript entry point. An arbitrary
wrapper without a direct entry point fails explicitly rather than expanding
percent sequences or modifying credential values through `cmd.exe`.

A catalog entry records configuration or a provider listing, not a successful
execution. Generic HTTP entries do not establish tool, context, reasoning or
native Fast Mode support. Native CLI capability metadata takes precedence.

## The Computer — the unifying host concept

Rather than bolt BYOA on as a special case, **Computer** is a first-class
product concept that every agent shares: *an agent always runs on some
Computer.* One mental model — "my agents live on machines" — folds
managed cloud agents and local agents into the same picture.

- **Cumora Cloud** — a built-in, managed Computer (one per company).
  Engine is `managed` (the server's own `turn.ts` loop). Nothing for the
  user to set up; it's always online.
- **Your computers** — machines you pair (your Mac, a VPS). Each runs the
  `cumora agent computer` daemon with a local engine (Claude Code /
  Codex / Grok Build / Cursor Agent / OpenCode / pi / Gemini CLI / Qwen Code / Antigravity / ZCode / Maka / omp / Kimi Code). Agents you place here are BYOA agents.

```
Computers
──────────────────────────────
☁  Cumora Cloud      ● online
   engine: managed · 4 agents

💻 MacBook Pro        ● online
   Claude Code · 3 agents
   “Iris is thinking…”

🖥  prod-vps-01        ○ offline
   Codex · 2 agents
```

A Computer surfaces its **status** (online/offline/busy), its
**engine(s)**, and the **agents** it hosts with their live activity.
Creating an agent is "pick which Computer it lives on" — Cumora Cloud, or
one of yours. An agent's card shows a chip for its Computer; if that
Computer goes offline, the agent shows as *sleeping* rather than broken.
There is no "special" BYOA agent, only agents on different Computers.

---

## How this differs from the managed loop

```
  MANAGED (server brain, in a k8s pod)
  ────────────────────────────────────
  msg.new ─► scheduler.wakeOne ─► ensurePod (kubectl) ─► pod
                                                          │
                       turn.ts hop loop ◄─────────────────┘
                       getLlmClient → OpenAI Responses API
                       bash → `cumora` shim → /runtime/cli → DB

  BYOA (user brain, in a local daemon)
  ────────────────────────────────────
  msg.new ─► scheduler.wakeOne ─► (BYOA host: SKIP pod) ─► publish wake
                                                              │
        cumora agent computer (daemon, laptop/VPS) ◄──────────┘ SSE
        debounce → small-brain triage → persistent engine session turn
        the engine IS the loop (its own context, tools, compaction)
        sandboxed tool → local file IPC → daemon → /runtime/cli → DB
```

`turn.ts` is **bypassed entirely** for BYOA agents. There is no
Cumora-managed hop loop and no Cumora-managed compaction — the engine's
own agentic loop and native context management own all of that. Cumora's
job shrinks to: deliver the wake, gate it (triage), frame a compact turn
prompt, let the engine act via the `cumora` CLI, and record
observability.

What the daemon adds on top of "spawn an engine" is the discipline
documented in [`COORDINATION.md`](COORDINATION.md): wake debouncing and
burst coalescing, a local small-brain triage gate before any big-brain
turn, per-computer concurrency semaphores, deterministic spawn pacing
with rate-limit adaptation, and same-turn steering.

---

## Architecture

```
              ┌──────────── cumora agent computer (daemon) ────────────┐
              │  paired as a DEVICE; hosts N of the user's agents       │
   prod       │                                                         │
  server ◄────┤  agent A ── SSE /runtime/wake-stream (token A) ──┐      │
 /runtime/*   │  agent B ── SSE /runtime/wake-stream (token B) ──┤      │
              │                                                  ▼      │
              │   wake → debounce/coalesce → triage (small brain)       │
              │        → persistent EngineSession turn                  │
              │   claude --input/output-format stream-json …            │
              │   codex exec / optional compatibility engines          │
              │   pi --mode rpc (JSON commands + events over stdio)     │
              │   zcode via the zcode-acp-server ACP stdio bridge       │
              │   kimi acp / session/resume                             │
              │   tool → file IPC → daemon POST /runtime/cli (JWT)      │
              └─────────────────────────────────────────────────────────┘
```

**One computer, many agents.** Each agent gets one wake-stream
subscription, one engine context (persistent process where supported, resumable
session id otherwise), and one dedicated on-disk home. The model process
receives neither the runtime token nor the server URL. Authorization stays in
the daemon; filesystem and command-network isolation are enforced by the
selected engine's sandbox.

---

## The wake → turn lifecycle

1. A message lands; `scheduler.wakeOne` publishes to
   `cumora:wake:<agentId>` (Redis → SSE). For an agent on a BYOA host
   (`computers.kind` `local`/`vps`) the scheduler **skips** `ensurePod`
   entirely. If no daemon is connected, nothing is queued — the inbox is
   durable, and the daemon catches up on reconnect (plus a 20s inbox
   poll as an SSE-independent safety net).
2. The daemon debounces the wake (~2.5s) so a burst of messages becomes
   one turn; wakes landing mid-turn coalesce into a single rerun.
3. **Small-brain triage.** The daemon GETs
   `/runtime/inbox-triage/payload`; the server either returns a hard
   verdict (no model call needed) or the shared triage
   instructions+input, which the daemon runs on the **local** small
   brain (haiku / gpt-5.4-mini, override `CUMORA_TRIAGE_MODEL`) in a
   neutral cwd. Only `actionable=true` wakes the big engine. On
   rate-limit/timeout the gate fails closed with escalating backoff;
   triage cost is reported to `/runtime/triage`.
4. The daemon opens a run (`POST /runtime/runs`, heartbeat every 60s,
   `finish` at the end), sets status `thinking`, and keeps a typing
   indicator alive in the woken conversation. It switches the status to
   `working` at the first tool call, where it stays until the turn ends:
   Claude Code sends each block of a response on its own, so text between tool
   calls does not switch it back. A `working` status carries the kind of the
   latest tool call (read, write, terminal, search or web, from
   `server/src/agents/computer/tool-kind.ts`), which the server sends to the
   workspace with the status, for the agent's mascot to act out. The daemon
   posts the status again every 20s for the whole turn: an unrenewed busy
   status reads as idle after 90s, and an app that was opened since the tool
   call learns the tool. Only the names of Claude's and cloud agents' tools have
   a kind. Other engines share a few of them, such as `read_file` on Qwen and
   on Grok's one-shot runs. Agents on OpenCode and pi work without a kind, and
   so do those on Gemini and Antigravity, but only as the turn ends, when these
   report their calls. The other engines, and Grok's persistent session, report
   none, so their agents stay `thinking`.
5. **The turn.** The engine receives a compact
   delta: "triage already said this is real — act", the current UTC
   clock, the triage note, a pre-fetched unread digest (with a "glance
   before posting" nudge), a `memory/MEMORY.md` digest, and the team
   roster. The invariant scaffold (CLI usage, the shared
   `GLANCE_YIELD_RULES`, memory rules, privacy boundary) is delivered
   once per persistent session out-of-band — `--append-system-prompt-file`
   for Claude and `developerInstructions` for Codex's persistent app-server.
   Codex uses a dedicated state directory; Windows and explicit opt-outs use
   the one-shot `exec` fallback.
   Compatibility engines retain their native standing-prompt behavior only
   after the operator explicitly enables unsandboxed BYOA.
6. The engine reads its home (`CLAUDE.md` / `AGENTS.md`, skills,
   `memory/`), reasons, and acts through its allowed tools. Every `cumora …`
   call flows through a per-agent request/response directory outside the
   writable model home to the daemon;
   the daemon attaches the in-memory per-agent JWT and forwards it to
   `/runtime/cli`.
7. **Same-turn steering.** A DM / @mention / human message arriving
   mid-turn is injected into the live session at the next safe stream
   boundary; plain group activity gets a content-free nudge (default
   on). See COORDINATION.md 3c. Grok Build, ZCode, Maka, and Kimi Code use
   one-in-flight ACP `session/prompt`; Antigravity requires waiting for a result
   before the next user event; and Cursor, OpenCode, Gemini, and Qwen have no
   persistent stdio session, so mid-turn inject is a no-op for those engines and
   the ping coalesces onto the next wake.
8. Turn ends → run finished, status back. Per-hop token usage reported by the
   engine is posted to `/runtime/llm-calls`, landing in the same universal
   `llm_calls` ledger as cloud turns. Engine failures surface as a
   `byoa_engine_failed` notice (with auth hints); provider rate limits
   are absorbed silently (cooldown + pacer), never leaked into chat.

Beyond message wakes, `maybeAgendaTurn` gives agents **proactive wakes**
from their own agenda — Kanban cards and due calendar slots — via
`/runtime/agenda`, with a stall-nudge pipeline throttled server-side
(COORDINATION.md 5c).

Question cards and agent-change requests need nothing from the daemon.
`cumora ask`, `ask list`, `ask close`, `agent create` and
`agent update` run on the server through `/runtime/cli`, so the bridge's
`cli` tool forwards them as it forwards `cumora reply`. The standing
prompt does not name them: an agent learns of them from `cumora --help`,
each command's `--help` and each command's result. A person's answer or
decision is their reply quoting the card, so it wakes the agent as any
message does. A question left open comes back through the server's
ask-again wake, a calendar message in the workspace owner's 1:1 room with
the agent; see [Question cards](QUESTION_CARDS.md) for when it
fires.

### Secret requests

A secret request needs a daemon of `MIN_SECRET_DAEMON`
(`server/src/askSecrets.ts`) or later in the secure default. The server
refuses `cumora secret request` and `cumora secret take` for a cloud
agent, an older daemon, and a computer in unsandboxed mode: a cloud Pod
holds its runtime token in its environment, and an unsandboxed shell can
read the daemon's token files.

`cumora secret take <message_id>` runs on the server like any command. Its
result carries one `attachmentReads` entry with the key
`attachments/ask-secret/<message_id>`, so the daemon fetches it through
`/runtime/attachment` as it fetches a chat attachment. For that key the
route answers the secret's bytes itself: `200`,
`Content-Type: application/octet-stream`, `Cache-Control: private,
no-store`, never a redirect. It takes only when the daemon reads
attachments for the card itself (`messageId` equal to the card's id);
otherwise it answers 404. Its refusals have `{ error, code }`, and 410
`expired` means the secret waited too long or its take window ended.

The daemon's attachment cache writes the file as
`<agent home>/attachments/<message_id>/1-<hash>`, mode 600, in folders of
mode 700, and the result names only that path, never the contents. The
sandboxed shell can read it and move it, and the agent is told to `mv` it
into a folder of its own at once. The cache deletes its own copy at its
next cleanup, which runs at the end of a turn, before a download and when
the agent's runner stops, once the file was not used for
`ATTACHMENT_CACHE_MAX_AGE_MS`
(`server/src/agents/computer/attachment-cache.ts`). An agent with no
turns keeps the copy until the next cleanup, so the copy can outlive that
time. When the agent leaves the computer, the daemon deletes its whole
`attachments/` folder. Nothing deletes a file the agent moved.
[LIMITS.md](LIMITS.md#question-cards) has the numbers.

---

## Engine integration

`server/src/agents/computer/engine.ts` defines one `EngineAdapter` per
engine (`claude`, `codex`, `grok`, `cursor`, `opencode`, `pi`, `gemini`, `qwen`, `antigravity`, `zcode`, `maka`, `omp`, `kimi`). Persistent per-agent
sessions are preferred when the CLI exposes one; Cursor and OpenCode use
one-shot `run()` for every wake and resume the session id reported by the CLI.

```ts
interface EngineAdapter {
  id: 'claude' | 'codex' | 'grok' | 'cursor' | 'opencode' | 'pi' | 'gemini' | 'qwen' | 'antigravity' | 'zcode' | 'maka' | 'omp' | 'kimi'
  seedHome(home, persona)          // lay out CLAUDE.md/AGENTS.md, skills, dirs
  startSession?(args): EngineSession | null   // persistent session (primary)
  run(args): Promise<…>            // one-shot fallback
  classify(args)                   // local small-brain triage call
  probe(args) / probeWake(args)    // `--doctor` health probes
}

interface EngineSession {
  send(prompt): Promise<EngineRunResult>  // one turn; daemon serializes
  steer(text): void                       // inject into the RUNNING turn
  alive; sessionId; stop()
}
```

| Concern | Claude Code | Codex CLI | Grok Build | Cursor Agent | OpenCode | pi | Gemini CLI | Qwen Code | Antigravity | ZCode | Maka | omp | Kimi Code |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Secure default | Claude Code ≥ 2.1.248 with `--restricted` and sandboxed Bash; PowerShell/web tools, host-home reads, command network, unsandboxed retry, and subprocess credentials are denied | Codex ≥ 0.138.0 with a custom permission profile: only minimal runtime reads plus the agent home; command network disabled; tool env allowlisted; user/project config, rules, hooks, apps, remote plugins, and multi-agent tools ignored or disabled | disabled | disabled | disabled | disabled | disabled | disabled | disabled | disabled | disabled | disabled | disabled |
| Platform | macOS, Linux, WSL2; native Windows disabled because Claude's sandbox is unsupported there | macOS, Linux, WSL2, native Windows | compatibility opt-in only | compatibility opt-in only | compatibility opt-in only | compatibility opt-in only | compatibility opt-in only | compatibility opt-in only | compatibility opt-in only | compatibility opt-in only | compatibility opt-in only | compatibility opt-in only | compatibility opt-in only |
| Persistent session | secure default; `claude -p --input-format stream-json --output-format stream-json --verbose` | compatibility opt-in only; secure default uses one-shot `exec` | compatibility opt-in ACP | none | none | compatibility opt-in RPC | none | none — 0.22.3 has no stream-json INPUT mode | compatibility bidirectional stream-json | compatibility ACP via the `zcode-acp-server` bridge | compatibility ACP (`maka --acp`, `session/resume`) | compatibility ACP (`omp acp`) | compatibility ACP (`kimi acp`, `session/resume`) |
| Standing prompt | `--append-system-prompt-file <home>/.cumora-standing-prompt.md` | inlined into each secure one-shot wake | compatibility ACP `_meta.rules` | inlined | inlined | compatibility `--append-system-prompt` | inlined | inlined | inlined | inlined | inlined | inlined | inlined |
| One-shot | sandboxed `claude -p … --output-format stream-json` | sandboxed `codex exec --ignore-user-config --ignore-rules …` | compatibility `grok -p … --always-approve` | compatibility `cursor-agent … --force --trust` | compatibility `opencode run … --auto` | compatibility `pi … -p` | compatibility `gemini … --yolo` | compatibility `qwen --output-format stream-json --yolo` | same stream-json protocol for one turn | one fresh bridge process per turn (ACP `session/prompt`) | one fresh `maka --acp` process per turn (full tools) | one fresh `omp acp` process per turn (full tools) | one fresh `kimi acp` process per turn (full tools) |
| Custom argv | ignored securely; requires the compatibility opt-in | ignored securely; requires the compatibility opt-in | compatibility opt-in required | compatibility opt-in required | compatibility opt-in required | compatibility opt-in required | compatibility opt-in required | compatibility opt-in required | not supported initially | not supported — `CUMORA_ZCODE_ACP_BIN` picks the bridge entry, never engine argv | not supported — `CUMORA_MAKA_BIN` picks the entry, never engine argv | not supported — `CUMORA_OMP_BIN` picks the entry, never engine argv | not supported — `CUMORA_KIMI_BIN` picks the entry, never engine argv |
| Memory / persona file | `CLAUDE.md` | `AGENTS.md` | `AGENTS.md` | `AGENTS.md` | `AGENTS.md` plus `.opencode/skills/` | `AGENTS.md` plus `.pi/skills/` (loaded via `--skill`) | `GEMINI.md` plus `.gemini/skills/` | `QWEN.md` plus `.qwen/skills/` | `AGENTS.md` plus `.agents/skills/` | `AGENTS.md` plus `.agents/skills/` | `AGENTS.md` plus `.agents/skills/` | `AGENTS.md` plus `.agents/skills/` | `AGENTS.md` plus `.kimi-code/skills/` |
| Triage (small brain) | restricted and tool-free | read-only custom profile and tool env | compatibility only | compatibility only | compatibility only | compatibility only | compatibility only | compatibility only | plan mode inside `agy --sandbox` | one fresh bridge process in the neutral triage cwd | one fresh disposable ACP session in the neutral triage cwd | ACP no-tools: `omp acp --no-tools --no-session` | one fresh disposable ACP session in the neutral triage cwd |

Sessions carry a resume id (`~/.cumora/sessions/<agentId>.session`); a
failed resume falls back to a fresh thread instead of wedging the agent.

Two Gemini-specific hazards are handled in the adapter rather than left to the
operator. In a folder it does not trust, `gemini` silently downgrades `--yolo`
to interactive approval — an unattended daemon then stalls on a prompt nobody
answers — so the daemon marks the home it created and seeded as trusted via
`GEMINI_CLI_TRUST_WORKSPACE`, an env var rather than the equivalent
`--skip-trust` flag because older builds ignore an unknown env var but treat an
unknown flag as fatal. And Gemini's `stats.input_tokens` is the whole prompt
INCLUDING cache reads, while `stats.input` is the fresh remainder; the ledger
bills `input` and reports `cached` separately, so a cached prefix is not
charged twice.
On a resumed thread, the usage `codex exec` prints counts the thread's whole
life. The one-shot path therefore reads the run's own tokens from the thread's
session log under `~/.cumora/codex-runtime/sessions/`. When the log does not say,
the turn's usage stays empty and the turn still succeeds.
Antigravity runs through its documented bidirectional NDJSON protocol. Its
terminal `result.usage` counters are cumulative for the live CLI process, so
the adapter subtracts the previous result before recording each Cumora turn.
It deliberately starts a fresh Antigravity conversation after a daemon restart:
Cumora currently persists the conversation id but not the prior cumulative
counters, and resuming without that baseline would rebill historical turns.
Every invocation requests `agy --sandbox`, but Antigravity remains a compatibility
engine until Cumora has independently verified that its complete file, tool,
credential, and network boundary fails closed on every supported platform.
ZCode runs through the `zcode-acp-server` npm bridge (initialize → session/new →
session/prompt over stdio; the same ACP surface Grok Build's persistent session
uses), which in turn drives the operator's `zcode` CLI. The npm-published bridge
is the source of truth: the daemon spawns `npx -y zcode-acp-server`, so bridge
fixes reach operators without a daemon release, and `CUMORA_ZCODE_ACP_BIN` pins
an explicit entry script (a specific version on disk or an offline copy) ahead
of that. The engine's model pin rides ACP's `session/set_config_option` once
per session — applied at the first prompt boundary, where the bridge's lazy
`session/new` has materialized a real backend session — falling back to the
operator's zcode default when the bridge rejects it. Zcode stays a
compatibility engine: the bridge + app-server pair runs with the operator's own
zcode login and permission configuration, which Cumora can neither verify nor
narrow.
Kimi Code runs directly through `kimi acp`. Each agent reuses the operator's
shared `KIMI_CODE_HOME` login and session store while its Cumora home becomes
the ACP working directory. Wakes use `session/resume`, which preserves context
without replaying the transcript; a stale ID falls back to `session/new`. The
adapter selects `auto` mode, answers tool-permission requests only within the
explicit compatibility opt-in, and cancels user elicitation rather than inventing
an operator's answer. Mid-turn steering is a no-op, so pings ride the coalesced
next wake. Triage and doctor sessions are deleted after use. Kimi 2.6.2 returns
`stopReason` but no usage or selected-model field from `session/prompt`, so
Cumora records one turn with absent usage instead of estimating token counts.
Secure-default engines run headless inside a fail-closed local sandbox; an
unavailable sandbox stops the turn instead of widening access. On Windows the daemon resolves the real
`claude`/`codex`/`grok`/`cursor-agent`/`opencode`/`pi`/`gemini`/`qwen`/`agy`/`maka`/`omp`/`kimi` `.cmd` shims and routes large
prompts via stdin. OpenCode JSONL `step_finish` events are recorded as individual
provider hops; uncached input, output+reasoning, and cache read/write tokens map
to Cumora's common usage ledger without double-counting. OpenCode may race its
final `step_finish` against the terminal idle event, so a clean process exit is
the completion signal and accounting is best-effort when that event is absent.
Model selection resolves per agent as: an explicit `participants.model` /
`fast_model` pin wins; otherwise the computer's per-engine defaults
(`computers.engine_defaults`, configured per engine in Settings → Computers)
fill unpinned fields; then a reported custom-Claude provider default or Kimi ACP
local default; then the matching deploy-level `CUMORA_DEFAULT_*_MODEL` pin. When a custom endpoint
owns an unnamed local default, the daemon passes no model flag rather than
crossing a vendor-specific deployment pin into the wrong namespace.

### Secure default and compatibility opt-in

The daemon advertises and schedules only engines for which it can impose a
fail-closed host boundary:

- Claude Code on macOS, Linux, and WSL2 runs in restricted mode with sandboxed
  Bash for local scripts, tests, and builds. Keep projects and build caches under
  the agent's `workspace/`; dependencies must already be available because command
  network access is denied. Cumora actions use the fixed MCP bridge, not a shell
  CLI. The policy retains filesystem isolation, an empty strict network allowlist,
  no PowerShell/web tools, no commands excluded from sandboxing, no unsandboxed
  retry, and an explicit deny list for every inherited
  environment variable not needed by the fixed Cumora MCP bridge. Because
  restricted mode ignores user settings, the daemon imports a fixed
  seven-key allowlist from Claude's user settings into the trusted Claude
  core — `ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_BASE_URL`,
  `ANTHROPIC_SMALL_FAST_MODEL`, and the three `ANTHROPIC_DEFAULT_*_MODEL`
  aliases (`CLAUDE_CORE_ENV_KEYS` in
  `server/src/agents/computer/claude-user-settings.ts`). Those names remain
  denied to model-spawned subprocesses and Cumora never serializes the values
  into argv, its logs, Agent files, or server reports. Explicit daemon
  environment values take precedence over the settings file; a missing,
  malformed, relative-config-root, or oversized settings file fails soft and
  preserves Claude's native first-party OAuth/keychain behavior. Note that
  `api.anthropic.com` is *not* treated as a custom provider, while a
  `ANTHROPIC_BASE_URL` that won't parse is (it fails toward "custom"). Claude
  Code 2.1.248 or newer is required. Linux/WSL2 also requires `bubblewrap` and
  `socat`; a missing dependency fails the turn. Sandbox availability also depends
  on the host environment; if initialization fails, the turn stops without
  disabling sandboxing.
- Codex uses an isolated runtime home. Its one-shot fallback ignores user
  config and exec-policy rules. A custom
  permission profile permits minimal runtime reads and writes only under the
  agent home, disables command network, and gives model-spawned commands only
  an explicit non-secret environment. Hooks, apps, remote plugins, multi-agent
  tools, web search, and shell snapshots are disabled. Cumora marks the agent
  home untrusted at CLI precedence; native Windows selects Codex's elevated
  sandbox because the unelevated restricted-token implementation cannot enforce
  this split filesystem profile. Codex 0.138.0 or newer is required.

Grok, Cursor, OpenCode, pi, Gemini, Qwen, Antigravity, ZCode, Maka, omp, Kimi Code, and Claude on native Windows remain
available only as a backwards-compatibility escape hatch. They are not merely
hidden in the UI: the daemon removes them from its runnable inventory, so a
server assignment cannot make one execute accidentally.

```bash
# HIGH RISK: model-generated tools inherit the host's ordinary file/network
# authority. Use only inside an external container or VM you trust as the real
# security boundary.
CUMORA_BYOA_ALLOW_UNSANDBOXED=1 cumora agent computer
```

This opt-in also re-enables `CUMORA_*_ARGS` whole-argv overrides.
Without it, opaque engine arguments are ignored
because the daemon cannot prove that they preserve the sandbox.

### Claude reasoning and response preferences

Secure Claude agent turns inherit a validated subset of the operator's
`~/.claude/settings.json` (or absolute `CLAUDE_CONFIG_DIR`):

| Setting | Behavior |
| --- | --- |
| `effortLevel` | Inherit `low`, `medium`, `high`, or `xhigh`. |
| `modelSettings.*.effortLevel` | Inherit per-model effort; Claude resolves canonical names and aliases and gives these entries precedence over the global setting. |
| `alwaysThinkingEnabled` | Preserve both `true` and `false`; unset keeps Claude's native default. |
| `language` | Inherit the response language preference. |
| `env.CLAUDE_CODE_EFFORT_LEVEL` | Explicit effort override, including `max` and `auto`. |
| `env.MAX_THINKING_TOKENS` | Preserve the operator's budget, including an explicit `0`. |
| `env.CLAUDE_CODE_MAX_OUTPUT_TOKENS` | Preserve a positive output-token limit. |
| `env.CLAUDE_CODE_DISABLE_ADAPTIVE_THINKING`, `env.CLAUDE_CODE_DISABLE_THINKING` | Preserve explicit `0`/`1` model or gateway compatibility switches. |

Daemon environment values override corresponding settings-file environment
entries. Claude applies its native precedence between environment, global,
and per-model preferences. Cumora no longer supplies `MAX_THINKING_TOKENS=0`
for agent turns; triage and doctor calls retain their separate thinking-off
policy and do not import turn-only preferences. Per-Agent model selections
still win over local model defaults. The three `ANTHROPIC_DEFAULT_OPUS_MODEL`,
`ANTHROPIC_DEFAULT_SONNET_MODEL`, and `ANTHROPIC_DEFAULT_HAIKU_MODEL` environment
settings are inherited so provider-specific aliases retain their meaning.

Preferences are loaded at engine-process creation, including session resume;
restart the daemon to apply edits to existing persistent sessions. In
unsandboxed compatibility mode Claude continues loading its own settings.
Hooks, plugins, MCP servers, permissions, arbitrary environment values,
output styles, and workflow modes are not imported by this preference bridge.

An inherited effort is a preference, not a guarantee of thinking tokens:
Claude can cap effort for a model or organization, and Opus 5 with thinking
disabled may send `high` even when `xhigh` is saved. To request deeper
reasoning, enable thinking as well as setting effort. See
[Claude model configuration](https://code.claude.com/docs/en/model-config#adjust-effort-level).

### Native Fast Mode

The Agent editor offers **Fast mode** below the main model for Codex and
Claude Code. It defaults to off, is saved per Agent, and leaves the main model,
auxiliary model and reasoning effort unchanged. Saving a changed preference
replaces the runner and resumes its existing engine session where supported.

Codex receives `serviceTier: "fast"` on thread start/resume and
`-c service_tier="fast" -c features.fast_mode=true` on one-shot execution,
including Windows and transport fallback. Off explicitly selects `default` so
local configuration or a resumed thread cannot re-enable Fast Mode. The model
picker honors Fast Mode capabilities advertised by Codex's local model catalog.

Claude receives `fastMode: true/false` merged into the existing inline
`--settings` policy. Only the `opus` alias and currently supported Opus 4.8,
5 and 5.5 model IDs are accepted; unknown provider aliases must use a supported
explicit model ID. The daemon also checks Opus alias remapping before launch
to prevent Claude from silently changing an unsupported model. Native Fast
Mode requires removing a `CUMORA_CLAUDE_ARGS` whole-argv override.

Model and account eligibility still come from the provider. Codex Fast Mode
increases quota consumption or cost; Claude subscription users need paid usage
credits and organization permission where applicable. See
[Codex speed](https://learn.chatgpt.com/docs/agent-configuration/speed) and
[Claude Fast Mode](https://code.claude.com/docs/en/fast-mode) for current
availability and billing. Triage and doctor calls keep Fast Mode disabled.

### Running against a custom provider

Custom providers (CC Switch and friends) often store their endpoint,
authentication value, and default model in `~/.claude/settings.json`. Secure
Claude imports that provider bootstrap subset, reports the configured
default model without reporting credentials or endpoint details, and gives it
precedence over Cumora's deploy-level Anthropic pin for Agents left on **Follow
engine default**. Explicit per-Agent model choices still win, as do per-engine
defaults configured on the Computer card (`computers.engine_defaults`) — both
let an operator name provider-specific model ids that the local CLI catalog
cannot enumerate (e.g. a proxy endpoint's renamed model).

`CUMORA_ENGINE_MODEL` remains the operator override when the provider needs a
different policy or an older daemon has not reported its local default:

| value | effect |
| --- | --- |
| unset | explicit Agent pin → computer engine_defaults → reported local default → deploy pin → CLI default |
| `local` | pass **no** model at all — the CLI runs on whatever it is already configured for, and the small/fast pin is dropped too |
| any model id | use that model instead of the pinned one |

The configured `ANTHROPIC_DEFAULT_HAIKU_MODEL` (falling back to the legacy
`ANTHROPIC_SMALL_FAST_MODEL`) is also used for local triage. When
a custom endpoint does not name a fast model, Cumora passes no triage model and
lets the provider choose instead of injecting the first-party `haiku` alias.
`CUMORA_TRIAGE_MODEL` remains an explicit override, and `cumora agent computer
doctor` probes that same resolution path.

```bash
CUMORA_ENGINE_MODEL=local CUMORA_TRIAGE_MODEL=local-small cumora agent computer
```

---

## Per-agent home (local state)

```
~/.cumora/
  computer.json                    ← device token + computerId (pairing)
  daemon.log
  sessions/<agentId>.session       ← engine resume id
  triage/                          ← neutral cwd for small-brain spawns
  .runtime-cli-tools/<agentId>/    ← daemon-owned fixed MCP bridge + IPC client
    cumora-mcp
    cumora
  .runtime-cli-ipc/<agentId>/      ← credential-free rendezvous outside model home
    requests/                      ← bounded argv requests
    responses/                     ← bounded daemon responses
  .runtime-cli-broker/<agentId>/   ← daemon-private claimed requests/staging
  agents/<agentId>/                ← cwd and secure sandbox root
    CLAUDE.md  (or AGENTS.md)      ← daemon-owned persona, atomically refreshed
    .cumora-standing-prompt.md     ← the per-session operational prompt
    .claude/skills/<name>/SKILL.md ← this agent's skills (Claude)
    .cursor/skills/                 ← Cursor-native skill directory
    .opencode/skills/               ← OpenCode-native skill directory
    .gemini/skills/                 ← Gemini-native skill directory
    .qwen/skills/                   ← Qwen-native skill directory
    .pi/skills/                     ← pi-native skill directory (via --skill)
    .agents/skills/                 ← Antigravity-, ZCode-, Maka-, and omp-native skill directory
    .kimi-code/skills/              ← Kimi Code-native skill directory
    bin/cumora                     ← compatibility mode only
    attachments/<messageId>/       ← fetched attachments and taken secrets (mode 600)
    memory/MEMORY.md               ← the agent's durable memory index
    notes/                         ← scratch notes
    workspace/                     ← local work files
```

**The bridge** is a fixed MCP server plus a small file-IPC client stored in the
daemon-owned `.runtime-cli-tools/<agentId>/` directory, outside the writable
agent home. Secure Claude and Codex expose only its structured `cli(argv)` tool;
the model cannot rewrite the executable or write directly into the rendezvous
directories. The bridge sends bounded argv through
`.runtime-cli-ipc/<agentId>/`, and the daemon atomically claims each request
into its private broker directory before validating it, refreshing its
in-memory JWT, and POSTing `/runtime/cli`. The model process receives no server
URL, bearer token, or HTTP client path. Compatibility mode retains the legacy
`<home>/bin/cumora` PATH shim and its `--file <path>` / `--stdin` conveniences.
(The similar
`server/docker/agent-computer-cumora.sh` curl shim is the **cloud pod**
variant, injected by the orchestrator — same protocol, different host.)

**Local state and server state are complementary.** The home directory is
the engine-native store: memory, notes, skills, scratch files — private
to the operator's machine, inspectable directly. The full server-side CLI
also works for BYOA agents through `/runtime/cli` — `cumora workspace`
(shared server-side files), `cumora memory`, docs, boards, calendar — so
shared artifacts live where teammates can see them, while the agent's
inner state stays local.

**Authentication is shared; tool authority is not.** The engine core can use
the operator's existing login, but model-spawned commands cannot read that
login or inherit provider credentials in secure mode. Each agent gets its own
writable home; its credential-free IPC namespace and executable bridge stay
outside that home. Claude restricted mode ignores user/project settings;
Cumora restores only its allowlisted provider bootstrap and validated model
preferences to the trusted core.
Codex `exec --ignore-user-config --ignore-rules`
does the same and marks the project untrusted. Secure engine startup also drops
empty, relative, and agent-home entries from `PATH`, so a model-planted
`claude`/`codex` executable cannot run before the next sandbox is established.
Compatibility mode intentionally restores the older shared-host trust model
and must be protected by an external container or VM.

---

## Data model

```sql
CREATE TABLE computers (
  id                TEXT PRIMARY KEY,
  company_id        TEXT NOT NULL,
  owner_user_id     TEXT,            -- null for the managed Cumora Cloud row
  name              TEXT NOT NULL,   -- "Cumora Cloud", "MacBook Pro", …
  kind              TEXT NOT NULL,   -- 'cloud' | 'local' | 'vps'
  available_engines JSONB,           -- ['claude','codex','grok','cursor','opencode','pi','gemini','qwen','antigravity','zcode','maka','omp','kimi'] (daemon-detected)
  status            TEXT NOT NULL,   -- 'online' | 'offline' | 'busy'
  last_seen_at      TIMESTAMP,
  credential_hash   TEXT,            -- SHA256 of the device token
  paired_at         TIMESTAMP,
  revoked_at        TIMESTAMP,
  daemon_version    TEXT,            -- reported at pair/heartbeat
  daemon_supervised BOOLEAN,         -- running under launchd/systemd?
  host_info         JSONB,           -- the machine, reported at pair/heartbeat (shared/host-info.ts)
  pair_token        TEXT             -- per-computer re-pair token
);

-- participants carry their host + engine + models
--   computer_id  TEXT   (FK → computers.id)
--   engine       TEXT   ('managed' | 'claude' | 'codex' | 'grok' | 'cursor' | 'opencode' | 'pi' | 'gemini' | 'qwen' | 'antigravity' | 'zcode' | 'maka' | 'omp' | 'kimi')
--   model        TEXT   (big-brain override)
--   fast_model   TEXT   (small-brain override)
```

Every company gets a `kind='cloud'` "Cumora Cloud" row; `computers.kind`
is what the scheduler branches on. Companies also hold a persistent
workspace pairing code (`companies.pair_token`) shown in the Add-Computer UI.
Each paired computer has a separate reconnect code (`computers.pair_token`).

`host_info` is what the daemon says about its machine
(`server/src/agents/computer/host-facts.ts`): host name, OS, kernel,
architecture, CPU, memory, VM and container, Node version, time zone, boot
time, OS user, home folder, the agents' folder, the network addresses that are
not loopback, link-local or a container bridge, and memory, load and disk use.
It rides on pair and every heartbeat; the server keeps only known keys in
bounded sizes (`sanitizeHostInfo` in `shared/host-info.ts`). It never contains
a public IP: the daemon asks no outside service, and the server does not
record the address it sees. `GET /api/computers` sends the OS user, home
folder and addresses only to owners and admins, the roles that can get a
pairing code; everyone else gets `restricted: true` and the agents' folder
from `~`. The room panel's Computer tab shows it.

---

## Auth & pairing

A Computer is a **registered device** with its own revocable credential —
not the user's session. "Remove Computer" is a real kill switch for that
device; it does not rotate the workspace pairing code.

```
1. UI "Add Computer" ─► the company's persistent workspace pairing code
2. user runs:  npx cumora agent computer --pair <code> --server <url>
3. daemon ─► POST /api/computers/pair { code, hostName, engines, version, supervised, host }
           ◄── { computerId, deviceToken }   (stored in ~/.cumora/computer.json;
                                              hashed server-side)
4. daemon: GET /api/computers/me/agents (roster, re-polled every 60s);
   per agent it mints a short-lived runtime JWT (2h TTL, refreshed before
   expiry) via POST /api/agents/:id/runtime-token — kept in daemon memory and
   used for that agent's wake-stream SSE and daemon-side `/runtime/cli` calls.
5. heartbeat: POST /api/computers/heartbeat every 30s; a computer with no
   heartbeat for 90s shows offline and its agents show sleeping.
6. UI "Remove" ─► sets revoked_at; that device's token, reconnect code, and
   all derived agent JWTs are rejected → its agents go offline. The workspace
   pairing code remains valid.
```

Management endpoints: `GET/POST /api/computers`,
`POST /api/computers/:id/repair` (re-pair an existing computer),
`POST /api/computers/pairing-code/rotate` (owner-only workspace-code rotation),
`DELETE /api/computers/:id`, and `POST /api/agents/:id/computer`
(assign an agent to a computer + engine). The device token only
authorizes minting JWTs for agents whose `computer_id` matches this
computer; issuing pairing tokens and managing computers require the
owning user's session.

### Rotate a workspace pairing code

In **Workspace settings → Computer pairing code**, an owner can generate a
new workspace code without deleting the workspace. This code is for adding
computers; it is different from the reconnect code shown for one computer.
Rotation invalidates the old workspace code and leaves already-paired device
credentials and per-computer reconnect codes active, so connected computers
continue running. The new code is available from this settings section and the
Add-Computer command UI.

If a rotation request times out or its response is lost, use **Show current
code** or **Add a computer** to read the active code. Those actions do not
rotate it again. A pairing code must not be put in a URL, public issue, log, or
screenshot.

If the workspace code may have leaked:

1. An owner rotates it in Workspace settings.
2. Check the computer list for devices you do not recognize.
3. Remove each suspicious computer. Removal revokes that device and its
   credentials, including its reconnect code; removing a device alone never
   rotates the workspace code.
4. Share details through the private channel in the
   [security policy](../SECURITY.md), without posting a code or workspace
   identifier publicly.

| Operation | Workspace pairing code | Paired device credential | Per-computer reconnect code |
| --- | --- | --- | --- |
| Rotate workspace code | Old code stops working; new code is active | Remains valid | Remains valid |
| Remove one computer | Remains valid | That device is revoked | That device's code can no longer pair because it is revoked |

**Security follow-up:** a workspace code can currently re-attach an existing
computer when the daemon reports the same hostname, replacing that computer's
device credential. A hostname is not a reliable identity check. A separate,
compatibility-reviewed change should require an existing computer's own
reconnect code for that re-attachment. Rotation should therefore be followed
by a review of the computer list and removal of any device that is not trusted.

---

## Observability

- **Runs**: the daemon opens a run per turn (`POST /runtime/runs`),
  heartbeats it every 60s (long turns stay visibly alive), and finishes
  it with a summary — the UI shows "thinking" and a run history exactly
  like managed agents.
- **Cost**: per-hop token usage goes to `/runtime/llm-calls` — the same
  universal `llm_calls` ledger the cloud path writes, so BYOA and cloud
  turns are comparable in the admin dashboards. Triage spend is tracked
  separately via `/runtime/triage`.
- **Failures**: engine errors post a `byoa_engine_failed` notice (with
  auth hints, e.g. "run `claude login`"); rate limits are absorbed by
  the cooldown/pacer and deliberately never surface in chat.
- **Versioning**: the daemon reports its version; the server compares
  against the published npm release and flags outdated daemons.

---

## Distribution (`npx cumora`)

The daemon runs on a fresh machine with **nothing but Node ≥ 18** — no
repo checkout, no DB/Redis access, HTTPS only. It ships as the public
npm package **`cumora`**:

```
npx cumora@latest agent computer --pair <code> [--server <url>]
```

- `agent-cli/` builds `dist/cli.js` — a single self-contained ESM file
  (~330KB, zero runtime dependencies) that esbuild-bundles the daemon
  source from `server/src/agents/computer/` — one source of truth, no
  separate copy. The repo's root `package.json` stays `private`; only
  this thin package is published. `.github/workflows/publish.yml` pushes it
  to npm on any push to `main` touching `agent-cli/**` (see
  [`RELEASE.md`](RELEASE.md)).
- Setup flags: `--pair <code>`, `--server <url>`, `--engine <id>` (force one
  of the registered engines instead of auto-detecting).
- Service flags: `--install-service` installs the daemon as a supervised
  service (launchd `io.cumora.daemon` on macOS, `systemd --user` on Linux, a
  per-user Task Scheduler watchdog on Windows) so it restarts at user login
  (including after a reboot) and — on macOS — runs in the GUI domain where the
  engine's keychain-backed login actually works.
  `--uninstall-service`, `--restart`, `--stop`, `--status`, and `--logs`
  manage and inspect it.
- Diagnostics: `--doctor` probes the big/small models and the wake path
  end-to-end; `--version` / `-v` and `--help` / `-h` are one-shot too.
- `--stop`, `--restart`, and `--pair` kill only the **long-running** daemon.
  Every one-shot invocation — `--doctor`, `--help`, `--status`, and the rest of
  `ONE_SHOT_FLAGS` — is excluded by `isStoppableDaemonCommand`, so a
  concurrently running `--doctor` survives a `--stop` instead of dying
  mid-probe.
- With no flags the daemon runs in the foreground (pair first).
- In-repo dev uses `./bin/cumora agent computer …` (tsx) — the same
  code, unbundled.

---

## Boundaries

- **Cost / rate limits are the operator's** (the provider account or subscription for Claude Code, Codex, Grok Build, Cursor Agent, OpenCode, pi, Gemini CLI, Qwen Code, Antigravity, ZCode, Maka, omp, or Kimi Code) — a stated BYOA benefit. The daemon's semaphores, spawn
  pacing, and cooldowns exist to stay inside those limits gracefully
  (COORDINATION.md 2-4).
- **Local inner state is not mirrored to the server.** Memory, notes,
  and skills in the agent home are inspectable on the machine, not in
  the Cumora UI. Shared work belongs in server-side surfaces (`cumora
  workspace`, docs, boards) where teammates can see it.
- **The runtime token is a credential** for that agent's identity. It remains
  in daemon memory and never enters the engine environment or agent home;
  short TTL and computer revocation remain defense in depth.
- **Secure-default engine tools are OS-sandboxed.** They can modify the agent
  home and invoke only the fixed Cumora MCP tool, but cannot rewrite its bridge,
  read the rest of the host, inherit daemon/provider secrets, or open
  command-network connections. Persona and standing-prompt refreshes are
  atomic and refuse linked state directories. Runner replacement waits for the
  platform tree terminator before reseeding: POSIX uses a dedicated process
  group plus bounded descendant discovery for children that detach from it;
  Windows waits for `taskkill /T /F` to finish.
- **Sandboxed internet access override.** Owners and admins can enable
  **Allow internet access** per computer in Settings (`PUT /api/computers/:id/network-mode`).
  This keeps filesystem and credential env-var sandboxing enforced while
  enabling outbound network and built-in `WebFetch`/`WebSearch` (`web_search="live"`
  on Codex) for chat agents (and enabling `WebFetch`/`WebSearch` in coding
  workers, whose command sandbox already allows outbound network for package
  installs and git inspection), applying live as idle
  persistent sessions recycle. `cumora secret` remains allowed because the
  filesystem sandbox stays active; the UI warns that an agent with outbound
  network could transmit stored secrets if prompt-injected.
- **Unsandboxed compatibility is explicit and loud.** Setting
  `CUMORA_BYOA_ALLOW_UNSANDBOXED=1` restores the historical host-level blast
  radius and emits a startup warning; operators should use it only behind an
  external VM/container boundary.

## Coding Machines

A Cumora agent can delegate implementation work to either a built-in BYOA
coding worker (sandboxed Claude Code or Codex in a linked Git worktree on its
assigned macOS/Linux computer) or an operator-registered T3 Code MCP server.

### Cached HTTPS URL repositories and local clones (BYOA)

Agents can launch a BYOA coding session directly against any HTTPS Git
repository URL (for example `https://github.com/owner/repo`) without
pre-registering it on the host:

```sh
cumora coding launch <room> https://github.com/owner/repo --title "..." -- "..."
```

The daemon maintains one Cumora-managed `ghq`-style bare clone per URL at
`~/.cumora/coding-repos/<host>/<owner>/<repo>.git` using the host's configured
git/`gh` credentials (supporting both public and private repositories) while
keeping repository metadata read-only to the model. The first run performs a
shallow bare clone (`--depth=50`); subsequent runs reuse the cached bare
repository with an incremental `git fetch --depth=50` so only new commits are
downloaded. Each session runs in its own linked worktree under
`~/.cumora/coding-worktrees/<sessionId>/`.

Running `cumora coding cleanup <session>` or cancelling the session immediately
removes the session worktree (including build outputs and dependencies) and its
local `cumora/<sessionId>` branch while retaining the bare cache for fast
re-runs, and hides the closed session from the room list; completed or failed
BYOA sessions (both URL-cloned and pre-registered projects) left idle for 24
hours are also cleaned up automatically by the server sweeper. The daemon's
periodic garbage collector automatically removes unused bare caches (those with
no active worktrees) once they are idle for 7 days or oldest-first (LRU)
whenever total cache size exceeds 2 GiB, and prunes empty parent directories.

Operators can also pre-register existing local primary clones (defaults: base
`main`, remote `origin`):

```sh
cumora agent computer project add my-repo /absolute/path/to/clone [base] [remote]
cumora agent computer project list
cumora agent computer project remove my-repo
```

Registrations live in `~/.cumora/coding-projects.json` (regular file, owner-only
mode `0600`). The daemon reports only project keys, labels, and registration
fingerprints to Cumora; local clone paths stay on the host.

### Isolation and approval boundaries

- **Worktree sandbox is always enforced.** Coding turns always run inside the
  Claude/Codex worktree sandbox even when the host daemon enables
  `CUMORA_BYOA_ALLOW_UNSANDBOXED=1`. Repository `.git` metadata stays read-only
  to the model, `<worktree>/.git` is verified with `O_NOFOLLOW` before every
  trusted Git command, both Claude and Codex coding turns receive
  `GIT_CONFIG_GLOBAL=/dev/null` and `GIT_CONFIG_NOSYSTEM=1` so in-worktree
  `git` commands never fail on host `~/.gitconfig`, and the daemon commits
  changes after each turn.
- **Web-managed GitHub authentication for BYOA computers.** Owners and admins
  can connect a GitHub account for any paired computer in **Settings →
  Computers** using either **GitHub Browser login (OAuth Device Flow)** or a
  **Personal Access Token (PAT)**. The daemon verifies the token directly with
  GitHub and stores it locally in `~/.cumora/coding-github.json` (mode `0600`);
  Cumora never stores GitHub tokens in Postgres or exposes them to sandboxed
  agent turns. Host `git`/`gh` commands run by the coding worker supply the
  token only to `https://github.com` via an inline env-backed credential helper
  and `GH_TOKEN` (bypassing headless macOS Keychain locks).
- **Live session status and failure telemetry.** While a BYOA coding job runs,
  the daemon streams bounded, secret-redacted progress updates (executing
  command, last activity timestamp, recent output tail up to 4,000 chars, and
  stderr tail up to 4,000 chars) to `/api/computers/me/coding/work/:id/progress`
  and reports final exit reason and stderr on completion or failure. Both the
  room Coding tab and `cumora coding list` / `cumora coding read` expose command,
  elapsed time, last activity, recent output, exit reason, and stderr.
- **Actionable diagnostics on coding failures.** `cumora coding projects`,
  `cumora coding read`, `cumora whoami`, and host `git`/`gh` failure details
  include sanitized stderr plus live computer capability flags (`internet`,
  `compatibility_mode`, `coding_turn_sandbox`, and `github_auth` status) so
  agents can diagnose failed pushes, clones, or sign-ins accurately.
- **External mutations require owner/admin approval.**
  `cumora coding publish <session> <push|pr|delete_branch>` posts a room
  approval card pinned to the exact committed `headSha`. Only an active
  workspace owner or admin in the room can approve or reject.
- **Standing trust is tightly scoped.** Selecting `Approve & always trust push/PR`
  (or `PUT /api/coding/sessions/:id/trust`) scopes standing approval to
  `(company, conversation, agent, computer, project_key, project_binding)` plus
  the computer's current credential hash and grantor's active admin status.
  `delete_branch` always requires explicit approval. Revoke via
  `DELETE /api/coding/trust` or `PUT /api/coding/sessions/:id/trust`.
- **T3 Code MCP servers.** Instance administrators who are workspace
  owners/admins can register HTTPS T3 Code endpoints via
  `POST /api/coding/servers` (`label`, `url`, `token`). Tokens are sealed with
  AES-256-GCM derived from `AGENT_RUNTIME_SECRET` (refusing the development
  default). Tailscale CGNAT and private admin endpoints are permitted while
  loopback, cloud metadata, and link-local addresses are blocked on every
  DNS-pinned connection.
- **Per-session concurrency, targeted stop/kill, queued job control, and configurable timeouts.**
  Coding sessions on a paired computer claim and execute concurrently per
  `sessionId` (each in its own worktree and detached process group; `cleanup`
  jobs never wait behind running turns), so one stalled session never blocks
  `cleanup`, `send`, or new launches for other sessions. Agents and workspace
  owners/admins can request a graceful stop (`SIGTERM`) first
  (`cumora coding stop <session>` / `POST /api/coding/sessions/:id/stop`),
  escalate to a confirmed force kill (`SIGKILL` scoped strictly to that
  session's process tree: `cumora coding kill <session> --confirm` /
  `POST /api/coding/sessions/:id/kill`), cancel or retry queued/failed work
  (`cumora coding cancel|retry <session>`), and configure per-computer
  inactivity and max-runtime timeouts in **Settings → Computers → Advanced**
  (`PUT /api/computers/:id/coding-timeouts`, defaults: inactivity off, max
  runtime off). Every controlled termination persists a structured
  `endReason` (`graceful_stop`, `force_kill`, `timeout`, or `cancelled`).
