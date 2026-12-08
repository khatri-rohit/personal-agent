---
name: Eval Observability Review
overview: "Phase 7 ships the measurement loop; after ship the work is a weekly operating mindset—read distributions, classify harness vs model, change one owning layer, re-gate. Coding and research use different graders on the same Explore/Compare surfaces."
todos:
  - id: patch-docs-evolution
    content: "Amend eval docs: dual suites, compare API, Explore/Compare IA, plus post-ship operating playbook (signal→layer map, weekly ritual)"
    status: pending
  - id: implement-e0-e1-compare
    content: "Build agent-eval readers + metrics + compareRuns/compareThreads (distributions, never single trials); workspace grouping"
    status: pending
  - id: scaffold-eval-app
    content: "Scaffold apps/eval: Usage | Evals | Explore | Compare; Workspace→Thread→Conversation→right-pane Trace"
    status: pending
  - id: dual-suites-e2-e3
    content: "Task runner + baselines/gate for coding suite first; research suite with rubric judge after coding gate is stable"
    status: pending
  - id: post-ship-playbook-doc
    content: "Land 'After ship' section into eval-implementation-plan.md so harness threads follow the same ritual"
    status: pending
isProject: false
---

# Eval observability — how to evolve the harness through evals

## Verdict

The written Phase 7 stack ([`eval-observability-plan.md`](docs/plans/eval-observability-plan.md) + [`eval-implementation-plan.md`](docs/plans/eval-implementation-plan.md)) is the right **measurement machinery**. Your real goal is larger: a **closed improvement loop** that turns thread performance into attributable harness and model changes.

That loop needs three compare modes the current docs under-specify:

1. **Organic threads** — new real work: Workspace → Thread → Conversation → right-pane Trace (your dashboard).
2. **Controlled eval runs** — same task, n trials, harness git SHA + model recorded; compare distributions to baseline (E2/E3).
3. **Cross-thread / cross-run compare** — side-by-side E1 metrics and finish-reason histograms so regressions are visible before you open a single trace.

**Coding** and **research** share readers and the viewer shell but must **not** share graders or success definitions. This repo already splits profiles as [`HOME_MODE`](packages/agent-models/src/lib/mode.ts) (research-leaning home) vs [`WORKSPACE_MODE`](packages/agent-models/src/lib/mode.ts) (folder-bound coding). Suites must follow that split.

Overturn the companion doc’s note that a thread-drilldown board is deferred: **Explore + Compare are in Phase 7 E4**, built on the same `@agent/agent-eval` readers — not a later project.

## Core mental model (keep)

When we evaluate “the agent,” we evaluate **harness + model together** (Anthropic). Units:

| Term | In this repo |
| --- | --- |
| Task | `evals/tasks/<id>.json` |
| Trial | One API run → one `runId` |
| Transcript | `traces/<runId>.jsonl` + ledger |
| Outcome | Coding: workspace end state. Research: answer quality vs rubric / known facts |
| Agent harness | `runLoop`, tools, gates, compaction, modes |
| Eval harness | `packages/agent-eval` + `apps/eval` |
| Suite | Capability + regression task sets per profile |

Rules that must stay absolute:

- **Grade outcomes; use transcripts for diagnosis** (never score “the agent said done”).
- **Never compare single trials** — medians, pass@k, spread.
- **One harness change per attributable eval run** — record git SHA + model id on every result.
- **Fix the owning layer** (limits, registry, compaction, gates, prompts) — do not prompt-patch individual failures.
- **No LLM on the agent request path**; judges only offline (E5).

## How the harness evolves (the product of Phase 7)

```mermaid
flowchart TB
  observe[Observe organic threads Explore]
  pattern[Triage failure classes from E1]
  taskize[Add or harden a task from a real failure]
  change[Change one owning layer or model mapping]
  suite[Run suite n trials E2]
  gate[Compare vs baseline E3]
  diagnose[Open representative trace E4]
  baseline[Update baseline only after pass]

  observe --> pattern
  pattern --> taskize
  taskize --> change
  change --> suite
  suite --> gate
  gate -->|fail| diagnose
  diagnose --> change
  gate -->|pass| baseline
  baseline --> observe
```

