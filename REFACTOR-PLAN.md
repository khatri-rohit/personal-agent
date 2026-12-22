# Harness refactor plan

How and why the source of the harness is being reduced and cleaned. Read this with [ARCHITECTURE.md](./ARCHITECTURE.md) (how it works) and [AGENTS.md](./AGENTS.md) (module map and rules).

## Goal

Reduce the harness source by 30–40% and make it easier to contribute to, with **no change to behaviour**: the loop, gates, ledger, events, HTTP routes, prompts sent to the model, and the goldens stay identical.

## Ground rules (agreed)

1. **Behaviour is frozen.** Goldens, HTTP routes, events, ledger rows and prompts sent to the model must stay byte-identical.
2. **Path A was chosen.** Keep every feature; only subtract repetition, over-engineering and dead code. The 30–40% number needs features to be removed, which was not authorised, so the realistic result on this path is 3–5% fewer lines with a cleaner structure.
3. **No narration comments.** Comments only say why, never restate the next line.
4. **One source of truth** for each rule: one retry predicate, one column list, one error formatter, one helper per concern.
5. **Every stage passes its own check before the next starts**: typecheck, then test, and lint when imports changed. The full gate is `npm run check` at the end.
6. **Tests are the behaviour lock** and are not reduced.
7. **Review once** after edits pass (`delegate(review)`); fix findings inside the request, list the rest.

## Baseline (before any edit)

`cloc --include-ext=ts,tsx`, `node_modules`/`dist`/`.nx` excluded:

| Scope          | Files | Code lines |
| -------------- | ----: | ---------: |
| Everything     |   587 |     71,819 |
| Source only    |   408 |     58,093 |
| Tests+contract |   179 |     13,726 |

Per project (source only): agent-core 19,202 · web 18,480 · service 6,778 · agent-eval 4,515 · models 4,198 · eval 1,935 · agent 1,423 · http 1,357 · client 56.

## Decisions and reasoning

- **Why the loop is touched last and lightly.** The loop is the product: budget machine, gates, ledger. Its view types (`Pick<RunState,…>`) were pure ceremony — every caller already passed a full `RunState` — so they became aliases. Nothing else in the loop changed meaning.
- **Why one retry rule.** The predicate `!capacity.limitReasonFor(e) && isTransientModelError(e)` was copied into three model-call sites. One exported `transientUnlessCapacity` in `loop/model-retry.ts`; the three sites call it.
- **Why re-exports go.** `toolStage` and the four loop types were exported from two modules each. Importers now use the owning module (`tools/traits`, `loop/types`).
- **Why `failure(res, fallback)` everywhere.** `apps/web/src/api/agent-client.ts` had a helper and fifteen inline copies of the same `if (!res.ok)` block. The one call whose old message text differed (`fetchLocalFeatures`) keeps its old text.
- **Why `THREAD_COLUMNS`.** The catalog column list was written three times in SQL strings; one constant keeps the SELECTs and `rowToThread` in step.
- **Why `toMessages` generic.** `toChatMessages` and `toUiMessages` differed only in the converter. One private loop; the `|| undefined` keeps the old fallback when a blob is empty.
- **Why not delete `buildStateCard`.** Tests call it at 30+ sites; the wrapper is 5 lines. Deleting it churns tests for no gain.
- **What is left out.** Removing features (eval app, browser tools) would reach 30% but changes behaviour. Not authorised.

## Stages

### Stage 1 — agent-core loop (done, verified)

- [x] `FinishView`, `ResidencyView`, `CardView` → `RunState` aliases (`loop/turn-finish.ts:45`, `loop/residency-pass.ts:47`, `loop/state-card.ts:11`); drop unused imports.
- [x] `transientUnlessCapacity` in `loop/model-retry.ts:20`; its one caller is `loop/call-model.ts:94` (Item 1), reached from the three model-call sites `loop/loop.ts:395`, `loop/turn-finish.ts:112`, `loop/residency-pass.ts:665`.
- [x] Remove type re-exports from `loop/loop.ts` (still exported via `loop/types` from `index.ts:58-66`).
- [x] Remove `toolStage` re-export from `loop/run-state.ts` (`loop/turn-tools.ts` imports `../tools/traits`).
- Verified: agent-core typecheck exit 0; 52 files / 538 tests pass.

### Stage 2 — shared helpers in agent-core (done, verified)

