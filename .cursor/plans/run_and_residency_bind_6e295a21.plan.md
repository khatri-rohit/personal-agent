---
name: Run and Residency bind
overview: "After Tool bind, deepen Run then Residency without changing protocol. Subtract first: fold host start-run into named phases behind `startThreadRun`, then make `residency.ts` the one eviction policy with two thin adapters. Goldens stay; no package merge."
todos:
    - id: a-phases
      content: "A: Extract startClaimedRun into admitAndHydrate / assembleForLoop / buildLoopConfig / afterRun behind startThreadRun; no new packages; deletion test on any new file; production-grade, no stubs"
      status: in_progress
    - id: a-proof
      content: "A: nx test agent-service, agent-http, agent (local-run); lint; goldens unchanged"
      status: pending
    - id: b-policy
      content: "B: Move eviction decisions from residency-pass into residency.ts / reshape-cost.ts; leave pass as adapter + traces + hard-cap model call"
      status: pending
    - id: b-adapters
      content: "B: Keep in-run vs compactThread as two adapters; share only sectioned-summary / restore-files / compactionMarks"
      status: pending
    - id: b-proof
      content: "B: nx test agent-core (residency + replay eviction/hard-cap/reread); no vitest -u"
      status: pending
isProject: false
---

# Bind Run, then Residency (subtract-first)

Tool bind is finished (`listTools` + `createRunToolset` in [registry.ts](packages/agent-core/src/lib/tools/registry.ts); `registerToolProvider` gone). Catalog locality already split workspace tools into one file each. Last session’s failure mode was **file-split that added lines without shrinking execute**. A and B must reverse that: fewer hops, same events, same goldens.

Locked from prior sessions (do not reopen):