**Failure class → owning layer** (do not skip this map):

| Pattern in traces / metrics | Fix here |
| --- | --- |
| Many `limit.tokens` / high idle share before first edit | Budget machine / residency ([`loop/limits.ts`](packages/agent-core/src/lib/loop/), assemble-context) — not a longer prompt |
| Consecutive tiny `read_file` walks, re-reads after eviction | Compaction / eviction / tool result shape |
| Scope violations | Path jail / registry / posture — not instructions |
| Passes but 2× tokens vs baseline | Dedup, compaction, child cost share |
| Research: duplicate sub-searches, SEO junk sources, endless browse | Delegate brief quality, tool descriptions, effort-scaling heuristics (Anthropic multi-agent research lessons) |
| Research: correct facts, weak citations / incomplete aspects | Answer assembly + citation pass; rubric judge — not coding graders |
| Model A vs B on same suite | Model/role mapping only after harness SHA is held fixed |

**Mining rule:** every class of organic failure that the suite cannot catch becomes a new task. Suite growth is failure-driven, not invented.

## Standard coding harness (workspace suite)

Aligned with SWE-bench / Terminal-Bench style and this repo’s posture.

**Entry point:** real `POST /api/agent/run` with `kind: workspace`, pinned fixture commit, isolated `evals/home`.

**Graders (cheapest first, stop when measured):**

1. End-state: commands / file assertions on the workdir after the trial.
2. Budget: tokens, wall, no unexpected `limit.*`.
3. Scope: `git diff` ⊆ `scope.allow`.
4. Optional transcript heuristics: time-to-first-edit, idle share, re-read rate (efficiency, not pass/fail of capability).
5. Pairwise/pointwise judge only for fuzzy quality after deterministic graders exist.

**Capability vs regression:** hard tasks stay capability (low pass@k is OK); saturated tasks graduate to regression (any drop fails the gate).

**Primary KPIs** (from harness-performance-plan): prompt tokens per task, success rate, scope violations, wall time — measured as distributions.

## Standard research harness (home / research suite)

Research is open-ended: many valid paths. Anthropic’s multi-agent research work is the template: judge **outcomes + reasonable process**, not a fixed tool sequence. Token spend and tool count explain most variance; multi-agent helps breadth but costs ~15× chat — evals must catch **over-spend on simple queries**.

**Entry point:** `kind: home` (and later workspace+web research tasks if product needs them), same HTTP path.

**Graders:**

1. Known-answer checks when the task has a ground truth (list X, find Y) — code or constrained judge “is the answer present.”
2. Rubric LLM judge (offline, **judge model ≠ agent model**): factual accuracy vs sources, citation accuracy, completeness, source quality, tool efficiency / effort-scaling.
3. Process heuristics from traces: sub-agent count vs query complexity band, duplicate query rate, child token share, `research_gate` / `stall_nudge` counts.
4. Human spot-check calibration before any judge-based gate.

**Do not** grade research with coding file/scope checks. **Do not** gate merges on research judge alone until calibrated.

Start ~15–20 real queries (Anthropic: small suites find large early wins). Grow from bad organic Home threads.

## Compare surfaces (what E1/E4 must add)

Without compare, you only have anecdotes. Required library APIs (E0/E1):

- `compareRuns({ runIds[] | resultDirs[] })` → table of E1 metrics + finish reasons + harnessSha + model.
- `compareThreads({ threadIds[] })` → per-thread rollups (median tokens, idle share, limit histogram) for organic Explore.
- `compareSuites({ baseline, candidate })` → E3 gate diff (already planned).

Viewer **Compare** tab (E4):

- Pick 2–N threads or 2 suite result folders.
- Show metric deltas and spark-style finish-reason mix.
- One click opens the worse side’s representative trace in the right pane.

**Organic “new thread” workflow:** after a real workspace session, open Explore → that thread → expanded latest conversation → metrics strip; pin it into Compare against a prior good thread or against the last eval trial of a related task.

## E4 product shell (locked)

Top nav: **Usage | Evals | Explore | Compare**.