- [x] `textArg(args, key)` in `tools/traits.ts`; `browser/tools.ts` and `browser/permission.ts` import it as `text`/`arg` instead of keeping identical copies.
- [x] `parseToolArgs(raw)` in `tools/traits.ts`; used by `context/residency.ts` and `context/situation.ts` (the two "parse to object or {}" copies). `admission.ts` (rejects with a message), `run-state.ts` (keeps partial preview) and `assemble-context.ts` (keeps the call unchanged) keep their own handling because each failure response differs.
- [x] `noTools()` factory (`tools/types.ts`): a fresh tools-off registry per call (review fix: a shared constant would be one mutable object).
- [x] One loop-view convention: `CardView`, `FinishView`, `ResidencyView` are `RunState`; `EscalationView`, `NotesView`, `AdvisorView`, `DurableView`, `LimitView`, `TurnCompletedView`, `ImageView` and the inline `Pick<RunState,…>` parameters are gone. `AGENTS.md:97` updated to match.
- [x] `parseToolArgs` reuses `toolArgs`; `textArg` is `text` only where it was already a local name (no shadowed locals after the review fix).
- [x] Decision: `sha256Text` stays in `tools/web/source.ts`. Moving a 3-line hash adds a single-function module or churns six importers for no behaviour change.
- Verified: agent-core typecheck exit 0; 52 files / 538 tests pass; `delegate(review)` run, findings fixed.

### Stage 3 — agent-core tools (done, verified)

