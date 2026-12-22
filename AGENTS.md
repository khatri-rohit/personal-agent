<!-- nx configuration start-->
<!-- Leave the start & end comments to automatically receive updates. -->

# General Guidelines for working with Nx

- For navigating/exploring the workspace, invoke the `nx-workspace` skill first - it has patterns for querying projects, targets, and dependencies
- When running tasks (for example build, lint, test, e2e, etc.), always prefer running the task through `nx` (i.e. `nx run`, `nx run-many`, `nx affected`) instead of using the underlying tooling directly
- Run Nx as `npx nx …` or `nx …` (global CLI is fine). This workspace uses npm (`package-lock.json`). Do not use pnpm.
- You have access to the Nx MCP server and its tools, use them to help the user
- For Nx plugin best practices, check `node_modules/@nx/<plugin>/PLUGIN.md`. Not all plugins have this file - proceed without it if unavailable.
- NEVER guess CLI flags - always check nx_docs or `--help` first when unsure

## Scaffolding & Generators

- For scaffolding tasks (creating apps, libs, project structure, setup), ALWAYS invoke the `nx-generate` skill FIRST before exploring or calling MCP tools

## When to use nx_docs

- USE for: advanced config options, unfamiliar flags, migration guides, plugin configuration, edge cases
- DON'T USE for: basic generator syntax (`nx g @nx/react:app`), standard commands, things you already know
- The `nx-generate` skill handles generator discovery internally - don't call nx_docs just to look up generator syntax

<!-- nx configuration end-->

# Personal Assistant

Nx monorepo for a personal agent harness: **one app** (`apps/agent`), one process and one port (3333) serving the API and the chat UI, built from libraries. One runtime (`agent-core`), two bindings: **Home** (chat, optional web) and **Workspace** (folder-bound coding tools). What it is: [README.md](./README.md). Why it works this way: [ARCHITECTURE.md](./ARCHITECTURE.md). Setup, settings, checks and releases: [CONTRIBUTING.md](./CONTRIBUTING.md), which also says which doc holds what. The browser tool for users: [BROWSER.md](./BROWSER.md).

`apps/web` is the chat product. `apps/eval` is the measurement viewer. They are not the same UI.

## Modules