```mermaid
flowchart LR
  subgraph explore [Explore]
    WS[Workspace or Home]
    TH[Threads newest first]
    CV[Conversations newest top]
  end
  subgraph right [Right pane not modal]
    Trace[Seq TraceEvent timeline]
    Metrics[E1 metrics]
    Kids[Nested child runs]
  end
  WS --> TH --> CV --> Trace
```

- Newest conversation at top, oldest at bottom; top expanded by default.
- Right pane = full thread/run breakdown (virtualized for 77+ iteration traces).
- Home = synthetic bucket; sub-agents nest under parent run in the inspector.

## Stage amendments (build order)

| Stage | Keep | Add |
| --- | --- | --- |
| E0 | Catalog/trace/listRuns CLI | `listWorkspaces`, `listThreads`, `readLedger`; read-only sqlite |
| E1 | Per-run metrics | Per-thread rollup; `compareRuns` / `compareThreads`; `--json` |
| E2 | Coding task runner first | `suite: coding \| research` in task JSON; record harnessSha + model; Home Q&A migrate as research/home tasks |
| E3 | Coding gate on medians | Separate baselines per suite; research gate only after judge calibration |
| E4 | Next viewer on library | Usage / Evals / Explore / Compare + Workspace→Thread→Conversation→right pane |
| E5 | Optional judge | Research rubric primary consumer; never sole coding gate |

Cost model unchanged: E0/E1 free and constant; E2/E3 spend capacity; one stage per harness run.

## What not to do

- Do not merge eval UI into `apps/web`.
- Do not write into personal `$AGENT_HOME` except `evals/`.
- Do not change `TraceEvent` meanings for prettier charts.
- Do not attribute a win to “the model” when harness SHA and model both moved.
- Do not build hundreds of synthetic tasks before mining real failures (`d8d1e745…` remains the seed coding pathology).

## Doc patch targets (when executing)

1. [`docs/plans/eval-observability-plan.md`](docs/plans/eval-observability-plan.md) — Goal + E0/E1/E2/E4: dual suites, compare APIs, viewer IA.
2. [`docs/plans/eval-implementation-plan.md`](docs/plans/eval-implementation-plan.md) — coding vs research graders; Explore/Compare in E4; paste **After ship** playbook below into §6/new §10 so a workspace thread can follow it.

---

## After ship — what happens and how you use evals

Assume E0–E4 exist. The product is no longer “build a viewer.” The product is a **habit**: every interesting thread and every harness PR ends in Compare → Gate → one fix.

### Three weekly rituals

**1. After every real hard thread (organic research)**  
Explore → that workspace/thread → latest conversation expanded → right-pane metrics. Ask only:

- Did it finish with `end` or a `limit.*`?
- Idle share / time-to-first-edit (coding) or tool-efficiency / child share (research)?
- First wrong decision in the timeline (not the last error)?

If the failure is repeatable in spirit, **add a task** that would have caught it. Pin the thread into Compare against a “good” prior thread of the same shape.

**2. Before merging a harness or model-mapping change**  
Hold model fixed (or hold harness SHA fixed — never move both). Run the affected suite (`--repeat 3`). Gate vs baseline. Only open traces for failing *classes*. Merge only if regression suite holds and medians do not regress >10% tokens (or your gate thresholds).

**3. Weekly suite health (capacity budget)**  
Full coding regression + a thin research sample. Look at spread flags: unstable tasks cannot gate. Graduate saturated capability tasks into regression. Retire flaky tasks or tighten graders.

### Decision tree: harness vs model vs task

```mermaid
flowchart TD
  signal[Signal from Compare or Gate]
  sameModel{Same model id and harnessSha?}
  class{Failure class clear in traces?}
  layer[Change owning harness layer]
  model[Try model or role map only]
  task[Fix grader or task ambiguity]
  both[Split experiment: harnessSha fixed then model]

  signal --> sameModel
  sameModel -->|no both moved| both
  sameModel -->|yes| class
  class -->|yes pattern across trials| layer
  class -->|pass rate low but traces look competent| model
  class -->|grader rejects valid outcomes| task
```

