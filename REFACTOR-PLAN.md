# Harness refactor plan

How and why the source of the harness is being reduced and cleaned. Read this with [ARCHITECTURE.md](./ARCHITECTURE.md) (how it works) and [AGENTS.md](./AGENTS.md) (module map and rules).

## Goal

Reduce the harness source by 30–40% and make it easier to contribute to, with **no change to behaviour**: the loop, gates, ledger, events, HTTP routes, prompts sent to the model, and the goldens stay identical.

## Ground rules (agreed)

1. **Behaviour is frozen.** Goldens, HTTP routes, events, ledger rows and prompts sent to the model must stay byte-identical.
2. **Path A was chosen.** Keep every feature; only subtract repetition, over-engineering and dead code. The 30–40% number needs features to be removed, which was not authorised, so the realistic result on this path is 3–5% fewer lines with a cleaner structure.
3. **No narration comments.** Comments only say why, never restate the next line.
4. **One source of truth** for each rule: one retry predicate, one column list, one error formatter, one helper per concern.
5. **Every stage passes its own check before the next starts**: `npx nx run <project>:typecheck` then `:test`, and `npx nx run-many -t lint` when imports changed. The full gate is `npm run check` at the end.
6. **Tests are the behaviour lock** and are not reduced.
7. **Review once** after edits pass (`delegate(review)`); fix findings inside the request, list the rest.

## Baseline (before any edit)

`cloc --include-ext=ts,tsx`, `node_modules`/`dist`/`.nx` excluded:

| Scope         | Files | Code lines |
| ------------- | ----: | ---------: |
| Everything    |   587 |     71,819 |
| Source only   |   408 |     58,093 |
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

- [x] `FinishView`, `ResidencyView`, `CardView` → `RunState` aliases (`loop/turn-finish.ts:47`, `loop/residency-pass.ts:57`, `loop/state-card.ts:11`); drop unused imports.
- [x] `transientUnlessCapacity` in `loop/model-retry.ts:20`; used at `loop/loop.ts:435`, `loop/turn-finish.ts:131`, `loop/residency-pass.ts:703`.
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
- [ ] Delete dead `apps/web/src/components/ui/switch.tsx` (no importer, no `<Switch>` usage).
- [ ] Inline one-consumer modules: `features/conversation/live-dock.tsx` → `app/chat-page.tsx`; `features/threads/opened-folder.ts` → `main.tsx`.
- [ ] `apps/eval`: `review/verdict.tsx:35-37` private `percent()` duplicates `lib/format.ts:16-18`; `app/page.tsx:24,27` calls `readCatalog(home)` twice; `DEFAULT_CLOUD_BASE_URL` declared in both `review/models.ts:15` and `review/narrative.ts:16`.
- [ ] `apps/eval/src/lib/format.ts` and `packages/agent-eval/src/cli/format.ts` duplicate tokens/duration/percent.
- [ ] `apps/eval/src/lib/home.ts` and `packages/agent-eval/src/cli/args.ts` duplicate `agentHome`/`evalHome`.
- [ ] `apps/eval`: the `reviewOwnerThread → readLedger + listRuns → flattenRuns → reviewFingerprint` sequence is written three times (`review/cta.tsx:28-36`, `review/actions.ts:51-59`, `app/threads/[id]/review/page.tsx:32-41`). One helper.
- [ ] `packages/agent-eval/src/index.ts`: drop exports no other package imports (verify with repo-wide grep first).

### Stage 6 — comments and docs

- [ ] Trim narration comments; keep why-comments.
- [ ] Update ARCHITECTURE.md / AGENTS.md where a file name or layout changed.

### Architecture follow-through brief (from the architecture review)

