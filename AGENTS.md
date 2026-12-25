# Personal Assistant

Turborepo monorepo (npm workspaces) for a personal agent harness: **one app** (`apps/agent`), one process and one port (3333) serving the API and the chat UI, built from libraries. One runtime (`agent-core`), two bindings: **Home** (chat, optional web) and **Workspace** (folder-bound coding tools). What it is: [README.md](./README.md). Why it works this way: [ARCHITECTURE.md](./ARCHITECTURE.md). Setup, settings, checks and releases: [CONTRIBUTING.md](./CONTRIBUTING.md), which also says which doc holds what. The browser tool for users: [BROWSER.md](./BROWSER.md).

## Commands

Run tasks from the repo root. Turborepo builds what a task needs first, and skips what has not changed.

| Command                                         | Does                                                                     |
| ----------------------------------------------- | ------------------------------------------------------------------------ |
| `npm run check`                                 | Lint, typecheck, test and build what you changed, and what depends on it |
| `npm run typecheck` / `test` / `lint` / `build` | One task in every package                                                |
| `npx turbo run test --filter=@agent/agent-core` | One task in one package                                                  |
| `npm run dev`                                   | The API on :3333 and the chat page on :4200, both reloading on change    |
| `npm run eval -- <command>`                     | The eval tools (`run`, `validate`, `gate`, `metrics`, …)                 |

Tasks are the `scripts` of each `package.json`; `turbo.json` says what runs before what. Use npm (`package-lock.json`), not pnpm.

`apps/web` is the chat product. `apps/eval` is the measurement viewer. They are not the same UI.

## Modules