**Improve the harness when** the *same* model repeatedly shows a structural pattern: budget thrash, read walks, eviction thrash, scope escapes, bad child spawn, research over-spend on simple queries. These are loop/tools/gates/compaction/prompt-contract bugs.

**Improve / swap the model when** harness SHA is fixed, process looks sane (right tools, reasonable effort), but end-state or rubric quality still fails across trials. Then change default model or `explore`/`review` role mapping — and re-run the suite with harness held fixed.

**Improve the eval (task/grader) when** humans disagree with the grade, or a “fail” was a valid alternate solution. Never silently loosen the gate to make a bad harness look green.

### Signal → expected improvement area

| What you see | Expect to improve | Do not start with |
| --- | --- | --- |
| High idle share, many tiny reads, late/no edit | Context assembly, eviction, tool result size, steering (`stall_nudge`) | A bigger model |
| `limit.tokens` / `limit.iterations` common | `ModeLimits`, Continue policy, in-run compaction ratios | Longer system prompt |
| Scope violations / edits outside allow | Path jail, posture, registry intersection | “Please stay in scope” prompt line alone |
| Passes checks but 2× tokens vs baseline | Dedup, residency `keep`, child cost, skill eviction | Turning temperature |
| Child share huge, parent idle | Delegate briefs, profile limits, when-to-delegate heuristics | More parallel children by default |
| Research: duplicate searches, SEO junk, endless browse | Tool descriptions, effort-scaling bands, source heuristics | Coding file graders |
| Research: facts OK, citations/completeness weak | Answer/citation stage + rubric judge calibration | Token budget only |
| One model wins on coding, loses on research | Per-mode / per-role model map — separate suite numbers | One global “best model” |
| High spread (tokens or pass) on a task | Task clarity, flake in checks, or true stochastic cliff — flag unstable | Trusting that task in the gate |

### What “good” looks like after a few cycles

- **Regression suite** ~stable pass@k; any drop is a stop-ship signal.
- **Capability suite** still has headroom (not all green — room to climb).
- **Organic Explore** threads show falling idle share and fewer `limit.tokens` endings on similar work.
- **Compare** of harness SHA A vs B attributes the win to one layer (you can name the PR).
- **Usage** page shows capacity per 1M prompt tokens improving or holding while success holds (harness-performance-plan intent).

### Anti-mindset (how teams waste evals)

- Cherry-picking one green trial after a change.
- Moving model and harness together, then declaring victory.
- Prompt-tuning to one failing transcript instead of the owning layer.
- Growing synthetic tasks instead of mining organic failures.
- Using the research judge as a coding gate (or vice versa).
- Skipping Compare and “eyeballing” the chat UI.

### One-sentence operating system

**Results do not tell you what to ship — they tell you which layer owns the next experiment; the gate tells you whether to keep it.**

## Deferred (not Phase 7 build): Trace Analyst in `apps/eval`

User intent: select multiple threads/chats in the eval UI, prompt an agent (“analyze both; what can we learn?”), get synthesis for harness improvement.

**Judgment:** valuable as a **hypothesis generator**, dangerous as a **gate or owner of truth**. Ship deterministic Compare + Gate first; add Analyst only after metrics/trace panes exist.

**Ideal design (architecture-agnostic):**

1. Selection → packed **evidence cards** (E1 metrics, finish reasons, harnessSha/model, first N markers) — never raw multi-megatron traces in the first prompt.
2. Analyst agent with **tools** to pull more (`get_run_metrics`, `get_trace_window(seq)`, `find_tool_pattern`, `get_ledger_turn`) — retrieval, not dump.
3. Structured output only: failure classes, owning layer, proposed task stubs, confidence — human confirms before any harness change.
4. Separate model from agent-under-test; offline only; never request-path.

Out of scope for current E0–E5 todos.

## Bottom line

Ship Phase 7 so Explore/Compare/Gate exist; then run the rituals above. Coding evals evolve the workspace harness (budget, context, tools, scope). Research evals evolve home/web process (effort, sources, answers). Model changes are a separate, SHA-controlled experiment — never a substitute for reading the first wrong decision in the trace. Analyst-in-UI is a later accelerator on top of Compare, not a replacement for it.