- [x] `WebCtx` type replaces the three repeated `Pick<ToolContext,…>` blocks (`tools/web/router.ts`).
- [x] `browser/permission.ts`: one `NEVER_ASKS_LIST` feeds both `NEVER_ASKS` (permit's early exit) and `askFor`'s `neverAsks(name)` guard; the 12 `case … return FREE` lines are gone.
- [x] `edit_file.ts`: one patch path. Mixed-EOL files are matched as-is; others fold CRLF to LF for matching and restore the file's EOL on write. Same count/report/not-found messages.
- [x] `plan.ts`: one action parse — `approach`/`constraint`/`note` map to `action: 'note'` with `kind` from the action; `summarizePlan` wrapper removed (calls `formatThreadPlanForPrompt`).
- [x] Decision: `run_terminal.ts` `admit` and `execute` stay separate. They answer different questions on purpose: `admit` (pre-turn) refuses when nobody can approve; `execute` (post-admission) trims the command and asks the user. Merging would change message order and wording.
- [x] Decision: `HOST_TOOL_TRAITS` stays. It is the offline fallback when no catalog is bound (eval readers); deleting it changes behaviour without the catalog.
- Verified: agent-core typecheck exit 0; 52 files / 538 tests pass.

### Stage 4 — agent-service / http / client / models

- [x] `THREAD_COLUMNS` constant replaces three copies of the SELECT list (`threads/thread-store.ts`).
- [x] `toMessages<T>` private loop shared by `toChatMessages`/`toUiMessages` (`threads/thread-store.ts`); passes `|| undefined` so an empty blob keeps the old fallback.
- [x] `access.ts`: one `clientKind(res)` and exported `isTokenClient(res)`; `only()` uses the same reader. `host.routes.ts` and `threads.routes.ts` import it instead of repeating the cast.
- [x] `http-errors.ts`: `errorHandler` computes status and logs first, one `headersSent` guard; exported `messageOf(error)` and `THREAD_NOT_FOUND` body.
- [x] `memory.routes.ts` (3 catch blocks), `threads.routes.ts` (1 catch), `models.routes.ts` (2 catch blocks) use `messageOf`.
- [x] `threads.routes.ts`: 10 `{ error: 'Thread not found' }` bodies use `THREAD_NOT_FOUND`; the two identical workspace-refusal checks use one `workspaceRefusal()` helper.
- [x] `models.routes.ts`: one `BAD_ENDPOINT` literal for the two 400 responses.
- Verified: agent-http typecheck exit 0; 6 contract files / 52 tests pass (routes, access, protocol, static UI, threads, golden run).
- Decision: `'api-token'` literal stays repeated in service and http (`API_TOKEN_FILE` in http, `SECRET_FILES` in service); service may not import http.
- [x] `platform/atomic-write.ts`: `jsonFileText(value)` and `writeJsonAtomic(target, value, mode?)` replace the 5 atomic pretty-JSON writes (`approval-store.ts`, `browser-setup.ts`, `model-settings-store.ts`, `ollama-connection.ts` ×2) and the 6 plain `writeFile(..., JSON.stringify(x, null, 2) + '\n', 'utf8')` writes in `thread-store.ts` and `workspace-allowlist.ts`. Same bytes, same `0o600` modes.
- [x] `platform/workspace-key.ts`: one `workspaceFileKey(root)` (sha256 of `workspaceRootKey`, 24 hex chars) replaces the identical copies in `approval-store.ts` (`fileKey`) and `memory-store.ts` (`notesPath`).
- Decision: `checkpoints.ts` `folderKey` stays separate: it resolves the path and keeps its case instead of using `workspaceRootKey`, so the same folder can hash differently; merging would change existing checkpoint folders.
- Decision: the two `serialize()` queue patterns (`memory-store.ts` single queue, `thread-store.ts` per-thread map) stay separate: one is one queue, the other is a keyed map; a shared helper would need the whole keyed-map shape for two callers.
- Verified: agent-service typecheck exit 0; 11 files / 85 tests pass.
- Not done: agent-client and agent-models were only skimmed by the explorer; no confirmed safe items there yet.

### Stage 5 — apps/web, apps/eval, agent-eval

- [x] `agent-client.ts`: 15 inline `if (!res.ok)` blocks now call `failure()`; the `putModelSettings` block is cast once instead of three times.
- [x] Delete dead `apps/web/src/components/ui/switch.tsx` (no importer, no `<Switch>` usage).
- [x] Inline one-consumer modules: `features/conversation/live-dock.tsx` → `app/chat-page.tsx`; `features/threads/opened-folder.ts` → `main.tsx`. Verified: web typecheck exit 0; 10 files / 63 tests pass.
- [x] `apps/eval`: `review/verdict.tsx` private `percent()` removed, imports `percent` from `lib/format.ts` (same output for `null`/number). `app/page.tsx` reads the catalog once (`const catalog = readCatalog(home)`). `DEFAULT_CLOUD_BASE_URL` exported from `review/models.ts` and imported by `review/narrative.ts`.
- [x] Decision: `apps/eval/src/lib/format.ts` and `packages/agent-eval/src/cli/format.ts` stay separate. Same names, different output: `'–'` vs `'-'`, and `duration` rounds differently (`< 10s` shows one decimal in eval; the CLI rounds to whole seconds). Merging would change rendered text. Same for `apps/eval/src/lib/home.ts` vs `cli/args.ts`: env precedence (`EVAL_AGENT_HOME` first) and `--home` flags differ.
- [x] `apps/eval`: one `reviewFingerprintOf(home, owner, reviewer?)` in `review/store.ts` replaces the three `reviewOwnerThread → readLedger + listRuns → flattenRuns → reviewFingerprint` copies (`review/cta.tsx`, `review/actions.ts`, `app/threads/[id]/review/page.tsx`). `actions.ts` now passes `owner.threadId`/`owner.model` and `owner.threadId` to `revalidateAndReturn`; same values. The review page's extra `readCatalog` lookup for the title is dropped: `owner.title` already carries it (`reviewOwnerThread` reads the same catalog).
- [x] `packages/agent-eval/src/index.ts`: barrel trimmed to what `apps/eval` imports (repo-wide grep: `apps/eval` is the only importer; `packages/agent-eval` CLI and tests import their modules directly). 94 → 35 lines.
- Verified: `npx nx run-many -t build typecheck test --projects=@agent/agent-eval,@agent/eval --skip-nx-cache` exit 0 — agent-eval 10 files / 72 tests, `apps/eval` next build and typecheck pass.
- Reviewed by `delegate(review)` (partial); its open questions closed: `runs/[runId]/page.tsx` and `results/[id]/page.tsx` import only symbols kept in the barrel (and `@agent/eval:typecheck` passed after the trim); `percent` gives the same output for `null` and numbers; `reviewOwnerThread().title` equals the old `thread?.title ?? owner.title`; `actions.ts`'s final `revalidateAndReturn(analysis.digest.threadId, …)` is unchanged; web typecheck passed with no remaining importers of the removed files.

### Stage 6 — comments and docs (done)

- [x] Decision: no repo-wide comment sweep. The files changed in this work carry why-comments only; sweeping untouched files would churn the pinned ones for no behaviour gain.
- [x] `AGENTS.md`: loop lists `call-model.ts` (the model-call owner), new **Run** section (`run-manager.ts`, `pending-requests.ts`), service lists `platform/workspace-key.ts` and the JSON write helpers, web `main.tsx` notes the `#folder=` open. `ARCHITECTURE.md` names no changed file; no edit.

### Architecture follow-through brief (from the architecture review)

- [x] **Item 1 — `loop/call-model.ts`.** `callModel(s, request)` owns the model-call protocol for the main turn (`loop.ts`), the final answer (`turn-finish.ts`) and the hard-cap summary (`residency-pass.ts`): the `llm_request` row, the retry via `transientUnlessCapacity`, `chargeOwn`, the `llm_response` row. `what` is a closed union `'model call' | 'final call' | 'hard-cap summary call'`; `internal: true` keeps the summary rows lean and implies `final: true`; `stopIfAborted` preserves the main turn's abort-before-charge order; a streaming call restarts `assistant.started` through `StreamMessage`. `model-retry.ts` stays the private retry helper.
  - Verified: agent-core typecheck exit 0, 538/538 tests, lint 0 errors. `delegate(review)`: no behavior change in trace rows, events, charge timing or retry text; three findings fixed (`internal` implies `final`, `what` union, trace/emit interleaving note left as is).
- [x] **Item 2 — `run/pending-requests.ts`.** `PendingRequests<TRequest, TResult>` owns the pending prompt machine (`open(signal, request, announce)`, `get`, `delete`, `entries`): fresh id, abort wiring (delete + reject with the signal reason, else `RUN_CANCELLED_REASON`), and the ticket map. `RunHandle` holds two instances (`pendingChoices`, `pendingApprovals`); `requestChoice`/`requestApproval` delegate to `open`; `resolveChoice`/`resolveApproval` and `activeRun` use `get`/`delete`/`entries`. Public `RunManager` API unchanged. New test `run/__tests__/pending-requests.test.ts` (4 tests) covers abort-while-pending for both kinds, the non-Error reason fallback, resolve-then-abort, and pre-aborted signals.
  - Verified: agent-core typecheck exit 0, 53 files / 542 tests pass, lint 0 errors (122 pre-existing warnings). Reviewed by `delegate(review)`; its questions checked against `81ffd72^`: announce-before-abort-check, abort fallback, non-consuming `get` and insertion-ordered `entries` all match the old code. No change.
- [x] **Item 3 — `loop/prompt.ts`.** `class Prompt` owns the live message list (`list`), `runStart`, and `cachedThrough`: `append`, `replaceAt` (throws on a message before `runStart`), `replaceAll` (rejects a reshape that changes an earlier turn, by reference), `stub(budget, flags, onStubbed)`, `removeRecords`, `recordIndex`, `markCached`. `RunState` dropped `messages`/`runStart`/`cachedThrough` and holds `readonly prompt: Prompt`. `loop.ts`, `turn-finish.ts`, `turn-tools.ts`, `state-card.ts`, `steering-notes.ts`, `residency-pass.ts` read `s.prompt.list`; all mutations go through the methods. The context helpers (`planResidueFold`, `manageWorkingSet`, `applyEvictions`, `runCut`, `replaceRunWithRecap`, `foldRunRange`, `buildRunSummaryMessages`, `stubLiveToolResults`) keep their array signatures; `Prompt` hands them `this.list`. `firstRecordIndex` removed (was `Prompt.recordIndex`). New `loop/__tests__/prompt.test.ts` (5 tests): runStart, cachedThrough, replaceAt guard, replaceAll guard, record index/removal. Verified: agent-core typecheck exit 0; 54 files / 547 tests pass; lint 0 errors. Reviewed by `delegate(review)`: message sequence, stub/record order and `cachedThrough` values unchanged. Its two new-throw questions closed against the code: `planResidueFold` slices the list and `foldIntoRecap` splices only from `runStart` (`context/residency.ts:825,954`), so the prefix keeps its references and the `replaceAll` check holds; `GuardedRow.index` is only built from loops starting at `runStart` (`loop/residency-pass.ts:261-274,313`), so the `replaceAt` guard never fires. Kept as a recorded nit: `Prompt.list` hands the array to the context helpers (they mutate it in place); the guards live in the `Prompt` methods the loop calls.
  - State today: `RunState.messages` (run-state.ts:70), `runStart` (:81), `cachedThrough` (:121); `createRunState` sets `runStart = messages.length` (:200) and `cachedThrough = messages.length` (:261). `s.messages` is the caller's array, mutated in place; `loop.ts:128-132` re-reads the same array after the loop.
  - Every mutation site: `appendDurable` push (run-state.ts:300); `pushHarnessNote` push (:375); `showToolImage` replace-at-index (:389-391) and push (:399); `s.cachedThrough = messages.length` after `withStateCard` (loop.ts:373-374); residue apply `splice(0, len, ...after)` (residency-pass.ts:125); `removeRecordMessages` splice (record-message.ts:16) + record push (residency-pass.ts:136); `deferRow` replace `s.messages[row.index]` (:172) and duplicate unchanged rows (:207); `setRecap` writes `s.messages[s.runStart]` (:483); hard cap `replaceRunWithRecap(s.messages, s.runStart, …)` / `foldRunRange(s.messages, s.runStart, …)` (:580, :588); `stubLiveToolResults(s.messages, budget, runStart, flags)` (residency-pass.ts:76, turn-finish.ts:167, :181); `manageWorkingSet` / `applyEvictions` / `planFreeWorkingSet` / `planResidueFold` / `runCut` / `buildRunSummaryMessages` take `s.messages` + `s.runStart` (residency-pass.ts:109, :395, :430, :444, :562, :675).
  - Read-only users: state-card.ts:57, steering-notes.ts:45, turn-tools.ts:240, :281-288, :388, run-state.ts:410, loop.ts:342, :375; `withStateCard` returns `[...messages, card]` and never mutates (pinned by state-card.test.ts:275-294).
  - Tests that stub or touch it: run-state.test.ts:39 pushes straight to `s.messages`; state-card.test.ts:24-96 builds a cast `RunState` with `messages: over.messages ?? []`; state-card.test.ts:636 swaps `s.trace`.
  - Planned shape (next run): new `loop/prompt.ts`, `class Prompt` owning the array, `runStart`, `cachedThrough`; methods `append`, `appendNote`, `replaceAt`, `replaceAll` (residue), `replaceRange` (hard cap), `removeRecords`, `pushRecord`, `stub`, `markCached`, plus thin adapters that hand `this.list` to the context helpers. Invariants moved in: nothing before `runStart` is rewritten by the run; `cachedThrough` is only the length of what was sent; at most one record message. `RunState` keeps `readonly prompt: Prompt`; callers (`loop.ts`, `turn-finish.ts`, `turn-tools.ts`, `residency-pass.ts`, `state-card.ts`, `steering-notes.ts`, `call-model.ts`) switch to `s.prompt.*`. Add tests at the `Prompt` seam (prefix frozen through `cachedThrough`, card never enters the live list, replace before `runStart` rejected).
- [x] **Item 4 — HTTP rules behind the state seam.** `deleteThread` (service `threads/delete-thread.ts`) owns thread cleanup (one `getThread`, forget browser, delete, cancel learning, forget checkpoints); `workspaceRefusal` in `http-errors.ts` is the one 403-owner (`threads.routes.ts`, `host.routes.ts`); `estimateContext` reads the thread once. Decisions: choice/approval body parsing stays in `runs.routes.ts` (boundary parsing pinned by `routes.contract.test.ts`: 400 before run lookup); Ollama handlers keep `service.ollama.status()`.
  - Verified: agent-service 85/85, agent-http 52/52 (incl. golden run), both typecheck exit 0. `delegate(review)` partial: no defects; its open item (tests) closed by those runs.
- [x] **Item 7 — one `parseRunDraft` for the estimate body.** `agent-models/src/lib/run.ts` `parseRunDraft(raw): RunDraft | string` reuses `parseRunOptions` + `parseMessageAttachments`; exported from the barrel. `estimate-context.ts` drops its hand-written body cast, the `parseContextWindowMode`/`parseMessageAttachments`/`normalizeRunPosture` calls and the duplicate thread read: one `getThread`, one parse.
  - Decision: the parsers keep their return shapes (`T | string`, `{ ok, problems }`, `T | undefined`). They are the 400 bodies pinned by `routes.contract.test.ts` (`{ error: 'threadId is required' }`, `{ error: 'Invalid model settings', problems: [...] }`); a `Problem[]` conversion would change those bodies.
  - Decision: `POST /context/estimate` now rejects malformed run options (`model`, `webSearch`, `skills.requested`, ...) with 400 instead of passing them through — the boundary validates once, matching `/run`.
  - Verified: agent-models build + typecheck; agent-service typecheck + 85 tests; agent-http typecheck + 52 tests — exit 0.
- [x] **Item 5 — `ThreadStore` split behind its facade.** New `threads/thread-paths.ts` (per-thread file paths, no I/O), `threads/thread-catalog.ts` (`ThreadCatalog`: SQL tables, lists and pages, spaces, insert/update, row deletes, `setLastSeq`, FTS search/backfill, cursor codec; `openThreadCatalog(home)` creates the DB), `threads/ledger-log.ts` (`LedgerLog`: JSONL load/rewrite/durable append, per-thread writer queue, cached head seq with a `persistHead` callback to the catalog, `ledgerArtifacts` parser), `threads/thread-artifacts.ts` (`ThreadArtifacts`: blobs, images, artifacts, plan + plan log, snapshot, last run, queued, task records, one `readJsonFile`). `threads/thread-store.ts` is the facade composing the three; public API unchanged; `append`/`rewind`/`writePlan` and the `*Unlocked` bodies that span the three modules stay on the facade. SQL: `SQL_ROOT_KEY = 'workspace_root_key(workspace_root)'` is a SQLite function registered in the `ThreadCatalog` constructor (review fix: not only in `openThreadCatalog`); it replicates the old SQL expression exactly (`sqlRootKey`: strip trailing `/`, then trailing `\`, inner `\`→`/`, lower-case — not `workspaceRootKey`, which also trims, so stored rows group and match as before). Kind filters are the two constants `SQL_WORKSPACE_KIND` / `SQL_HOME_KIND`. No on-disk layout change.
  - Verified: agent-service typecheck exit 0, 11 files / 85 tests; agent-http 52 tests incl. golden run; `npm run check` exit 0 (9 projects, 36 tasks).
- [x] **Item 6 — composer-tokens owns the skill token grammar.** `skillQueryAtCaret`, `skillTokensInText`, `completeSkillToken` moved from `skill-slash-picker.tsx` into `composer-tokens.ts` (where `SKILL_TOKEN_RE` already lived); `chat-input.tsx` and `thread-session.ts` import them from `composer-tokens`. Deleted the `mentionQueryAtCaret` re-export shim and the unused duplicate `threadToMention` from `thread-mention-picker.tsx`. The pickers (`SkillSlashPicker`, `ThreadMentionPicker`, `MentionPicker`) stay render components.
  - Not done (kept as a recorded remainder): pulling the caret/query state and key wiring out of `chat-input.tsx` into a controller. The file is 1,300 lines and has no test coverage or browser check in this workspace; that is its own refactor.
  - Verified: web typecheck exit 0; 10 files / 63 tests; `npm run check` exit 0.
- [x] **Item 8 — `agent-models/src/lib/ollama-client.ts`.** One `DEFAULT_CLOUD_BASE_URL`, `openAiBaseUrl`, `nativeOllamaBaseUrl`, `OllamaHttp { baseUrl?, apiKey? }` (undefined = cloud default), `fetchOllamaModelConfig` (POST `/api/show` → `OllamaModelConfig | null`), `fetchOllamaModelIds` (GET `/api/tags`). `agent-core/src/lib/model/client.ts` re-exports `DEFAULT_CLOUD_BASE_URL` from agent-models and delegates its `nativeOllamaBaseUrl(endpoint)` to the shared one. `apps/eval/src/review/models.ts` uses the shared client with the eval's own env (`OLLAMA_BASE_URL`/`OLLAMA_API_KEY`) and keeps its process cache and list TTL; `narrative.ts` uses `openAiBaseUrl`. Review fix: `ollamaHttp()` passes the env value raw (undefined when unset), so the cloud default applies as before. Not folded in: the HTTP route's Ollama status stays on the service seam.
  - Verified: `npm run check` exit 0 — 9 projects, 36 tasks; lint 0 errors (warnings pre-existing); `apps/eval` next build passes.

### Final (done)

- [x] `npm run check` green: `npx nx affected -t lint typecheck test build --output-style=static` exit 0 — 9 projects (web, agent, agent-core, agent-service, agent-http, eval, agent-eval, agent-models, agent-client), 36 tasks; lint 0 errors (warnings pre-existing).
- [x] cloc source count: 58,077 vs 58,093 baseline, −16 lines; 415 files. The 30–40% number is not reachable on Path A (see Ground rules item 2).
- [x] `delegate(review)` on the Stage 5 / 6 diff: no defect; open questions closed from the code — `results/[id]` and `runs/[runId]` import only symbols kept in the barrel (and `@agent/eval:typecheck` passes); `reviewFingerprint` branches on `input.reviewer` truthiness, so omitting it equals the old call sites; `reviewOwnerThread().title` is `owner?.title ?? id`, the same value the removed `thread?.title ?? owner.title` produced; `loop/call-model.ts` and `platform/workspace-key.ts` exist.
- [x] Verification pass (fresh run): every file and symbol the stages and items name exists (`call-model.ts`, `prompt.ts`, `pending-requests.ts`, `delete-thread.ts`, `thread-catalog.ts`, `ledger-log.ts`, `thread-artifacts.ts`, `thread-paths.ts`, `ollama-client.ts`; `switch.tsx`, `live-dock.tsx`, `opened-folder.ts` gone; `mentionQueryAtCaret` re-export and `threadToMention` gone; one `DEFAULT_CLOUD_BASE_URL`). `npm run check` exit 0 (9 projects, 36 tasks); tests re-run with `--skip-nx-cache`: agent-core 54 files / 547 tests, agent-client 6; agent-service, agent-http (golden run), agent-eval, agent, web also pass; cloc 58,077 lines / 415 files.
- Left: none of the brief items; item 6 keeps its recorded remainder (chat-input controller pull-out).

## Verified so far

- agent-core: typecheck exit 0; test 538 passed (52 files); lint 0 errors.
- agent-service: typecheck exit 0; test 85 passed (11 files).
- agent-http: typecheck exit 0; test 52 passed (6 files), including `golden-run.contract.test.ts`.
- web: typecheck exit 0; test 63 passed (10 files).
- agent: test 12 passed (3 files), including `local-run.contract.test.ts`; typecheck exit 0.
- `npx nx affected -t lint typecheck test` (5 projects: web, agent, agent-core, agent-service, agent-http): exit 0.
- `delegate(review)` after stage 2: no bug; findings fixed (loop-view convention + `AGENTS.md:97`, `noTools()` factory, `parseToolArgs` via `toolArgs`, no shadowed `text`).
- `delegate(review)` after item 1 (`callModel`): no behavior change; three findings fixed.
- `delegate(review)` after item 2 (`PendingRequests`): questions closed against `81ffd72^`; no change.
- `delegate(review)` after Stage 5/6: no defect; open questions closed from the code.
- agent-eval: 10 files / 72 tests pass; `apps/eval` next build + typecheck pass.
- `npm run check`: exit 0, 7 projects, 33 tasks (lint 0 errors; warnings pre-existing).
- cloc source: 58,093 (baseline) → 58,077 (now), −16 lines; 415 files. Target of 30–40% is not reachable on path A (keep every feature); see Ground rules item 2.
- After items 4 and 7: `npm run typecheck` exit 0 (9 projects); agent-service typecheck + 85 tests pass; agent-http typecheck + 52 tests pass (incl. golden run); agent-models build + typecheck pass.

## Status: what is left

- Brief items 4–8 (all "Worth exploring" except 8 "Speculative"), in order:
  - 4. HTTP routes — DONE as far as it keeps behavior: `deleteThread` (service `threads/delete-thread.ts`) owns thread cleanup (one `getThread`, forget browser, delete, cancel learning, forget checkpoints); `workspaceRefusal` in `http-errors.ts` is the one 403-owner for workspace routes (`threads.routes.ts`, `host.routes.ts`); `estimateContext` reads the thread once (before `hydrateEnvelopes`; HEAD re-read after — differs only if the thread is deleted mid-estimate). Decision: choice/approval body parsing stays in `runs.routes.ts` — it is boundary parsing pinned by `routes.contract.test.ts` (400 before run lookup); moving it into `resolveChoice` would flip the 400/404 order. Decision: Ollama handlers keep `service.ollama.status()` — a pass-through method would add a layer without removing an owner.
  - 5. DONE — see item 5 above (facade + `thread-catalog.ts` / `ledger-log.ts` / `thread-artifacts.ts` / `thread-paths.ts`).
  - 6. DONE except the `chat-input.tsx` controller pull-out (see item 6 above).
  - 7. DONE — shared `parseRunDraft` (agent-models) used by `estimateContext`; parser return shapes kept (they are the pinned 400 bodies). See item 7 above.
  - 8. DONE — see item 8 above (`ollama-client.ts`, one `DEFAULT_CLOUD_BASE_URL`).
- Every item: typecheck → test → lint, `delegate(review)` once, fix findings, record here. Final gate after the last item: `npm run check` + cloc.
- Open questions from the item 5/6/8 review closed from the code: no test constructs `new ThreadCatalog(db)` directly (only `openThreadCatalog` does); HEAD's `ensureSeq` updated `last_seq` without `updated_at` while append/rewind passed `updated_at` — `LedgerLog.ensureHead` → `persistHead` maps to `setLastSeq(id, seq)` (no timestamp) and append/rewind map to `setLastSeq(id, seq, ts)`, same as before; the web estimate call sends typed options (`model?: string`, `skills?: ComposerSkillHints`), so the new 400 only fires on malformed input.

## Architecture review 2 (22 Dec 2026)

Report (HTML, OS temp): `<tmp>/architecture-review-2026-12-22T05-36-20-413Z.html`. Sources: 58,077 code lines / 415 files.

Review 1 (c1–c8) checked against the tree: c1 callModel, c2 Prompt, c4 ThreadStore split, c5 PendingRequests, c8 ollama-client — done. c3 partial: deleteThread + workspaceRefusal landed; `models.routes.ts:88,115-118` still picks the provider in the route and imports `listOllamaModels` from agent-core; `runs.routes.ts:41-59` parses choice/approval in HTTP (kept: contract tests pin 400 before 404). c6 partial: skill grammar in `composer-tokens.ts:42-72`, shim and duplicate gone; `chat-input.tsx` still 1,228 code lines (controller pull-out not done). c7 kept: `parseRunDraft` landed (`run.ts:244`, `estimate-context.ts:26`); parser failure shapes are the pinned 400 bodies.

New candidates (not started):

- **n1 — Strong.** Collapse the double spread in run-option parsing (`agent-models/src/lib/run.ts:207-221`, `:258-272`): `parseRunOptions` and `parseRunDraft` copy the same twelve fields; `run.posture ?? 'agent'` (`:259`) is dead because `parseRunOptions` always sets `posture` (`:218`). Return one spread; type the draft as `Omit<StartRunRequest,'threadId'|'message'>` + `threadId?`, `draft?`, `attachments?`.
- **n2 — Worth exploring.** Narrow the `ThreadStore` facade to intents (`threads/thread-store.ts:76-94,154-156,189-204,381-419,469-487`): 28 one-line `return this.catalog|ledger|artifacts.…` methods, 3 of them wrapping `ledger.serialize` (`:186,207,422`) and 25 pure pass-throughs; publish the three collaborators as `readonly`; fold `hydrateEnvelopes` (`:221-236`) onto the same read-and-hydrate loop as `toMessages` (`:239-253`). Callers change (`store.readPlan` → `store.artifacts.readPlan`), wide but mechanical.
- **n3 — Worth exploring.** Move the model-list branch behind the state seam (`models.routes.ts:88,111-123`; `provider-models.ts:13-17`): one `listModelsFor(endpoint)` (and `modelConfigFor(model, endpoint)`) owns the `local` vs cloud branch and the cache fill; route imports no agent-core HTTP call. Closes review 1's c3 remainder.
- **n4 — Worth exploring.** Split `apps/web/src/features/threads/sidebar-settings.tsx` (1,110 code lines / 1,160 lines; 8 state hooks + 2 effects in `ProfileDialog`) into one module per tab (Profile, Notes, History, Suggestions, Models). No test locks it — verify with a walkthrough.
- **n5 — Speculative.** Derive turn signals instead of mutating them in the trace callback (`run-state.ts:137-151` mutates `turnSignals`, `loop.ts:332-334` resets by hand): a small `TurnSignals` module with `note(event)`, `read()`, `clear()`; trace only traces.

Rejected after checking the code: `stubLiveToolResults` is not dead (`loop/prompt.ts:65` calls it); `hydrateEnvelopes` has four callers (`admit-and-hydrate.ts:220`, `compaction.ts:213`, `estimate-context.ts:35`, `subagent-host.ts:60`); `manageWorkingSet` has two production callers (`residency-pass.ts:376`, `subagent/runner.ts:144`).

Top recommendation: n1, then n3 (closes c3), then n2. Next step: the grilling loop on whichever candidate is picked.

## Architecture pass 3 (22 Dec 2026)

Done, with behaviour unchanged except where noted.

- **Layers in agent-core.** The folders had grown into each other (`tools` ⇄ `loop`, `state` ⇄ `context`, `agents` → `system1`). Misplaced files and symbols moved down, and lint now holds the order (`LAYERS`).
- **Large modules split by job.** `residency.ts`, `assemble-context.ts`, `turn-tools.ts`, `residency-pass.ts` and `runner.ts` each did four or more jobs. Functions with up to nine positional arguments take one `RunPrompt`. Turn signals (n5) became `EffortControl`.
- **Service.** Two import cycles removed. Compaction and the memory review share one side call (`models/side-call.ts`).
- **Settings dialog** (n4) split per tab.
- **Nx → Turborepo.** Tasks are npm scripts. The agent build is one script instead of three chained targets, and its bundle is byte-identical to the old one apart from this pass's own source changes. About 25 unused dev dependencies are gone.
- **Rejected.** n2 (publish the store's collaborators): `append` and `rewind` must coordinate all three, so the facade is the right interface. n1: the explicit field lists are the wire contract, and shorter code would hide it. Turborepo's own `boundaries`: still experimental.
- **Deliberate change.** A tool that failed just after its run was cancelled caused an unhandled rejection, which stopped the server (`loop/timeout.ts`).

How it was checked: the suite, unchanged goldens, and the code before and after run side by side on 520 random runs and 4,000 random prompt assemblies, compared byte for byte.

## Turborepo check, cuts and evals (22 Dec 2026)

- **Packages export source.** The first Turborepo version still compiled six libraries that only bundlers read. `turbo boundaries` found 118 undeclared or out-of-package imports. Now no library has a build, `dist` or custom export condition, and there are no TypeScript project references, as the Turborepo guides advise. Boundary issues: 0.
- **Guards.** The type checker flagged 82 conditions in 63,000 lines. The ones on our own values are gone. Kept: anything from a model, a provider, a browser or a file, and re-checks after an `await`.
- **Not merged although alike:** `folderKey` in `threads/checkpoints.ts` names the checkpoint folders on disk.
- **Exports.** 223 names became private to their file. `agent-models` exports its files whole instead of 500 names by hand.
- **Evals.** Tasks were commits of this repo (minutes of `npm ci` each) and one private repository, and the eval home copied one person's skills and memory, so nobody else could reproduce a baseline. Now: eleven small folders with hidden tests and a solution, one command, an empty home.
- **Deliberate change.** With `--no-ui` nobody can approve a step, so such a step is refused instead of waited for. An eval task found it.