| Project                  | Role                                                                                              | Use                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------ | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `packages/agent-models`  | Shared shapes. Imports nothing.                                                                   | Events, ledger, trace, threads, plans, modes (`HOME_MODE` / `WORKSPACE_MODE`), review artifact. One file per family under `src/lib/` (`event.ts`, `ledger.ts`, `trace.ts`, `run.ts`, `thread.ts`, `mode.ts`, `review.ts`, …).                                                                                                                                                                                                              |
| `packages/agent-core`    | Host-agnostic runtime. No HTTP, DOM, or database.                                                 | Loop, tools, context, model calls, sub-agents, System 1. Public surface is `src/index.ts`; the rest stays internal.                                                                                                                                                                                                                                                                                                                        |
| `packages/agent-service` | The one owner of host state (`type:service`). No HTTP.                                            | `createAgentService({ config })` + `loadConfig(env)`: thread store, ledger, runs (`start-run`, `run-context`, compaction, titles), memory, skills, models/capacity, System 1, checkpoints, traces. One instance per process.                                                                                                                                                                                                               |
| `packages/agent-http`    | HTTP adapter (`type:adapter`).                                                                    | `createApp(service, logger, { uiDir, browser, pickFolder })`: routes from `API_ROUTES`, access (the server's own page needs no sign-in; any other caller needs the token), logging, errors, the voice (Speaches) proxy, the static chat UI.                                                                                                                                                                                                |
| `packages/agent-client`  | The only HTTP client (`type:client`).                                                             | Route table methods/URLs, bearer token for processes. Used by web and the eval runner.                                                                                                                                                                                                                                                                                                                                                     |
| `apps/agent`             | **The** deployable (`type:app`).                                                                  | `web` / `start` (default), `serve`, `auth`, `run` (the isolated in-process CLI run), `doctor`, `update`. Installable: `npm run package` makes one file that needs no repo ([INSTALL.md](./INSTALL.md)); `npm run pack-smoke` proves it. Reads an env file only with `--dev-env <file>` (the repo's npm scripts pass it). Owns the OS folder picker. The build embeds the web dist as `dist/ui`. Public names: `agent-models` `product.ts`. |
| `apps/web`               | Vite SPA chat (react-router). Imports `agent-models` and `agent-client` only, never `agent-core`. | Composer, thread view, sidebar, usage meters. Rebuilds from the ledger; SSE is the live path. Served by `apps/agent` on the same origin; produces assets, not a process.                                                                                                                                                                                                                                                                   |
| `packages/agent-eval`    | Read-only measurement. Imports `agent-models` only, never `agent-core`.                           | Readers, metrics, trial runner, gate. Trials talk to the HTTP API; they do not run a second loop.                                                                                                                                                                                                                                                                                                                                          |
| `apps/eval`              | Next.js viewer over `agent-eval`. Does not import `agent-core`.                                   | Suite results, run traces, usage, thread/run **Review**. Not the chat UI.                                                                                                                                                                                                                                                                                                                                                                  |
| `evals/`                 | Task corpus (not an Nx project).                                                                  | `evals/tasks` (`regression/`, `matrix/`), `evals/baselines`.                                                                                                                                                                                                                                                                                                                                                                               |

Lint (`@nx/enforce-module-boundaries` in `eslint.config.mjs`) matches this, using dependency tiers: `type:data` (agent-models) ← `type:engine` (agent-core, agent-eval) ← `type:service` ← `type:adapter` ← `type:app`; `type:client` and `type:ui` (web) see only data and client. `apps/eval` is `scope:eval` and may not import anything tagged `runtime:core` (agent-core). Every project has an explicit `lint` target, so `nx run-many -t lint` enforces these rules everywhere.

**Behaviour guards** (keep green): `packages/agent-http/src/lib/__contract__/` pins every HTTP route, the access rules, the static UI and SSE, plus one golden Workspace run with a scripted model (`__golden__/workspace-run.json`); `apps/agent/src/__tests__/local-run.contract.test.ts` pins the isolated CLI run (`__golden__/local-run.json`); `agent-core` `loop/__replay__/` pins event and trace order. A deliberate behaviour change re-records them (`vitest -u`) and says why in the commit. CI (`.github/workflows/ci.yml`) runs them on Linux, macOS and Windows on every PR, plus pack-smoke; `npm run check` runs the same checks locally before a push. Goldens must be byte-identical on every OS: text read into a prompt goes through `normalizeNewlines`.

## Chat flow

```
apps/web composer (features/composer), same origin as the API (agent serve, :3333)
  → POST /api/agent/run          packages/agent-http/src/lib/runs/runs.routes.ts
  → start the run                packages/agent-service/src/lib/runs/start-run.ts
  → assemble run context         runs/run-context.ts (ledger, memory, skills, workspace, compaction)
  → RunManager.start             packages/agent-core/src/lib/run/run-manager.ts
  → runLoop                      packages/agent-core/src/lib/loop/loop.ts
  → GET /api/agent/run/:id/events  SSE AgentEvent
  → chat-store / use-agent-run   apps/web/src/features/conversation/
```

One active run per thread, in process memory. A live run's buffer replays every event to a reconnecting client, except the deltas of messages already completed (`assistant.completed` carries the text). After `RUN_HANDLE_TTL_MS` (5 minutes) the process keeps only the run's `run.settled`; a run it never ran (e.g. after a restart) is 404, and the client then rebuilds from `GET /api/agent/threads/:id/ledger`. A message sent while a run is going is queued on the host (`runs/queue.ts`, `sessions/<id>/queued.json`) and started once the run settles. One server per home: `apps/agent/src/home-lock.ts` (`AGENT_HOME/server.lock`); where it listens: `server-file.ts` (`server.json`). Retry/edit **rewinds** (truncates) the ledger. Title generation (`runs/thread-title.ts`) is maintenance, not on the request path.

**Home vs Workspace** is `packages/agent-models/src/lib/mode.ts`: allowed tools, global tools, iteration/token/wall limits. Home is chat; Workspace adds folder-jailed coding tools (`edit_file`, `run_terminal`, `delegate`, `diff`).

## Disk layout (`AGENT_HOME`)

Host-owned. Typical path: `.local/personal-assistant/`.

| Path                                                           | What                                                                             |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `catalog.db`                                                   | Thread index (SQLite).                                                           |
| `sessions/<threadId>/ledger.jsonl`                             | Active tape. Append-only until rewind.                                           |
| `sessions/<threadId>/traces/<runId>.jsonl`                     | Per-run facts core recorded (schema `TRACE_SCHEMA_VERSION`).                     |
| `sessions/<threadId>/` blobs                                   | Large bodies, recorded model-call payloads.                                      |
| `sessions/<threadId>/artifacts/`                               | Files a tool stored for the user (screenshots). Named on the tool row.           |
| `reviews/<threadId>.json`                                      | Stored thread Review (eval app).                                                 |
| `credentials.json`, `ollama-local.json`, `model-settings.json` | The saved Ollama key; the local Ollama's address; model roles and web fallbacks. |
| `browser.json`                                                 | The Playwright Extension's token (`pa browser setup`).                           |
| `browser/`                                                     | The browser helper (`helper-<version>/`) and downloads (`output/<threadId>/`).   |
| `api-token`                                                    | What local processes send. It cannot answer approvals: only the chat page can.   |
| `logs/agent.log`                                               | The server's log.                                                                |
| `allowlists/<workspace-key>.json`                              | Graduated "always allow" spawn rules per workspace (approval store).             |

Eval reads these files. It does not re-derive what core already put in the trace.

## Runtime (major files)

**Loop** — `packages/agent-core/src/lib/loop/`

- `loop.ts` — iteration: model turn → tools → budget/limits → finish. Replay snapshots in `__replay__/` pin event/trace order.
- `limits.ts`, `run-budget.ts` — iteration, tool-call, token, and wall caps.
- `admission.ts` — whether a tool call runs, is answered instead, or ends the run (unknown tools, read storms, repeats, identical outcomes, report-only reserve, posture, research gate); returns a verdict `turn-tools.ts` applies.
- `page-run.ts`, `page-guard.ts` — browser calls (traits `dependsOn: 'page'`): one page view per turn on the last call, the rest of a turn is not run after a failure, and circles are judged by the page that came back (note at 5 tries with no new page, stop at 8), not by the arguments.
- `progress-steering.ts` — stall / research-gate (absolute marks 750k / 1.25M).
- Loop passes and the `run-state.ts` helpers take `RunState` directly (one shared state type; the old per-pass `Pick` views were dropped). Every run ends through `turn-finish.ts` `endRun`.
- `model-call.ts`, `call-model.ts`, `call-record.ts` — the model call; `call-model.ts` owns its protocol (request row, retry, usage charge, response row) for the main turn, the final answer and the hard-cap summary; optional content-addressed recording of exactly what the model saw.
- `to-ledger-record.ts` — loop output → ledger row.

**Run** — `packages/agent-core/src/lib/run/`

- `run-manager.ts` — one `RunHandle` per active run: start, cancel, wait, events; `requestChoice` / `requestApproval` and their resolve paths.
- `pending-requests.ts` — one pending prompt machine (choice or approval): fresh id, abort wiring, resolve/delete.

**Context** — `packages/agent-core/src/lib/context/`

- `assemble-context.ts` — builds the prompt. Old tool results stub first, then attachments; large bodies spill to blobs; tape compact last.
- `residency.ts` — in-run residency: two optional evictions (superseded copies leave; card-only steps fold into the extractive recap), kept only when they pay for the cached prefix they break (`reshape-cost.ts`: ride along another break, or free ≥ the run model's payback share of the cached tokens they re-bill — `reshapePaybackShare` in `agent-models/src/lib/pricing.ts`, from the model's cached/uncached prices and the measured calls left in a run, ≈0.47 for GLM 5.x; superseded copies judged cut by cut, ephemeral re-reads always leave), plus the window guard's size pass (`(evicted)` cards with a sha). Past the hard cap (`hardCapTokens` in `agent-models/src/lib/context.ts`) the loop forces one mid-run compaction: a model-call sectioned summary with the extractive recap as fallback; when earlier turns alone fill the window the run stops as `limit.context`. The boundary that runs it is `loop/residency-pass.ts`. Between-run marks (`compactionMarks`) leave the next run room: trigger = hard cap − `RUN_ROOM_TOKENS`, target = half the trigger. Both compactions put back the files the folded turns edited (`restore-files.ts`, Workspace only, `restoreFilesTokens`).
- Host-side between-run compact: `packages/agent-service/src/lib/runs/compaction.ts`. Window size: `packages/agent-service/src/lib/models/model-runtime.ts` + `agent-models/src/lib/context.ts`.

**Tools** — `packages/agent-core/src/lib/tools/`

- `registry.ts` — `listTools()` is the builtin array; `createRunToolset` keeps tools whose `availability` matches the mode (optional = composer `webSearch`).
- `web/` — `web_search` (opt-in), `web_fetch` (always).
- `browser/` — the user's Chrome through `BrowserPort` (opt-in). `tools.ts` is the table; `permission.ts` decides from the page itself (role and name of a ref), never from the model's words; `render.ts` keeps every text from the site inside the untrusted block.
- `workspace/` — path jail, one file per Tool (`read_file`, `edit_file`, `run_terminal`, …). `shell.ts` picks the one shell `run_terminal` uses (Git Bash on Windows, bash elsewhere; PowerShell or `/bin/sh` only without bash; never cmd.exe); `command-policy.ts` reads paths by the OS and syntax by that shell.
- `memory.ts`, `plan.ts`, `offer-choice.ts`, `recall.ts`, `skills/` (`catalog.ts` scan/list, `load-skill.ts` the Tool).
- Memory / posture / path jail are deterministic gates (`memory/gate.ts`), not prompt text.

**Model and System 1**

- `model/client.ts`, `model/stream.ts` — Ollama (cloud or local). Core reads no env for it: the service sets the key and URLs (`configureOllama`).
- `system1/port.ts` — classifier: state + questions → scores (`ask` / `report`). Not a writer. Host wires it in `packages/agent-service/src/lib/runs/system1-runtime.ts`; it runs only while `features/local-features.ts` finds its model.

**Sub-agents** — `packages/agent-core/src/lib/subagent/` (`delegate.ts`, `profiles.ts`, `runner.ts`). Host: `packages/agent-service/src/lib/runs/subagent-host.ts`. Profiles: explore, review, advisor, user agents under `$AGENT_HOME/agents/`. Children cannot nest; cancelled with the parent.

**Events** — `packages/agent-models/src/lib/event.ts` is the live API shape. Core emits (`events/emitter.ts`, `events/trace.ts`); API streams; web reduces; eval reads the on-disk trace/ledger.

## Hosts (major files)

**App** — `apps/agent/src/`

- `main.ts` — the commands. The engine reads env when it loads, so commands import it only after `--dev-env` is applied.
- `runtime.ts` — the three roots: install (found from the running file), home (the user's data), project (the cwd, untrusted: nothing in it configures the harness).
- `serve.ts` — `createAgentService` + `createApp` + `listen`; `server-client.ts`, `auth.ts`, `browser.ts` and `doctor.ts` are the other commands' parts.
- `run.ts`, `local-run.ts` — the isolated CLI run (no threads, memory, user skills or System 1; traces to `AGENT_HOME/traces/`).
- `pick-folder.ts` — the native folder dialog (an OS port passed to `createApp`).

**Service** — `packages/agent-service/src/lib/`

- `config.ts` — `loadConfig`: the host's env parsed once into a typed `AgentConfig` (nothing downstream reads raw env); `service.ts` — `createAgentService`; `errors.ts` — `ServiceError`.
- `threads/thread-store.ts` — the facade over one thread store; behind it `thread-catalog.ts` (SQL, FTS, cursor), `ledger-log.ts` (JSONL, head seq, per-thread queue), `thread-artifacts.ts` (blobs, plans, snapshots, task records), `thread-paths.ts`; `threads/workspace.ts`, `checkpoints.ts`.
- `runs/start-run.ts`, `queue.ts` (the queued message), `run-context.ts`, `compaction.ts`, `thread-title.ts`, `subagent-host.ts`, `system1-runtime.ts`.
- `browser/` — `browser-setup.ts` (helper and token), `browser-sessions.ts` (one connection per thread, kept between runs), `browser-session.ts` (MCP calls, secrets hidden), `browser-text.ts` (the only file that knows Playwright's text format). The agent never opens the chat page: it answers approvals (`setOwnAddress`).
- `platform/atomic-write.ts` (every replace-a-file write; `jsonFileText` / `writeJsonAtomic` for pretty JSON), `platform/workspace-key.ts` (the per-workspace file key), `platform/trace-sink.ts`; `memory/`, `skills/`.
- `models/ollama-connection.ts` (the key and URLs), `models/provider-models.ts` (what each provider offers now), `models/model-settings-store.ts`; `features/local-features.ts` (which optional local features work now: Speaches, System 1); `voice/`.

**HTTP** — `packages/agent-http/src/lib/`

- `app.ts` — `createApp`: Host guard, `/api` access guard, routers from `API_ROUTES`, voice, static UI.
- `platform/access.ts` (who may call what), `host.routes.ts`, `static-ui.ts`, `logger.ts`, `http-errors.ts`.
- `<topic>/<topic>.routes.ts` — threads (CRUD, ledger, workspace pick), runs (start, cancel, choice, SSE), memory, skills, models; `voice/voice.routes.ts`.

**Web** — `apps/web/src/`

- `main.tsx` — router (`/`, `/chat/:threadId`) and the `#folder=` open (a folder the server already knows); `app/home-page.tsx`, `app/chat-page.tsx`; `vite.config.mts` (dev proxy `/api` → :3333).
- `features/conversation/` — `use-agent-run`, `chat-store`, message list, cards (`thread-session` is the SSE/ledger client).
- `features/composer/` — input, model/thinking/web/skills/voice.
- `features/threads/` — sidebar, spaces, workspace picker.
- `features/usage/` — context and account meters.
- `features/models/` — the providers (Ollama Cloud, Ollama Local): setup, live model lists, which model a send uses; `lib/local-features.ts` — which voice and System 1 controls show.
- `api/` — HTTP clients, one per topic (over `agent-client`; `API_BASE` is `''`, same origin).

## Eval flow

Trials: `packages/agent-eval/src/runner/runner.ts` grades a task by calling the **same HTTP API** (`runner/api-client.ts`), then reading the thread’s ledger/traces. Budget stop cancels a trial at 2× its token budget. Gate/baseline: `gate/`. CLI entry: `cli/main.ts`.

Viewer (`apps/eval`): server pages over those readers — `/results`, `/results/[id]`, `/runs/[id]`, `/threads/[id]`, `/usage`. Home path: `apps/eval/src/lib/home.ts`.

**Review** (thread/run performance, not the `delegate(review)` sub-agent):

- Digest: `packages/agent-eval/src/analyze/review.ts` (`analyzeThread`, `buildReviewInput`) — metrics + ≤5 `run_finish` excerpts, no whole-trace dump.
- Types: `packages/agent-models/src/lib/review.ts` (`ReviewArtifact`, `reviewFingerprint`).
- UI: `apps/eval/src/review/` (verdict, CTA, store, narrative). Destination is `/threads/[id]/review`. Thread and run pages link/run a review; they are not the review document. Unchanged fingerprint serves `reviews/<threadId>.json`; narrative is one bounded JSON call over the digest.