- [x] **Item 1 — `loop/call-model.ts`.** `callModel(s, request)` owns the model-call protocol for the main turn (`loop.ts`), the final answer (`turn-finish.ts`) and the hard-cap summary (`residency-pass.ts`): the `llm_request` row, the retry via `transientUnlessCapacity`, `chargeOwn`, the `llm_response` row. `what` is a closed union `'model call' | 'final call' | 'hard-cap summary call'`; `internal: true` keeps the summary rows lean and implies `final: true`; `stopIfAborted` preserves the main turn's abort-before-charge order; a streaming call restarts `assistant.started` through `StreamMessage`. `model-retry.ts` stays the private retry helper.
  - Verified: agent-core typecheck exit 0, 538/538 tests, lint 0 errors. `delegate(review)`: no behavior change in trace rows, events, charge timing or retry text; three findings fixed (`internal` implies `final`, `what` union, trace/emit interleaving note left as is).
- [x] **Item 2 — `run/pending-requests.ts`.** `PendingRequests<TRequest, TResult>` owns the pending prompt machine (`open(signal, request, announce)`, `get`, `delete`, `entries`): fresh id, abort wiring (delete + reject with the signal reason, else `RUN_CANCELLED_REASON`), and the ticket map. `RunHandle` holds two instances (`pendingChoices`, `pendingApprovals`); `requestChoice`/`requestApproval` delegate to `open`; `resolveChoice`/`resolveApproval` and `activeRun` use `get`/`delete`/`entries`. Public `RunManager` API unchanged. New test `run/__tests__/pending-requests.test.ts` (4 tests) covers abort-while-pending for both kinds, the non-Error reason fallback, resolve-then-abort, and pre-aborted signals.
  - Verified: agent-core typecheck exit 0, 53 files / 542 tests pass, lint 0 errors (122 pre-existing warnings). Not yet reviewed by `delegate(review)`.
- [ ] Items 3–8 from the brief (Prompt, HTTP rules behind the state seam, ThreadStore split, composer-tokens, Problem[], ollama-client).

### Final

- [ ] `npm run check` green (`npx nx affected -t lint typecheck test build`).
- [ ] cloc source count against 58,093 baseline.
- [ ] `delegate(review)` once; fix findings inside the request.

## Verified so far

- agent-core: typecheck exit 0; test 538 passed (52 files); lint 0 errors.
- agent-service: typecheck exit 0; test 85 passed (11 files).
- agent-http: typecheck exit 0; test 52 passed (6 files), including `golden-run.contract.test.ts`.
- web: typecheck exit 0; test 63 passed (10 files).
- agent: test 12 passed (3 files), including `local-run.contract.test.ts`; typecheck exit 0.
- `npx nx affected -t lint typecheck test` (5 projects: web, agent, agent-core, agent-service, agent-http): exit 0.
- `delegate(review)` after stage 2: no bug; findings fixed (loop-view convention + `AGENTS.md:97`, `noTools()` factory, `parseToolArgs` via `toolArgs`, no shadowed `text`).
- cloc source: 58,093 (baseline) → 57,847 (now), −246 lines. Target of 30–40% is not reachable on path A (keep every feature); see Ground rules item 2.

## Status: what is left

- Stage 4 (agent-service): `writeJsonPretty` copies, loopback check, workspace-key hash, serializer duplicates; agent-client and agent-models were only skimmed.
- Stage 5 (apps): delete dead `apps/web/src/components/ui/switch.tsx`; inline `live-dock.tsx` into `chat-page.tsx` and `opened-folder.ts` into `main.tsx`; `apps/eval` `verdict.tsx` private `percent()`, `app/page.tsx` double `readCatalog(home)`, `DEFAULT_CLOUD_BASE_URL` declared twice; eval/agent-eval `format.ts` and `home.ts` duplication; one helper for the `reviewOwnerThread → readLedger + listRuns → flattenRuns → reviewFingerprint` sequence; drop unused `agent-eval` index exports (verify with repo-wide grep first).
- Stage 6: narration comments; `ARCHITECTURE.md` (view types note if mentioned); `delegate(review)` once more after stage 4.
- Final: `npm run check` (full affected lint typecheck test build).