| Project                  | Role                                                                                                | Use                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ------------------------ | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `packages/agent-models`  | Shared shapes. Imports nothing.                                                                     | Events, ledger, trace, threads, plans, modes (`HOME_MODE` / `WORKSPACE_MODE`), review artifact. One file per family under `src/lib/` (`event.ts`, `ledger.ts`, `trace.ts`, `run.ts`, `thread.ts`, `mode.ts`, `review.ts`, …).                                                                                                                                                                                                              |
| `packages/agent-core`    | Host-agnostic runtime. No HTTP, DOM, or database.                                                   | Loop, tools, context, model calls, sub-agents, System 1. Public surface is `src/index.ts`; the rest stays internal.                                                                                                                                                                                                                                                                                                                        |
| `packages/agent-service` | The one owner of host state (`type:service`). No HTTP.                                              | `createAgentService({ config })` + `loadConfig(env)`: thread store, ledger, runs (`start-run`, `run-context`, compaction, titles), memory, skills, models/capacity, System 1, checkpoints, traces. One instance per process.                                                                                                                                                                                                               |
| `packages/agent-http`    | HTTP adapter (`type:adapter`).                                                                      | `createApp(service, logger, { uiDir, browser, pickFolder })`: routes from `API_ROUTES`, access (the server's own page needs no sign-in; any other caller needs the token), logging, errors, the voice (Speaches) proxy, the static chat UI.                                                                                                                                                                                                |
| `packages/agent-client`  | The only HTTP client (`type:client`).                                                               | Route table methods/URLs, bearer token for processes. Used by web and the eval runner.                                                                                                                                                                                                                                                                                                                                                     |
| `apps/agent`             | **The** deployable (`type:app`).                                                                    | `web` / `start` (default), `serve`, `auth`, `run` (the isolated in-process CLI run), `doctor`, `update`. Installable: `npm run package` makes one file that needs no repo ([INSTALL.md](./INSTALL.md)); `npm run pack-smoke` proves it. Reads an env file only with `--dev-env <file>` (the repo's npm scripts pass it). Owns the OS folder picker. The build embeds the web dist as `dist/ui`. Public names: `agent-models` `product.ts`. |
| `apps/web`               | Vite SPA chat (react-router). Imports `agent-models` and `agent-client` only, never `agent-core`.   | Composer, thread view, sidebar, usage meters. Rebuilds from the ledger; SSE is the live path. Served by `apps/agent` on the same origin; produces assets, not a process.                                                                                                                                                                                                                                                                   |
| `packages/agent-eval`    | Read-only measurement. Imports `agent-models` only, never `agent-core`.                             | Readers, metrics, trial runner, gate. Trials talk to the HTTP API; they do not run a second loop.                                                                                                                                                                                                                                                                                                                                          |
| `apps/eval`              | Next.js viewer over `agent-eval`. Does not import `agent-core`.                                     | Suite results, run traces, usage, thread/run **Review**. Not the chat UI.                                                                                                                                                                                                                                                                                                                                                                  |
| `evals/`                 | Tasks that measure the agent with a real model ([evals/README.md](./evals/README.md)). Not shipped. | Add one when the agent got something wrong. `baseline.json` is what `gate` compares with.                                                                                                                                                                                                                                                                                                                                                  |

Lint enforces this. `MAY_IMPORT` in `packages/config/eslint.js` lists which packages each package may import: data (agent-models) ← client and engine (agent-core) ← service ← HTTP ← app. The chat UI and the eval viewer never import agent-core. `turbo boundaries` (part of `npm run lint`) checks that each package declares what it imports and never reaches into another one by path. A new package gets a line in that table.

**Packages export their TypeScript** (`"exports": { ".": "./src/index.ts" }`) and have no build: esbuild, Vite, Next and Vitest compile it with the app that uses it. Only the apps have a `build`. `packages/config` holds the shared TypeScript, ESLint and Vitest settings.

**Inside agent-core**, the folders of `src/lib` are layers, and a folder imports only from the ones before it. `LAYERS` in `packages/agent-core/eslint.config.mjs` holds the order, and lint enforces it:

```
shared → policy → model → skills → memory → agents → tools → state → prompts
  → context → system1 → events → loop → run → subagent
```

**Behaviour guards** (keep green): `packages/agent-http/src/lib/__contract__/` pins every HTTP route, the access rules, the static UI and SSE, plus one golden Workspace run with a scripted model (`__golden__/workspace-run.json`); `apps/agent/src/__tests__/local-run.contract.test.ts` pins the isolated CLI run (`__golden__/local-run.json`); `agent-core` `loop/__tests__/__replay__/` pins event and trace order. A deliberate behaviour change re-records them (`vitest -u`) and says why in the commit. CI (`.github/workflows/ci.yml`) runs them on Linux, macOS and Windows on every PR, plus pack-smoke; `npm run check` runs the same checks locally before a push. Goldens must be byte-identical on every OS: text read into a prompt goes through `normalizeNewlines`.

## Chat flow

```
apps/web composer (features/composer), same origin as the API (agent serve, :3333)
  → POST /api/agent/run          packages/agent-http/src/lib/runs/runs.routes.ts
  → start the run                packages/agent-service/src/lib/runs/queue.ts → start-run.ts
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

| Path                                                           | What                                                                                            |
| -------------------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `catalog.db`                                                   | Thread index (SQLite).                                                                          |
| `sessions/<threadId>/ledger.jsonl`                             | Active tape. Append-only until rewind.                                                          |
| `sessions/<threadId>/traces/<runId>.jsonl`                     | Per-run facts core recorded (schema `TRACE_SCHEMA_VERSION`).                                    |
| `sessions/<threadId>/` blobs                                   | Large bodies, recorded model-call payloads.                                                     |
| `sessions/<threadId>/artifacts/`                               | Files a tool stored for the user (screenshots). Named on the tool row.                          |
| `reviews/<threadId>.json`                                      | Stored thread Review (eval app).                                                                |
| `credentials.json`, `ollama-local.json`, `model-settings.json` | The saved provider keys; the local Ollama's address; summary model and web sources.             |
| `browser.json`                                                 | The Playwright Extension's token (`pa browser setup`).                                          |
| `browser/`                                                     | The browser helper (`helper-<version>/`) and downloads (`output/<threadId>/`).                  |
| `api-token`                                                    | What local processes send. It cannot answer approvals: only the chat page can.                  |
| `usage/`                                                       | One row per run (`usage.jsonl`) and per small call (`side-calls.jsonl`): tokens and list price. |
| `logs/agent.log`                                               | The server's log.                                                                               |
| `allowlists/<workspace-key>.json`                              | Graduated "always allow" spawn rules per workspace (approval store).                            |

Eval reads these files. It does not re-derive what core already put in the trace.

## Runtime (major files)

**Loop** — `packages/agent-core/src/lib/loop/`

One step, in order. `RunState` (`run-state.ts`) is what the phases share, grouped by purpose. Replay snapshots in `__tests__/__replay__/` pin the event and trace order.

| Step                           | Files                                                                                                                                                                                              |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The step itself                | `loop.ts`                                                                                                                                                                                          |
| Make the prompt fit the window | `window-guard.ts` (also per result, as it joins)                                                                                                                                                   |
| Stop at a limit                | `limits.ts`, `run-budget.ts` (steps, tool calls, tokens, time)                                                                                                                                     |
| Pick the effort                | `effort-control.ts`: System 1's route, a floor while stuck, one rung up after trouble                                                                                                              |
| Add the harness card           | `state-card.ts`, `steering-notes.ts`; `plan-follow.ts`: what the card repeats of the steps this run took on, and the open steps it is asked about before it ends                                   |
| Call the model                 | `call-model.ts` owns the protocol (request row, one retry, charge, response row) for the main turn, the final answer and the hard-cap summary; `model-call.ts`, `model-retry.ts`, `call-record.ts` |
| Admit the tool calls           | `admission.ts`: run it, answer it instead, or end the run                                                                                                                                          |
| Run them                       | `turn-tools.ts` in stages; `tool-context.ts` (what a tool receives), `tool-result.ts` (what the prompt gets back), `call-attachments.ts` (images, files, web sources)                              |
| Browser calls                  | `page-run.ts`, `page-guard.ts`: one page view per turn, and circles judged by the page that came back (note at 5 tries, stop at 8)                                                                 |
| Shrink the prompt              | `residency-pass.ts` after a tool turn, `hard-cap.ts` past the hard cap; `reshape.ts` keeps the books for both                                                                                      |
| Finish                         | `turn-finish.ts`: every run ends through `endRun`                                                                                                                                                  |

- `trace-step.ts` — every trace row of a step goes through `traceStep` / `tracePolicyDecision`, which add the run and the step.
- `progress-steering.ts` — stall and research gate (absolute marks 750k / 1.25M). `to-ledger-record.ts` — loop output → ledger row.

**Run** — `packages/agent-core/src/lib/run/`

- `run-manager.ts` — one `RunHandle` per active run: start, cancel, wait, events; `requestChoice` / `requestApproval` and their resolve paths.
- `pending-requests.ts` — one pending prompt machine (choice or approval): fresh id, abort wiring, resolve/delete.

**Context** — `packages/agent-core/src/lib/context/`

- `assemble-context.ts` — the prompt of a new run: the text in front (`prefix-text.ts`), then the ledger as messages (`ledger-tape.ts`; old and oversized tool results shrink by `tool-stubs.ts`), then this send's own context. `context-report.ts` measures it for the meter.
- `carried-check.ts` — what runs that stopped early left unproven (edits without a check, or a red one), worked out from the ledger and never stored. The host passes it to the next run, and `TaskStateTracker.carry` starts from it.
- In a run, each pass that rewrites the prompt takes one `RunPrompt` (`run-prompt.ts`):
  - `working-set.ts` — which tool results leave, and in what order. What is left is a card with a sha (`cards.ts`).
  - `recap.ts` — older steps folded into one message.
  - `read-dedupe.ts` — a repeated read gets a pointer, and re-reads of removed text have a budget.
  - `reshape-cost.ts` — an optional rewrite is kept only when it pays for the cached prefix it breaks: it rides along another break, or frees at least `reshapePaybackShare` (`agent-models/src/lib/pricing.ts`, ≈0.47 for GLM 5.x) of the tokens it re-bills. Ephemeral re-reads always leave.
- Past the hard cap (`hardCapTokens`) the loop forces one compaction: a written summary (`sectioned-summary.ts`), or the extractive recap when that call fails. When earlier turns alone fill the window, the run stops as `limit.context`.
- Between runs: `packages/agent-service/src/lib/runs/compaction.ts` (trigger = hard cap − `RUN_ROOM_TOKENS`, target = half of it). Both compactions put back the files the folded turns edited (`restore-files.ts`, Workspace only). Window size: `agent-service` `models/model-runtime.ts` + `agent-models/src/lib/context.ts`.

**Tools** — `packages/agent-core/src/lib/tools/`

- `registry.ts` — `listTools()` is the builtin array; `createRunToolset` keeps tools whose `availability` matches the mode (optional = composer `webSearch`).
- `web/` — `web_search` (opt-in), `web_fetch` (always).
- `browser/` — the user's Chrome through `BrowserPort` (opt-in). `tools.ts` is the table; `permission.ts` decides from the page itself (role and name of a ref), never from the model's words; `render.ts` keeps every text from the site inside the untrusted block.
- `workspace/` — path jail, one file per Tool (`read_file`, `edit_file`, `run_terminal`, …). `shell.ts` picks the one shell `run_terminal` uses (Git Bash on Windows, bash elsewhere; PowerShell or `/bin/sh` only without bash; never cmd.exe); `command-policy.ts` allows, asks or denies from what a command does (`command-tokenizer.ts` splits the line, `command-program.ts` names the program and its paths, `command-asks.ts` lists what asks in any folder); it reads paths by the OS and syntax by that shell.
- `read-attachment.ts` — reads a file the user attached, by its id. In the tool list only when the chat has one. The host stores its text as a blob before the ledger row (`runs/store-uploads.ts`), so ledger and prompt hold a reference.
- Making files (Word, PDF, images) has no tool and no prompt line of its own: models do it with a script through `run_terminal`. `read_file` shows images, and `threads.file` downloads the result. A prompt line for it was measured and removed: it did not help (`evals/tasks/make-a-word-file`).
- `memory.ts`, `plan.ts` (`todo` writes steps, or reports them by id: `done`, `start`, `drop` with a reason), `offer-choice.ts`, `recall.ts`, `load-skill.ts` (the catalog is `lib/skills/`), `delegate.ts`, `record-finding.ts` (how evidence is written and read: `finding-evidence.ts`).
- `traits.ts` — what a tool declares about itself. The rest of core reads traits, never tool names.
- Memory / posture / path jail are deterministic gates (`memory/gate.ts`), not prompt text.

**Model and System 1**

- `model/client.ts`, `model/stream.ts` — one OpenAI client per provider (`ProviderId`: `cloud` and `local` are Ollama, `opencode` and `opencode-go` are OpenCode). Core reads no env for it: the service says where each is (`configureProviders`).
- `model/model-config.ts` — what a model can do, from `ollama-model-config.ts` or `opencode-models.ts`. A provider's differences are facts on `ModelConfig` (`reasoningField`, `fixedTemperature`, `alwaysThinks`, `price`), not checks in the loop. `model/reasoning.ts`: the reasoning some models must get back.
- `model/effort-ladder.ts` — the reasoning efforts a model offers, and which one a run asks for. `system1/effort.ts` routes between them.
- `system1/port.ts` — classifier: state + questions → scores (`ask` / `report`). Not a writer. Host wires it in `packages/agent-service/src/lib/runs/system1-runtime.ts`; it runs only while `features/local-features.ts` finds its model.

**Sub-agents** — profiles (explore, review, advisor, and user agents under `$AGENT_HOME/agents/`) are data in `packages/agent-core/src/lib/agents/`. The runs are in `lib/subagent/`: `runner.ts` (who may start, and the steps from brief to report), `parent-desk.ts` (slots, running briefs and promised tokens of one parent run), `child-setup.ts` (tools, budget, thread, opening messages), `child-run.ts` (run, bill, settle), `prompt.ts` (what the child is told), `report.ts` (what the parent gets). Host: `packages/agent-service/src/lib/runs/subagent-host.ts`. Children cannot nest, and are cancelled with the parent.

**Events** — `packages/agent-models/src/lib/event.ts` is the live API shape. Core emits (`events/emitter.ts`, `events/trace.ts`); API streams; web reduces; eval reads the on-disk trace/ledger.

## Hosts (major files)

**App** — `apps/agent/src/`

- `main.ts` — the commands. `--dev-env` is applied before any command runs; no module reads a setting while it loads.
- `runtime.ts` — the three roots: install (found from the running file), home (the user's data), project (the cwd, untrusted: nothing in it configures the harness).
- `serve.ts` — `createAgentService` + `createApp` + `listen`; `server-client.ts`, `auth.ts`, `browser.ts` and `doctor.ts` are the other commands' parts.
- `run.ts`, `local-run.ts` — the isolated CLI run (no threads, memory, user skills or System 1; traces to `AGENT_HOME/traces/`).
- `pick-folder.ts` — the native folder dialog (an OS port passed to `createApp`).

**Service** — `packages/agent-service/src/lib/`

- `config.ts` — `loadConfig`: the host's env parsed once into a typed `AgentConfig` (nothing downstream reads raw env); `service.ts` — `createAgentService`; `errors.ts` — `ServiceError`.
- `threads/thread-store.ts` — the facade over one thread store; behind it `thread-catalog.ts` (SQL, FTS, cursor), `ledger-log.ts` (JSONL, head seq, per-thread queue), `thread-artifacts.ts` (blobs, plans, snapshots, task records), `thread-paths.ts`; `threads/workspace.ts`, `checkpoints.ts`.
- `runs/queue.ts` (`startThreadRun`: start a run, then the message queued meanwhile), `start-run.ts` (one run), `run-context.ts`, `compaction.ts`, `thread-title.ts`, `subagent-host.ts`, `system1-runtime.ts`.
- `browser/` — `browser-setup.ts` (helper and token), `browser-sessions.ts` (one connection per thread, kept between runs), `browser-session.ts` (MCP calls, secrets hidden), `browser-text.ts` (the only file that knows Playwright's text format). The agent never opens the chat page: it answers approvals (`setOwnAddress`).
- `platform/atomic-write.ts` (every replace-a-file write; `jsonFileText` / `writeJsonAtomic` for pretty JSON), `platform/read-text.ts` (a missing file is empty, an unreadable one is an error: use it before any read-change-write), `platform/workspace-key.ts` (the per-workspace file key), `platform/trace-sink.ts`; `memory/`, `skills/`.
- `models/connections.ts` (every provider this process can reach) over `ollama-connection.ts` and `opencode-connection.ts` (address, key, check) and `credentials-file.ts` (the saved keys; one never touches another); `models/capacity.ts` (Ollama's balance and limits), `models/opencode-usage.ts` (Go meters, which refusals pause a run); `models/provider-models.ts` (what Ollama Cloud offers now), `models/model-settings-store.ts`, `models/small-call.ts` (every model call outside a run goes through it, so that it is counted), `models/side-call.ts` (the summary model);
- `usage/` — `usage-files.ts` (rows under `$AGENT_HOME/usage`), `usage-summary.ts` (rows to totals, pure), `usage-report.ts` (the summary, and the one-time fill of old runs from their traces). Usage is grouped by who bills: a cloud model through Ollama Local is the Ollama account's.
- `features/local-features.ts` (which optional local features work now: Speaches, System 1); `voice/`.

**HTTP** — `packages/agent-http/src/lib/`

- `app.ts` — `createApp`: Host guard, `/api` access guard, routers from `API_ROUTES`, voice, static UI.
- `platform/access.ts` (who may call what), `host.routes.ts`, `static-ui.ts`, `logger.ts`, `http-errors.ts`.
- `<topic>/<topic>.routes.ts` — threads (CRUD, ledger, workspace pick), runs (start, cancel, choice, SSE), memory, skills, models; `voice/voice.routes.ts`.

**Web** — `apps/web/src/`

- `main.tsx` — router (`/`, `/chat/:threadId`) and the `#folder=` open (a folder the server already knows); `app/home-page.tsx`, `app/chat-page.tsx`; `vite.config.mts` (dev proxy `/api` → :3333).
- `features/conversation/` — `use-agent-run`, `chat-store`, message list, cards (`thread-session` is the SSE/ledger client).
- `features/composer/` — input, model/thinking/web/skills/voice.
- `features/attachments/` — any attached file that is not an image becomes text here, in the page (`read-file.ts` is the one door: text, Word, PDF, and OCR in a worker for scanned pages). The server only ever gets text. The OCR models are in `apps/web/vendor/ocr`.
- `features/threads/` — sidebar, spaces, workspace picker.
- `features/settings/` — the Settings window (`settings-window.tsx`), one file per section; `openSettings(section)` opens it from anywhere.
- `features/usage/` — the context meter, and each account's limits in one shape (`account-limits.ts`).
- `features/models/` — the providers (Ollama, OpenCode): setup, live model lists, which model a send uses; `lib/local-features.ts` — which voice and System 1 controls show.
- `api/` — HTTP clients, one per topic (over `agent-client`; `API_BASE` is `''`, same origin).

## Eval flow

`npm run eval -- run` (`packages/agent-eval/src/cli/trials.ts`): `runner/server.ts` builds this checkout and starts it on an empty eval home (`.local/evals`, no skills or memory of the person who runs it) → per trial, `runner/workspace.ts` makes a fresh git workspace from the task's folder → `runner/runner.ts` sends the prompt through the **same HTTP API** as the chat page → `runner/score.ts` copies in the hidden tests and grades the end state. A run past twice its token budget is cancelled. `gate/` compares a run with `evals/baseline.json`. `validate` proves each task's grading without a model.

Viewer (`apps/eval`): server pages over those readers — `/results`, `/results/[id]`, `/runs/[id]`, `/threads/[id]`, `/usage`. Home path: `apps/eval/src/lib/home.ts`.

**Review** (thread/run performance, not the `delegate(review)` sub-agent):

- Digest: `packages/agent-eval/src/analyze/review.ts` (`analyzeThread`, `buildReviewInput`) — metrics + ≤5 `run_finish` excerpts, no whole-trace dump.
- Types: `packages/agent-models/src/lib/review.ts` (`ReviewArtifact`, `reviewFingerprint`).
- UI: `apps/eval/src/review/` (verdict, CTA, store, narrative). Destination is `/threads/[id]/review`. Thread and run pages link/run a review; they are not the review document. Unchanged fingerprint serves `reviews/<threadId>.json`; narrative is one bounded JSON call over the digest.