- Package tiers stay (`agent-models` → `agent-core` → `agent-service` → `agent-http` → `apps/agent`). Do not merge host and engine.
- Tool / Skill / Sub-agent stay three catalogs. No MCP.
- Goldens are protocol pins: [loop/**replay**](packages/agent-core/src/lib/loop/__replay__), HTTP `workspace-run.json`, CLI `local-run.json`. Do not delete; do not `vitest -u` unless the protocol field set is unchanged.
- Ask posture still strips `edit_file` / `run_terminal` by name. Child profiles keep `tools: string[]`.
- In-run residency and between-run compaction stay **two adapters**. Do not smash live `messages[]` with disk snapshots.

Skills check vs this goal:

- **subtract-before-you-add**: delete leaked policy / duplicated start script first; do not add a `run/` facade that only re-exports.
- **codebase-design**: deep module = small interface + large implementation. Interfaces are `startThreadRun` (host) and `runLoop` (engine); for residency, `manageWorkingSet` / `foldResidue` / `planCompaction` (policy) with thin adapters.
- **nx-run-tasks**: proof is `npx nx test`, never raw vitest as the primary command.

**Sequence:** A then B. Run is host-local and does not retouch replay eviction order. Residency is the hottest cluster and the goldens that pin `context_evicted` / `context_compacted_inrun`. Doing both in one pass will mix host wiring diffs with eviction diffs and make a golden failure un-diagnosable.

**Track A quality:** production-grade extraction only. No stubs, placeholders, or clever-but-fragile patterns. Each phase is the existing logic, moved, with the same error handling. If a phase boundary is ambiguous, leave it in `startClaimedRun` and comment why — do not invent a fifth name or guess.

**Prediction (write this down; check it after each slice):**

- Net production lines in A drop (target: [start-run.ts](packages/agent-service/src/lib/runs/start-run.ts) 602 → ~250 composer + 2–3 phase files that **hide** work, not pass-throughs). If line count rises, abort the split and fold back.
- HTTP/CLI goldens stay green with **zero** `-u`.
- After B, [residency-pass.ts](packages/agent-core/src/lib/loop/residency-pass.ts) 681 shrinks toward a ~200-line adapter (order + traces + hard-cap model call). Policy stays in [residency.ts](packages/agent-core/src/lib/context/residency.ts) (~1000 is acceptable: that file **is** the module).
- Replay `eviction.json` / `hard-cap.json` / `reread-budget.json` stay byte-stable on event order.
- Child runs and isolated CLI still call `RunManager.claim` + `runLoop`, never `startThreadRun`.

```mermaid
flowchart TB
  subgraph host [agent-service host Run]
    HTTP[HTTP startThreadRun]
    Start[startThreadRun]
    Prep[prepareRun]
    CompactHost[compactThread]
    Mgr[RunManager claim start wait]
    HTTP --> Start
    Start --> Prep
    Start --> CompactHost
    Start --> Mgr
  end
  subgraph engine [agent-core]
    Loop[runLoop]
    Tools[runToolTurn]
    Pass[residency-pass adapter]
    Policy[residency.ts policy]
    Mgr --> Loop
    Loop --> Tools
    Tools --> Pass
    Loop --> Pass
    Pass --> Policy
    CompactHost --> Snapshot[compact-snapshot + sectioned-summary]
  end
```

---

## Option A — Make the Run one host module

**Problem (as of this tree):** `startThreadRun` already exists and is the HTTP/queue seam ([runs.routes.ts](packages/agent-http/src/lib/runs/runs.routes.ts), [queue.ts](packages/agent-service/src/lib/runs/queue.ts)). The module is still shallow because [startClaimedRun](packages/agent-service/src/lib/runs/start-run.ts) (L122–601) is one script: rewind, ledger, **double** `prepareRun` around `compactThread` (L316–335), System1/effort/capacity, then a 140-line `claim.start` options object plus `onFinished` (checkpoint, usage log, last-run, compact, learning, queue). Understanding one send still means eight files. Engine `RunManager` + `runLoop` are already a clean seam — do not fold them into the host.

**What not to do:** merge `agent-core/run` with `agent-service/runs`; unify [local-run.ts](apps/agent/src/local-run.ts) with `prepareRun` (CLI is stripped: no memory, user skills, System 1, approvals); add `prepareForRun`; create a barrel `run/index.ts` that re-exports everything.

**Interface (keep):** `startThreadRun(service, request) → StartRunResult`. Internals concentrate behind it.

**Implementation (subtract, then name phases):**

1. In [start-run.ts](packages/agent-service/src/lib/runs/start-run.ts) only (no sibling files — they fail the deletion test: one importer). Extract **real** phases that each own a decision:
   - `admitAndHydrate` — predecessor wait through hydrate envelopes. Closing + claim stay in `startThreadRun` (claim must be synchronous before the first await).
   - `assembleForLoop` — `prepareRun` + optional `compactThread` + re-`prepareRun`. Keep the double call.
   - `buildLoopConfig` — thinking/System1/capacity + the `claim.start` options bag.
   - `afterRun` — the `onFinished` body only: checkpoint, usage, last-run, task record, learning, title wait, `maybeCompactThread`. **Not** `startQueued` (explicitly after settle, not inside `onFinished`).
   - Left in `startClaimedRun` (ambiguous, do not guess): interrupted `writeLastRun`, `checkpointBefore`, approvals load, plan publish, `emitCompacted`, `titleNewThread`, `wait` → `startQueued`.
2. Leave [run-context.ts](packages/agent-service/src/lib/runs/run-context.ts) `prepareRun` as the shared “what the model sees” slice (also [estimate-context.ts](packages/agent-service/src/lib/runs/estimate-context.ts)).
3. Leave [run-manager.ts](packages/agent-core/src/lib/run/run-manager.ts) as lifecycle (claim / start / wait / choice / approval / TTL). Child [runner.ts](packages/agent-core/src/lib/subagent/runner.ts) L552–641 keeps claiming the same manager.
4. Deletion test: if a new file is only imported once and is &lt;80 lines of forwarding, fold it back.

**Tests:** no new golden. Existing HTTP workspace golden + `npx nx test @agent/agent-service` / `@agent/agent-http`. If there is no test that exercises `startThreadRun` rewind + pre-run compact, add **one** host test against the existing scripted-model pattern — not a new replay.

**Allowed paths:** `packages/agent-service/src/lib/runs/start-run.ts` and at most two new siblings (`assemble-for-loop.ts`, `after-run.ts`) if they actually hide complexity. Touch `run-context.ts` only if a type needs sharing.

**Forbidden:** `agent-core/loop/*`, `context/residency.ts`, goldens, `apps/web`, package graph.

---

## Option B — Bind Residency (after A)

**Problem:** Policy already lives in [residency.ts](packages/agent-core/src/lib/context/residency.ts) (header L14–33: traits, no tool names). The leak is [residency-pass.ts](packages/agent-core/src/lib/loop/residency-pass.ts) (681): it re-implements **when** to call `planWorkingSet` / `foldResidue` / `reshapeCost` / window cards / hard-cap fold, plus traces. [assemble-context.ts](packages/agent-core/src/lib/context/assemble-context.ts) stubs at run start and reports `needsCompaction`; it does not compact. Host [compaction.ts](packages/agent-service/src/lib/runs/compaction.ts) writes a disk `Snapshot` via [compact-snapshot.ts](packages/agent-core/src/lib/context/compact-snapshot.ts) + [sectioned-summary.ts](packages/agent-core/src/lib/context/sectioned-summary.ts). Same _idea_ (shrink the prompt), different _tape_ (live array vs ledger snapshot).

**What not to do:** run `manageWorkingSet` on disk history; let host compaction mutate `messages` before `runStart`; split `residency.ts` into many files; fold `assemble-context` into residency; change `hardCapTokens` / `compactionMarks` / `reshapePaybackShare` numbers.

**Interface:**

- Policy (engine, unexported from `agent-core` index — keep internal): `manageWorkingSet`, `foldResidue`, `runCut` / `foldRunRange`, `reshapeCost`/`chooseRemovals`.
- In-run adapter: `manageResidency`, `guardResultWindow`, `enforceWindow`, `enforceHardCap` on `ResidencyView`.
- Between-run adapter: `planCompaction` + host `compactThread` / `maybeCompactThread`. Shared helpers already: `sectioned-summary`, `restore-files`.

**Implementation:**

1. Inventory every policy branch in `residency-pass` (`workingSetPass`, `deferRow`, reshape hold, hard-cap summary vs extractive fold). Move **decision** functions into `residency.ts` (or `reshape-cost.ts` if it is only payback) until the pass is: stub → call policy → apply → trace.
2. Keep call order documented in `manageResidency` (L76–92): stub live results → ephemeral leave → optional superseded → optional residue fold → task record. Loop still calls `enforceHardCap` after `runToolTurn` ([loop.ts](packages/agent-core/src/lib/loop/loop.ts) L463–464) and `enforceWindow` before the model (L288–290).
3. Host compact stays the second adapter. Only share types/helpers already shared (`compactionMarks`, sectioned summary, restore files). Do not import `ResidencyView` into agent-service.
4. [assemble-context.ts](packages/agent-core/src/lib/context/assemble-context.ts) stays tape assembly + start stubs. Do not bind it in this slice (`shapeBareResult` / assemble god-file stay deferred).

**Tests (must stay green without `-u`):** [residency.test.ts](packages/agent-core/src/lib/context/residency.test.ts), [reshape-cost.test.ts](packages/agent-core/src/lib/context/reshape-cost.test.ts), [compact-snapshot.test.ts](packages/agent-core/src/lib/context/compact-snapshot.test.ts), replay goldens `eviction.json` / `hard-cap.json` / `reread-budget.json`, [limits-consistency.test.ts](packages/agent-core) compaction vs hard cap.

**Allowed paths:** `packages/agent-core/src/lib/context/residency.ts`, `reshape-cost.ts`, `loop/residency-pass.ts`, tests next to them.

**Forbidden:** changing token constants in [agent-models/src/lib/context.ts](packages/agent-models/src/lib/context.ts) / [pricing.ts](packages/agent-models/src/lib/pricing.ts); rewriting `assemble-context.ts`; host/engine merge; `vitest -u`.

---

## Proof (both slices)

From repo root, npm / `npx nx` only:

- `npx nx test @agent/agent-core`
- `npx nx test @agent/agent-service`
- `npx nx test @agent/agent-http` (contract + workspace golden)
- `npx nx test @agent/agent` (local-run golden)
- `npx nx run-many -t lint -p @agent/agent-core,@agent/agent-service,@agent/agent-models`

Stop if goldens fail. Do not re-record. Do not commit unless asked.

---

## Out of this program

Loop pass-through fold (`policy-trace.ts`, `model-call.ts`, `timeout.ts`), Prompt-as-module, Capability catalog, agent-models barrel, `assemble-context` 1118-line rewrite, `subagent/runner.ts` 959-line rewrite. Those stay later subtract slices.
