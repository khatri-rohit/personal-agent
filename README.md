# Personal Assistant

A local **agent harness**: one process on your computer, one port (3333), serving the HTTP API (with SSE) and the chat UI. You talk in the browser. It can search the web. Started in a folder, it can read and edit files and run commands there.

The command is **`pa`**. The npm package is **`pa-ai`** (the name `pa` on npm belongs to someone else). Current version **0.1.1**. Models come from [Ollama](https://ollama.com) Cloud or Ollama on this machine.

Two bindings, one runtime (`@agent/agent-core`):

- **Home**: chat, with optional web search. Your user folder or a drive root opens as Home, not as a workspace.
- **Workspace**: the same chat, bound to one folder, with coding tools jailed to that folder.

The eval viewer (`apps/eval`) measures runs. It is not the chat UI.

This is an [Nx](https://nx.dev) monorepo. `apps/agent` is the one deployable: it embeds the Vite chat (`apps/web`) as `dist/ui`.

| You want                                      | Go here                                             |
| --------------------------------------------- | --------------------------------------------------- |
| Install `pa` without keeping the repo running | [INSTALL.md](./INSTALL.md)                          |
| Commands, voice, System 1                     | [apps/agent/README.md](./apps/agent/README.md)      |
| Change the harness                            | [AGENTS.md](./AGENTS.md) (read this before editing) |
| How to contribute                             | [CONTRIBUTING.md](./CONTRIBUTING.md)                |
| What protects you                             | [SECURITY.md](./SECURITY.md)                        |
| What changed                                  | [CHANGELOG.md](./CHANGELOG.md)                      |
| Speaches (dictation / Listen)                 | [docker/README.md](./docker/README.md)              |

---

## Install

The supported v1 install is a **tarball you build in this repo**, then `npm install -g` that file. Step-by-step for Windows, Linux and macOS: [INSTALL.md](./INSTALL.md). Node.js **24+**. On Windows, [Git for Windows](https://git-scm.com/download/win) so the agent can run commands in Git Bash.

Do not run `npm install -g pa-ai` without a path. That fetches a registry package. It does not install this checkout. Publishing to npm is still by hand; see [INSTALL.md](./INSTALL.md#publishing-to-npm).

After install, in the folder you want to work on:

```bash
pa start          # or `pa` / `pa web`: opens the chat
pa serve          # the same server, no browser
pa doctor         # what this install found
pa --help
```

The first time, choose where models run: **+** → **Provider** (Ollama Cloud with a [key](https://ollama.com/settings/keys), or Ollama Local at `http://127.0.0.1:11434`).

One server runs per home (`~/.local/personal-assistant` by default). A second start opens that folder in the same server. Ctrl+C in the first terminal stops it.

Voice (Speaches) and System 1 (local thinking picker) turn on when their service and model are running on this machine, and stay hidden otherwise. Details: [apps/agent/README.md](./apps/agent/README.md).

**Safety.** There is no sandbox. File tools stay inside the workspace folder; a command you approve runs with your permissions. [SECURITY.md](./SECURITY.md).

---

## What the harness does

The loop calls a model, runs tools, and stops on a budget. Same input should give the same gate verdict and the same eviction.

1. **The loop is a budget machine.** Each mode caps iterations, tool calls, prompt tokens and wall time (`packages/agent-core/src/lib/loop/limits.ts`). When the model loops, tune budgets and residency, not the system prompt.
2. **Context is a cache.** `assembleContext` keeps a stable prefix (system prompt, skills catalog, memory, rules) so the provider's prompt cache holds, and evicts by cost: old tool results become cards first, large bodies spill to blobs, older turns compact last. Anything evicted keeps a `sha256` the model can `recall`.
3. **Gates are code, not prompt text.** Memory writes, posture and the workspace path jail are deterministic checks.
4. **The ledger is the truth.** `AgentEvent` is the live API. UI state that cannot be rebuilt from the ledger is a bug.
5. **Everything except the model is deterministic.** Evictions and the extractive recap are pure code. A compaction may add one traced model call for a sectioned summary — between runs (when the flag is on) and once mid-run at the hard cap. Model calls outside the loop (thread titles) are maintenance work.

Read [AGENTS.md](./AGENTS.md) before changing code. It covers ownership, the lint-enforced module boundaries, where code goes, and the major files.

---

## Architecture

| Layer        | Package / app                    | Responsibility                                                                                                                                       |
| ------------ | -------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Shared types | `@agent/agent-models`            | Events, ledger, threads, traces, modes (`HOME_MODE` / `WORKSPACE_MODE`), review. Imports nothing. Public names (`pa`, `pa-ai`) live in `product.ts`. |
| Runtime      | `@agent/agent-core`              | Loop, tools, context assembly, model calls, sub-agents, System 1. No HTTP, DOM or database.                                                          |
| Host state   | `@agent/agent-service`           | `createAgentService`: thread store, runs, memory, skills, checkpoints, traces. One per process.                                                      |
| Transport    | `@agent/agent-http`              | Express app: routes from the protocol table, access control, voice proxy, static UI.                                                                 |
| Client       | `@agent/agent-client`            | The one HTTP client, used by the web UI and the eval runner.                                                                                         |
| App          | `apps/agent`                     | The installable command: `web` / `start` (default), `serve`, `auth`, `run`, `doctor`.                                                                |
| UI           | `apps/web`                       | Chat UI. Talks to the API on its own origin.                                                                                                         |
| Measurement  | `@agent/agent-eval`, `apps/eval` | Read-only trace/ledger readers, metrics, trial runner, gate, and the viewer (including thread/run **Review**).                                       |

Lint (`@nx/enforce-module-boundaries`) matches this. Dependency tiers: `type:data` (agent-models) ← `type:engine` (agent-core, agent-eval) ← `type:service` ← `type:adapter` ← `type:app`. `type:client` and `type:ui` see only data and client. `apps/eval` may not import `agent-core`.

### Request flow (chat)

```
apps/web composer
  → POST /api/agent/run                start the run (agent-http → agent-service)
  → assemble context                   ledger, memory, skills, workspace rules, compaction
  → RunManager.start → runLoop         agent-core
  → GET /api/agent/run/:runId/events   SSE AgentEvents
  → chat-store reducer                 apps/web
```

**Threads live on disk** under `AGENT_HOME`: a SQLite catalog plus one append-only `ledger.jsonl` per thread. The ledger is the durable history. Retry or edit **rewinds** it (truncates the later rows). SSE is the live path. Once a run handle expires (5 minutes after it settles) the client rebuilds from `GET /api/agent/threads/:id/ledger`.

**One active run per thread**, held in process memory. A message sent while a run is going is queued on the host (`sessions/<threadId>/queued.json`) and starts when the run settles. `POST /api/agent/run/:runId/cancel` stops a run.

**Posture.** Workspace runs are Ask, Plan or Agent (`packages/agent-models/src/lib/run.ts`). Ask and Plan cannot `edit_file` or `run_terminal`. **Checkpoints** run only before an Agent-posture workspace run: the host snapshots the files the run may touch. The UI shows what each run changed and can restore it.

### Tools

Built-in tools live in `@agent/agent-core` (`listTools()` in `packages/agent-core/src/lib/tools/registry.ts`). Each Tool declares `availability` (Home / Workspace, `global` or `optional`). `createRunToolset` keeps the ones for that mode; `optional` follows the composer web-search flag (today only `web_search`). The host adds `memory`, `plan`, `todo`, `session_search` and `read_thread` when it assembles a run (`packages/agent-service/src/lib/runs/run-context.ts`). Mode profiles (`packages/agent-models/src/lib/mode.ts`) are name, default model, temperature, and loop limits.

| Tool                        |  Home  | Workspace | Purpose                                                                                                                                                                                                                                                                        |
| --------------------------- | :----: | :-------: | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `web_search`                | toggle |  toggle   | Search: Ollama, then Firecrawl and Tavily where turned on. Returns hit cards; the top 2 hits are prefetched into the source store.                                                                                                                                             |
| `web_fetch`                 |   ✓    |     ✓     | Fetch a URL into the store and return a card (~2k teaser). Page through the stored text by `sha256` + `offset`.                                                                                                                                                                |
| `browser_*`                 | toggle |  toggle   | Use the user's own Chrome (see [The browser](#the-browser)). Ask and Plan open and read pages; only Agent clicks and types. `browser_console_messages` is Workspace only. |
| `recall`                    |   ✓    |     ✓     | Read back a stored body by `sha256`: an evicted tool result, a sub-agent report, a compacted turn.                                                                                                                                                                             |
| `load_skill`                |   ✓    |     ✓     | Load a skill pack's instructions (see [Skills](#skills)).                                                                                                                                                                                                                      |
| `memory`                    |   ✓    |     ✓     | Read and change the user and project memory files.                                                                                                                                                                                                                             |
| `session_search`            |   ✓    |     ✓     | Search messages in the user's other threads.                                                                                                                                                                                                                                   |
| `read_thread`               |   ✓    |     ✓     | Read another thread by id, a page of whole messages at a time (tool calls listed, tool results left out).                                                                                                                                                                      |
| `plan`, `todo`              |   ✓    |     ✓     | The thread's plan and to-do list.                                                                                                                                                                                                                                              |
| `record_finding`            |   ✓    |     ✓     | Record a cited finding that stays in context across turns.                                                                                                                                                                                                                     |
| `offer_choice`              |   ✓    |     ✓     | Ask the user to pick between options.                                                                                                                                                                                                                                          |
| `glob`, `grep`, `read_file` |        |     ✓     | Read the workspace (jailed to the folder).                                                                                                                                                                                                                                     |
| `edit_file`, `run_terminal` |        |     ✓     | Change files and run commands in the folder. Agent posture only. Commands get an allowlisted environment (no host secrets). Commands that reach off the machine or outside the folder ask first. The shell is Git Bash on Windows when present, bash elsewhere; never cmd.exe. |
| `diff`                      |        |     ✓     | `git diff HEAD` plus untracked files.                                                                                                                                                                                                                                          |
| `delegate`                  |        |     ✓     | Hand a side task to a sub-agent (`explore`, `review`, `advisor`, or a user agent).                                                                                                                                                                                             |

### Skills

Skills are [Agent Skills](https://agentskills.io) folders (`<name>/SKILL.md` with `name` and `description` frontmatter). They are read from, lowest to highest precedence:

1. Built-ins: `packages/agent-core/skills` (`patch-and-verify`, `home-research`, `plain-technical-english`).
2. `~/.agents/skills` (where `npx skills add <owner/repo> -g` installs).
3. `$AGENT_HOME/skills` (your own packs).
4. `<workspace>/.agents/skills`, for a bound workspace. It only adds new names and never replaces one from above.

The system prompt carries only the catalog (name + description). The model calls `load_skill` when a description matches its task, and gets the **whole** SKILL.md body plus a list of the pack's other files. `load_skill` with `file` reads one of them (jailed to the pack folder, paged past 20k chars). A loaded skill stays in the conversation; loading it again while it is still there returns a pointer instead of a second copy. A pack whose body is over 100,000 chars is listed as invalid; keep long detail in the pack's own files.

Invalid or shadowed packs are listed with a reason in the Skills panel and never loaded. Removing a pack moves it to `$AGENT_HOME/.trash/skills` (kept 30 days).

### Skills and threads in a message

Typing `/` in the composer names a skill; typing `@` attaches another thread (shown as a chip with a message icon). Both are **references**: the message carries the skill's name and the thread's id, and the model loads them with its tools: `load_skill` for the skill, `read_thread` for the thread, and only the pages it needs. Each load is an ordinary tool call in the ledger, shown as "Ran skill …" or "Read thread …". After compaction folds the turns that used them, the brief names those skills and threads so the model can load them again.

Optional packs in this repo live in `skills/` (for example `npx skills add <this-repo> --skill ai-writing-guidelines -g`).

### Writing rules

The harness writes to the model in controlled plain English, adapted from ASD-STE100: one instruction or fact per sentence, sentences of 25 words or fewer, active voice, the condition before the action, no hedges, and one term per concept (the glossary in `packages/agent-models/src/lib/style.ts`). The goal is precision: an instruction with one meaning keeps the model on the request. Code, commands, paths and quoted text keep their exact form.

- `checkStyle` checks text against the rules. `packages/agent-core/src/lib/prompts/plain-style.test.ts` runs it over every system prompt, tool description and guidance line, harness note and sub-agent prompt, so a new long or vague sentence fails the build.
- The workspace system prompt gives the model the same rules for its own text. The `plain-technical-english` skill holds the full set for answers, plans and reviews; pick it with `/`.
- Eval run metrics report `answerStyle` (sentence length, hedges, filler, a preamble before the result) and `drift` (repeats the harness answered, results read back, stall nudges), so a style change can be compared run against run.

### Context and budgets

- **Window.** Each thread budgets against 260K tokens by default, or the model's full window (composer toggle). Resolved in `packages/agent-service/src/lib/models/model-runtime.ts` from `packages/agent-models/src/lib/context.ts`.
- **Between runs.** One rule: leave the next run room. History compacts when it passes the hard cap minus one run's room (90k tokens, the p95 growth of real runs, at most half the cap), down to half of that trigger: 144k → 72k on the 260K default, 810k → 405k on a 1M window. The summary is built from facts: it gets the harness's evidence log, and its header names every file the compacted turns changed. In a Workspace thread the current contents of those files go back in too (newest edit first, at most five, within 15% of the target and 20k tokens): the compaction breaks the cache anyway, so the agent edits them without reading them again. Tool results from earlier turns stay in full, newest first, up to 40k tokens; older ones become cards.
- **Inside a run.** The provider caches the prompt's prefix, so a reshape re-bills everything after it. Superseded copies and card-only steps leave only when that pays: when it rides along a break already made at the same step, or frees enough of the cached tokens it breaks to pay them back over the run's remaining calls at the model's prices (about half for GLM 5.x, far more for a model whose cache is nearly free; `reshapePaybackShare`, `context/reshape-cost.ts`; messages added since the last call were never cached, so they are not charged). Each superseded copy is judged by its own cut; one that does not pay waits, traced as `reshape_held`. The window guard (90% of the input budget) defers one huge result to a card and reshapes an over-budget prompt before a send. Past the hard cap — 90% of the window, at most the input budget — one forced compaction at a turn boundary replaces the run's oldest steps with a sectioned summary, the files those steps edited go back in when there is room, and the run continues. If earlier turns alone fill the window, the run stops as `limit.context` (resumable) and the thread compacts before the next one. Re-reads of removed text are bounded per run (five files, a tenth of the window); past the budget the re-read is served once, then leaves as a card. See `packages/agent-core/src/lib/context/residency.ts`.
- **Per-run caps.** Home: 40 iterations, 80 tool calls, 400k prompt tokens, 15 minutes; from the first browser call that works 80, 160, 1.5M and 30 minutes. Workspace: 500 iterations, 1,200 tool calls, 10M prompt tokens, 2 hours. One wrap-up nudge at 80%, a stop at 100%. Sub-agent spend counts against the parent.
- **Sub-agents.** One writer, many readers. Children get the profile's tools minus every write tool and `delegate`; no nesting; at most 4 in parallel; cancelled with the parent. Model roles, in Settings → Models: fast (explore) and strong (review, advisor), both defaulting to the parent's model. User agents live in `$AGENT_HOME/agents/<name>.md`.
- **Traces.** Every run (children included) writes `<AGENT_HOME>/sessions/<threadId>/traces/<runId>.jsonl` with per-call usage and timing, context layers, evictions, compaction and budget events.

---

## Running from the repo

Needs **Node.js 24+** and **npm** (the workspace uses `package-lock.json`). Do not use pnpm.

```bash
npm install

# Build, then serve the API + chat UI on one port and open the browser
npm start                     # → http://localhost:3333

# Development: Vite with hot reload on :4200, proxying /api to the server on :3333
npm run dev                   # → http://localhost:4200

# After a build
npm run agent -- run "What is 2+2?" [--workspace <dir>] [--ask] [--mode home|workspace]
npm run agent -- --help
```

- **One server per home**, held by a lock on `AGENT_HOME/server.lock`. A second start opens the running server.
- **Graceful stop.** Ctrl+C refuses new runs, cancels running ones and saves them (up to 10 s). A second Ctrl+C exits at once.
- **`run`** is an isolated one-shot run in the current process: no threads, memory or user skills. Its traces go to `AGENT_HOME/traces/`.
- **Log:** `AGENT_HOME/logs/agent.log`.
- **Evals:** `npx nx run @agent/agent-eval:<target>` (`validate`, `up`, `run`, `metrics`, `gate`, `baseline`, `seed`, `analyze`, `runs`). `npm run dev:eval` is the viewer; `npm run prod:eval` serves it on port 3210. The task corpus is `evals/` (`tasks/`, `baselines/`). Live evals that call the model are run by hand; they are not in CI.

## Environment

Every variable is optional: set up Ollama Cloud or Ollama Local in the app (**+** → Provider). An env file is read only in development, through `--dev-env <file>`, which the npm scripts pass for the repo's `.env` (and `.env.local`). It never overrides a variable already set. Copy [.env.example](./.env.example) to start one; never commit it. An installed `pa` does not read this file.

| Variable                                   | Purpose                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AGENT_HOME`                               | Where threads, memory, skills, settings and traces live (default `~/.local/personal-assistant`; relative to the env file).                                                                                                                                                                                                                                                                                                                                              |
| `OLLAMA_API_KEY`                           | The Ollama account. Wins over the saved key.                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `OLLAMA_BASE_URL`                          | Another server for Ollama Cloud (default `https://ollama.com/v1`).                                                                                                                                                                                                                                                                                                                                                                                                      |
| `OLLAMA_LOCAL_BASE_URL`                    | Ollama Local's address. Wins over the one set in the app (default `http://127.0.0.1:11434/v1`).                                                                                                                                                                                                                                                                                                                                                                         |
| `FIRECRAWL_API_KEY`, `TAVILY_API_KEY`      | Turn on that web fallback, with your own limits. Without keys: Settings → Models → More web sources.                                                                                                                                                                                                                                                                                                                                                                    |
| `AGENT_RECORD_MODEL_CALLS`                 | `1` keeps each model call's exact input and output, for the eval viewer.                                                                                                                                                                                                                                                                                                                                                                                                |
| `AGENT_FLAGS`                              | `name:on,name:off` harness switches, resolved once at run start and recorded on the trace. Names and defaults: `packages/agent-models/src/lib/flags.ts`. On by default: `outcomeCards`, `promptTiers`, `harnessNotes`, `situationCard`, `effortEscalation`, `stopCheck`, `sectionedSummary`, `learningLoop`, `stateCard`. Off until their own evals pass: `compactHomePrompt`, `carryWholeReads`, `windowGuard`, `childStatusAtLimit`, `siblingBriefs`, `resumeBudget`. |
| `AGENT_LEARNING_IDLE_MS`                   | Idle time before a memory-review proposal (default 600000). Used when `learningLoop` is on.                                                                                                                                                                                                                                                                                                                                                                             |
| `SYSTEMONE_MODE`                           | `off`, `shadow` or `enforce` (default). Other `SYSTEMONE_*` / `OLLAMA_SYSTEMONE_URL` values: [.env.example](./.env.example).                                                                                                                                                                                                                                                                                                                                            |
| `VOICE_STT_PROVIDER`, `VOICE_TTS_PROVIDER` | `off` hides dictation or Listen.                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `SPEACHES_*`, `VOICE_STT_*`, `VOICE_TTS_*` | Another Speaches address, model or voice; see [docker/README.md](./docker/README.md).                                                                                                                                                                                                                                                                                                                                                                                   |

**Access.** The chat page needs no sign-in: a browser is let in only as the server's own page (`Sec-Fetch-Site: same-origin` and the exact `Origin`); there is no CORS. Other local processes send the token from `AGENT_HOME/api-token`, which cannot answer approvals. Keep `--host` on a loopback address. More in [SECURITY.md](./SECURITY.md).

---

## Contribute

Read [AGENTS.md](./AGENTS.md) before changing code. Short setup and the quality bar: [CONTRIBUTING.md](./CONTRIBUTING.md).

```bash
npm run check                          # affected lint, typecheck, test, build; run before a push
```

CI (`.github/workflows/ci.yml`) runs that on Linux, macOS and Windows (Node 24), plus `pack-smoke`. Do not guess module placement: a wrong import fails `@nx/enforce-module-boundaries`.

## Nx commands

```bash
npm run package                        # writes dist/pa-ai-0.1.1.tgz
npm run pack-smoke                     # install that tarball into a temp prefix and run `pa`
npx nx run @agent/agent:build          # bundles apps/agent and embeds the web build as dist/ui
npx nx run-many -t typecheck
npx nx run-many -t lint                # also enforces the module boundaries
npx nx affected -t typecheck build lint test
```

The apps reference built `.d.ts` files from `packages/agent-*/dist`. After changing `@agent/agent-models` or `@agent/agent-core` types, rebuild them (`npx nx run @agent/agent-core:build`) before typechecking dependants.

**Behaviour guards.** `packages/agent-http/src/lib/__contract__/` pins every HTTP route, the access rules, the static UI, SSE and one golden Workspace run. `apps/agent/src/local-run.contract.test.ts` pins the CLI run. `agent-core` `loop/__replay__/` pins event and trace order. A deliberate behaviour change re-records them (`vitest -u`) and the commit says why. Goldens must be byte-identical on every OS: text that enters a prompt goes through `normalizeNewlines`.

**CI.** [`.github/workflows/ci.yml`](./.github/workflows/ci.yml) runs on every pull request to `main`: Node 24 on Ubuntu, macOS and Windows (`nx affected` typecheck/test/build), lint plus `agent-eval:validate`, then `pack-smoke` on each OS. Live model evals are not in CI. Release packing: [`.github/workflows/release.yml`](./.github/workflows/release.yml), described in [INSTALL.md](./INSTALL.md#publishing-to-npm).

---

## Adding a tool

1. Define it in `@agent/agent-core` (`Tool`: OpenAI-style `definition`, `guidance`, `execute`, `availability`, and `traits` if the loop should treat its calls as evidence, a check, or live state).
2. Add it to `listTools()` in `packages/agent-core/src/lib/tools/registry.ts`. Set `stage` (`read`, `network`, `exec`, `mutate`, …) so the loop schedules it correctly, and `outputCap` to bound its result. `availability.home` / `availability.workspace` is `global` (always on) or `optional` (composer web-search flag). Host-owned tools (`memory`, `plan`, `todo`, `session_search`, `read_thread`) are wired in `packages/agent-service/src/lib/runs/run-context.ts`, not in `listTools()`.
3. Put per-tool rules in its `guidance`; they are injected into the system prompt. Edit `system-prompt.ts` only for cross-tool behaviour.
4. Tool lifecycle events (`tool.started` / `tool.completed` / `tool.failed`) render generically in the UI.

External HTTP for a tool belongs in core (for example `tools/web/router.ts`), not in routes.

## Web search and fetch

- **Fixed pipeline.** Search: Ollama → Firecrawl → Tavily. Fetch: the same scrape layers, then plain local HTTP. Firecrawl and Tavily are off until turned on (Settings → Models, or their key). Failover happens inside the tool.
- **Store, then view.** The full page is stored (by `sha256`); the model sees a source card and pages through the stored text on demand.
- **Untrusted content.** Fetched text is wrapped as untrusted. Only URLs and shas from this run are allowed. Local HTTP re-checks private hosts after redirects. `run_terminal` refuses `curl`, `wget` and `Invoke-WebRequest`.

## The browser

The agent can use your own Chrome, with your logins, in its own tabs. It is off until you run `pa browser setup` once and turn on **Browser tool** in the chat ([steps](./INSTALL.md#enable-the-browser)).

- **How it connects.** A Playwright helper (`@playwright/mcp`, one per thread, started at the first browser call) talks to the Playwright Extension in Chrome. The package does not carry the helper; setup downloads it to `AGENT_HOME/browser/`.
- **What it asks.** Opening and reading pages is free. The first action on a site asks you, for that chat. Sending, buying, deleting and accepting a box ask every time. In a Workspace, your own app on `localhost` needs no question.
- **What it never does.** It does not type passwords, card numbers or one-time codes: you type them in the tab. It cannot open this app's own page.
- **What it sees.** The page as a text tree, with the values of secret fields hidden. That text goes to the model, as everything the agent reads does. Page text is marked as untrusted.
- **What it cannot undo.** Editing or retrying a message does not take back what was done on a website.

Any browser agent with your logins is a risk: a page can try to mislead it. Do not use it on sites where one wrong click is costly.

## Debugging

| Symptom                            | Check                                                                                                                                                    |
| ---------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Wrong tools offered                | The Tool's `availability`, composer `webSearch`, run posture (Ask/Plan strip writes), `createRunToolset`.                                                |
| `web_search` fails                 | The Ollama key, or a rate-limited keyless fallback (429).                                                                                                |
| Run stuck "running"                | SSE disconnect (a seq gap refetches the ledger); every run ends with `run.settled`; the cancel route.                                                    |
| 409 on a new message               | The thread already has a run; it is queued, or cancel it.                                                                                                |
| Title stays "New Chat"             | The first message must go through `POST /run`; look for `[title]` in `AGENT_HOME/logs/agent.log`.                                                        |
| `[skills] skipped …` at start-up   | A pack that breaks the Agent Skills spec or is over the body limit; the reason is on the line and in the Skills panel.                                   |
| No Listen, Auto or local dictation | The service must list the exact model: `http://127.0.0.1:8000/v1/models`, `http://127.0.0.1:11434/api/tags`. See [docker/README.md](./docker/README.md). |
| `pa` not found after install       | Global npm `bin` is not on `PATH`; on Windows try `pa.cmd`. [INSTALL.md](./INSTALL.md#troubleshooting).                                                  |

## Repository layout

```
apps/
  agent/        the installable command (web/start, serve, auth, run, doctor)
  web/          chat UI (Vite SPA, built into apps/agent)
  eval/         eval viewer (Next.js)
packages/
  agent-models/   shared types
  agent-core/     runtime: loop, tools, context, sub-agents, System 1
  agent-service/  host state and run logic
  agent-http/     HTTP adapter
  agent-client/   HTTP client
  agent-eval/     readers, metrics, trial runner, gate
evals/          task corpus (tasks/, baselines/)
skills/         optional skill packs to install
docker/         Speaches compose docs
```

License: [MIT](./LICENSE).
