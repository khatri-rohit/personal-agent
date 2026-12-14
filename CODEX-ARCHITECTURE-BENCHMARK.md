# Codex Architecture Benchmark: Codex vs Our Harness vs Cursor vs Claude Code

> Research date: 2026-12-14. Sources: OpenAI's "Unrolling the Codex Agent Loop" blog, learn.chatgpt.com docs, llms-technical-reviews.com Codex analysis, the-codex-book-public, Cursor engineering blogs, Claude Code Agent SDK docs, Anthropic sandboxing research, and our own codebase (packages/agent-core, agent-service, agent-models).

---

## 1. Executive Summary

Codex is the most architecturally disciplined coding agent harness in the market. Its advantage is not any single feature — it is the **consistency of a small set of design principles applied everywhere**:

1. **Stateless turns.** Every turn resends the full input list. No server-side conversation state. This enables prompt caching, Zero Data Retention, and crash recovery from a single append-only log.
2. **Minimal tool surface.** The model reads code through a shell, not through a dozen specialized tools. Fewer tools = smaller prompt, fewer schema errors, more model autonomy.
3. **Platform-native sandboxing as a first-class concern.** Seatbelt, bubblewrap+seccomp, Windows restricted-token — not an afterthought.
4. **Progressive disclosure everywhere.** Skills show name+description only; full instructions load on demand. Config layers merge predictably. The prompt is built from typed fragments with explicit placement.
5. **One binary, one protocol.** 175 Rust crates compile to one binary. The app-server speaks JSON-RPC. The TUI does not depend on the core crate — it talks to the server.

Our harness shares principles 1, 2 (partially), 4, and 5 (in TypeScript). Where we diverge most is **sandboxing** (we have none — we gate commands in the loop) and **tool surface** (we have 14+ specialized tools vs Codex's shell-centric approach). Our context engineering is arguably **more sophisticated** than Codex's in the in-run residency pass, but Codex's remote compaction v2 (opaque encrypted compaction items) is a capability we lack.

---

## 2. Architectural Comparison Matrix

| Dimension | Codex | Our Harness | Cursor | Claude Code |
|---|---|---|---|---|
| **Language** | Rust (175 crates) | TypeScript (Nx monorepo) | TS/Python (proprietary) | TypeScript (open SDK) |
| **Loop** | `run_turn()` single loop, batch tools per turn | `runLoop` state machine, batch tools per turn | Single loop, dynamic context | Single loop, auto-compact |
| **Model API** | Responses API only (stateless, no `previous_response_id`) | OpenAI-compatible (configurable) | Proprietary | Anthropic API |
| **Statelessness** | Full — resends input each turn, ZDR-compatible | Partial — ledger is truth, assembleContext is pure/deterministic | N/A (proprietary) | Partial — compaction boundary messages |
| **Context layers** | WorldState fragments (Prefix/Standalone/Mergeable) | assembleContext: system→skills→memory→rules→plan→brief→situation→tail | Minimal static + agent-fetched dynamic | CLAUDE.md hierarchy + auto memory |
| **Compaction** | Inline (model summary) + Remote v2 (encrypted compaction item) | Between-run (deterministic extractive) + In-run hard-cap (model summary) | Summarization at model switch | Auto-compact with PreCompact hooks |
| **Eviction** | Token-threshold triggered | Multi-reason: superseded/cited/budget/ephemeral + recall by sha256 | Treats outputs as files, reads on demand | Summarize older, keep recent |
| **Recall** | Not documented as a tool | `recall` tool reads evicted content by sha256 | File-based (outputs as files) | ToolSearch for on-demand tools |
| **Tools** | 6 core (shell, apply_patch, update_plan, view_image, MCP, multi-agent) | 14+ (load_skill, recall, record_finding, web_search, web_fetch, browser, glob, grep, read_file, edit_file, run_terminal, diff, delegate, offer_choice) | Agent-fetched (treats everything as files) | Read, Edit, Write, Bash, WebSearch, WebFetch, ToolSearch, Agent, Skill |
| **Edit mechanism** | `apply_patch` custom grammar (streaming parser) | `edit_file` unique-span replacement | Proprietary | Edit (search/replace) |
| **Sandboxing** | Platform-native: Seatbelt/bubblewrap+seccomp/Windows restricted-token | None (loop-level command gating + approval) | Seatbelt/Landlock+seccomp/WSL2 + Firecracker cloud | bubblewrap/seatbelt + network proxy |
| **Skills** | SKILL.md, progressive disclosure, 2% context budget, universal plugin dir | SKILL.md, progressive disclosure, name+desc only in prompt, 4-root precedence | Agent Skills (open standard) | Project skills + ToolSearch |
| **Memory** | `memories` extension crate (details not fully public) | Deterministic gate: apply/reject/stage, USER.md + MEMORY.md, no disk/model in gate | create_memory (Windsurf) | CLAUDE.md hierarchy + MEMORY.md auto |
| **Sub-agents** | spawn_agent/send_message/wait_agent (multi-agent tools) | delegate (explore/review/advisor), max 4 parallel, child tokens count to parent | Subagents with fresh context for model switching | Agent tool (Explore, Plan, general-purpose) |
| **Persistence** | RolloutRecorder appends every item/event to thread log | Ledger: append-only envelopes with sha256 blob offload | N/A | N/A |
| **Protocol** | JSON-RPC (194 methods, 89 notifications) | HTTP + SSE (agent-http adapter) | N/A | Agent SDK (programmatic) |
| **Config** | Layered TOML: CLI > project > profile > user > cloud > system > defaults | loadConfig(env) + mode system (HOME/WORKSPACE) | N/A | CLAUDE.md hierarchy + settings |
| **Hooks** | PreToolUse, PostToolUse, PreCompact, PostCompact, Stop, etc. | Gates as code (admit, memory gate, posture) | N/A | Hooks intercept/modify/block tool calls |
| **Approval** | on-request/granular/never + exec policy rules + Guardian | Ask/Plan/Agent posture + command approval | N/A | Manual/auto/bypass + allowed_tools lists |

---

## 3. Why Codex Is Better: The Five Disciplines

### 3.1 Stateless Turns (The Foundation)

Codex never uses `previous_response_id`. Every turn resends the full input list to the Responses API. This is not a limitation — it is a deliberate architectural choice for three reasons:

- **Prompt caching.** The input prefix is byte-stable across turns, so the provider caches it. Cache misses only happen when tools, model, sandbox, approval, or cwd change mid-conversation. Config changes are handled by appending new messages, never mutating earlier ones.
- **Zero Data Retention (ZDR).** No server-side conversation state means the provider stores nothing between calls. This is a compliance requirement for enterprise.
- **Crash recovery.** The rollout log is the complete conversation. Restart = replay the log.

**Our harness** achieves a similar property differently: `assembleContext` is a pure function where the same envelopes + memory + snapshot produce the same messages. The ledger is append-only. But we are not fully stateless — the host (agent-service) holds run state, and the loop maintains `RunState` (budget, counters, guards) across iterations within a run. Between runs, we reconstruct from the ledger, which is equivalent in effect.

**Gap:** None in principle. Our design is stateless between runs; Codex is stateless between turns. The difference is that Codex can recover mid-run from the rollout log, while our mid-run state lives in memory. If we wanted mid-run crash recovery, we would need to persist `RunState` to the ledger or a checkpoint.

### 3.2 Minimal Tool Surface

Codex has **6 core tools**: `exec_command` (PTY-backed shell), `write_stdin`, `apply_patch`, `update_plan`, `view_image`, and MCP tools. There is **no dedicated read/grep/list tool**. The model reads the repository through the shell (`cat`, `grep`, `ls`, `find`).

This is counterintuitive but deliberate:

- **Smaller prompt.** Each tool definition costs tokens in the system prompt. 6 tools vs 14+ saves thousands of tokens per turn.
- **Fewer schema errors.** The model generates fewer distinct function-call shapes.
- **More model autonomy.** The model chooses how to inspect code (which shell commands to run) rather than being constrained to a fixed tool API.
- **The shell is already the most powerful code-reading tool.** `grep -r`, `find`, `awk`, `sed` — the model already knows these.

**Our harness** has 14+ specialized tools: `glob`, `grep`, `read_file`, `edit_file`, `run_terminal`, `diff`, `web_search`, `web_fetch`, `browser`, `recall`, `record_finding`, `load_skill`, `offer_choice`, `delegate`. Each has rich traits (effect, residency, stage, availability, admit gate, classify).

**The trade-off:** Our specialized tools give us **deterministic residency management**. `read_file` declares `file(args)` and `lineRange` traits, so the residency pass knows which file lines it read and can evict superseded copies. `grep` results can be deduped. `edit_file` invalidates cached reads of the same file. This is impossible with a raw shell — the residency pass cannot parse arbitrary shell output to know what files were touched. Codex accepts this trade-off: simpler tools, less residency intelligence, more reliance on compaction.

**Gap:** This is a genuine architectural fork, not a deficiency. Our approach trades prompt size for context-management precision. Codex trades context-management precision for prompt size and model autonomy. The question is which matters more for coding quality.

### 3.3 Platform-Native Sandboxing

This is Codex's largest structural advantage over our harness.

Codex sandboxes at the OS level:
- **macOS:** Seatbelt framework with `.sbpl` policy files. Filesystem write restricted to project dir. Network blocked by default.
- **Linux:** bubblewrap (`bwrap`) for filesystem isolation + seccomp for syscall filtering + `no_new_privs`. Landlock as legacy fallback.
- **Windows:** Restricted-token sandbox. Two local users (offline = firewall-blocked, online = not). `CreateProcessAsUserW` with a write-restricted token and SID list `[Everyone, Logon, Synthetic]`. Windows Firewall blocks outbound for the offline user.

Tools declare `SandboxablePreference`: `Auto`, `Require`, or `Forbid`. The sandbox manager (`get_platform_sandbox`) picks the right backend per OS.

**Our harness** has **no OS-level sandboxing**. We gate commands in the loop: a command that reaches outside the folder or off the computer asks the user first. `run_terminal` strips the server's secrets from the environment. This is application-level gating, not OS-level isolation.

**The difference:** If a prompt-injected model runs `rm -rf /` in our harness, the only thing stopping it is the loop's command classifier and the user's approval. In Codex, the sandbox physically prevents it — the process cannot write outside the project directory regardless of what command runs. This is the difference between a guardrail and a wall.

**Gap:** Major. This is the single most important thing to adopt from Codex. See §5.3.

### 3.4 Progressive Disclosure (Skills)

Codex and our harness share this principle, implemented similarly:

**Codex:** Skills are directories with `SKILL.md`. The initial prompt shows only name + description + path, capped at 2% of the context window (or 8000 chars, configurable up to 10000 via `skills.max_context_tokens`). Full `SKILL.md` loads on selection — explicit (`$` or `/skills`) or implicit (description matching). Scanned from `.agents/skills` (cwd → repo root), `$HOME/.agents/skills`, `/etc/codex/skills`, and bundled system skills.

**Our harness:** Skills are `Agent Skills` folders with `SKILL.md`. The prompt holds only names and descriptions. The model loads a skill when it needs it. Four-root precedence: built-in → `~/.agents/skills` → `$AGENT_HOME/skills` → `<workspace>/.agents/skills` (later wins, workspace only adds). Catalog cached per root set (LRU 16), frozen per run. `load_skill` loads the full body (enters transcript once, stays, residency `never`) or one jailed file (pages at 20k chars). Second load of a shown skill returns a pointer.

**Gap:** Minimal. Our skills system is at parity with Codex's. Our 4-root precedence with "workspace only adds" is arguably more principled than Codex's cwd→root scan. One thing Codex has that we don't: **plugins** — a universal plugin directory that bundles multiple skills + MCP server connections + MCP config + presentation assets, shared between ChatGPT and Codex.

### 3.5 One Binary, One Protocol

Codex compiles 175 Rust crates into one binary. The binary dispatches by arg0: `codex-linux-sandbox`, `apply_patch`, helpers. The app-server speaks JSON-RPC (194 client methods, 89 server notifications, 8 server-to-client requests for human approval). The TUI does not depend on the core crate — it talks to the server over WebSocket/UDS. Three placements: in-process (`codex exec`), local daemon (TUI default), remote.

**Our harness** is one app (`apps/agent`) on one port (3333), built from libraries: `agent-models` → `agent-core` → `agent-service` → `agent-http` → `apps/agent`. The HTTP adapter speaks REST + SSE. `apps/web` is the chat UI. Lint enforces the direction of the arrows.

**Gap:** Structural similarity. Both are layered architectures with one deployable. The difference is transport: Codex uses JSON-RPC (bidirectional, supports server-to-client approval requests); we use HTTP + SSE (unidirectional push). JSON-RPC is better for the approval flow — the server can request approval as a first-class RPC call rather than an SSE event the client interprets. But our HTTP+SSE is simpler and works through proxies.

---

## 4. Context Engineering: Deep Comparison

### 4.1 Codex's WorldState

Codex builds the prompt from a layered `WorldState` system (`core/src/context/world_state/mod.rs`). Fragments are typed and placed:

- **Prefix:** base instructions, model instructions — always at the start, byte-stable for caching.
- **Standalone:** AGENTS.md, environment context — placed as distinct items.
- **Mergeable:** plugin/skill instructions, permission profiles — merged into the appropriate layer.

Token status is tracked via `ContextWindowTokenStatus` in `core/src/session/context_window.rs`. When tokens exceed `auto_compact_limit`, compaction triggers.

### 4.2 Our assembleContext

Our `assembleContext` is a pure assembler. Same envelopes + memory + snapshot → same messages. Layers, in order:

1. System prompt
2. Skills catalog (name + description only)
3. Memory (USER.md / MEMORY.md)
4. Rules (AGENTS.md / PROJECT.md)
5. Plan
6. Brief (snapshot summary + carried record + restored files + references)
7. Last-run note
8. Situation card
9. Tail history (recent turns)
10. Current turn

Per-send context (plan/lastRun/situation) rides in the user turn when `flags.promptTiers` is on, keeping the system prompt byte-stable for caching.

### 4.3 Compaction Strategies

| | Codex | Our Harness |
|---|---|---|
| **Between-run** | Not explicitly documented (rollout log replay) | `planCompaction` (no LLM) folds last seq into snapshot when `needsCompaction`; `buildExtractiveSnapshot` deterministic recap; `foldedTranscript` stores full text as blob so `recall` restores |
| **In-run** | Inline auto-compact (model summarizes with `SUMMARIZATION_PROMPT`) or Remote v2 (`/responses/compact` returns `type=compaction` item with opaque `encrypted_content` preserving latent understanding) | `enforceHardCap` at 90% window: one tools-off model call summarizes removable steps (sectioned summary folding prior recap), extractive recap fallback; `enforceWindow` before model call: working-set pass, largest results become cards |
| **Eviction** | Token-threshold triggered | Multi-reason: `superseded` (later read covers same lines), `cited` (finding cites file), `budget` (past high mark), `ephemeral` (re-read past budget). Never removed: edited files, newest results, residency `never` tools, sub-agent reports |
| **Recall** | Not documented as a tool | `recall` reads evicted content by sha256 (cards, sub-agent reports, blobs), 8000 chars/call with offset paging |

**Key difference:** Codex's Remote Compaction v2 is a capability we lack. The provider returns an opaque encrypted compaction item that preserves the model's "latent understanding" of the conversation — the model can reason about compacted history without seeing the raw text. This is only possible because Codex uses the Responses API exclusively and the provider supports it. We cannot replicate this without provider support.

**Our advantage:** Our in-run residency pass is more granular. We track per-tool-result traits (file, lineRange, residency, repeatKey) and evict with semantic awareness — a later `read_file` of the same lines supersedes an earlier one, an `edit_file` invalidates cached reads, a `run_terminal` clears all dedupe. Codex's compaction is coarser: it summarizes when tokens exceed a threshold, without per-result semantic tracking. Our `recall` tool means eviction is reversible — the model can pull back any evicted content by its sha256. Codex does not document an equivalent.

---

## 5. First-Principles Rebuild: Following Codex Bit by Bit

If we rebuilt our harness from first principles following Codex's architecture, here is what would change and what would stay. I evaluate each Codex principle against our current design.

### 5.1 Adopt: Stateless Turn Protocol

**What Codex does:** Resends full input list each turn. No `previous_response_id`. Relies on prompt caching.

**What we would change:** We already achieve this between runs (ledger → assembleContext is pure). To match Codex's mid-run statelessness, we would persist `RunState` (budget counters, guards) to the ledger after each turn, so a crashed run can resume from the last completed turn. Currently `RunState` lives in memory only.

**Effort:** Medium. Add a `run_state` record type to the ledger. Write it after each turn boundary. On restart, read the last `run_state` and resume.

**Impact:** Crash recovery for long Workspace runs (up to 2 hours). Currently a crash loses the entire run.

### 5.2 Consider: Reduce Tool Surface

**What Codex does:** 6 tools. No read/grep/list — the model uses the shell.

**What we would change:** This is a genuine fork, not an obvious adoption. Our specialized tools enable semantic residency management that Codex cannot do. Removing `glob`, `grep`, `read_file` and routing everything through `run_terminal` would:
- Shrink the prompt by ~2000-4000 tokens (tool definitions).
- Lose per-result file/lineRange tracking → lose superseded-copy eviction.
- Lose read-dedupe (identical reads answered with a pointer).
- Lose the RereadBudget (5 files, 1/10 window) that prevents the model from re-reading the same files.

**Recommendation:** Do not adopt. Our specialized tools are a net win for context management. The prompt savings from fewer tools are smaller than the context savings from intelligent eviction. Codex's minimal-tool approach works because Codex relies on compaction, not eviction. Our eviction-first approach is more token-efficient for long runs.

**What we should adopt:** Codex's `apply_patch` streaming parser. Our `edit_file` uses unique-span replacement, which requires the model to quote the exact old text. Codex's patch grammar (`*** Begin Patch`, `@@` context lines, `+/-/space`) lets the model express edits more compactly and lets the UI show diffs while the model writes. This is an incremental improvement, not a rewrite.

### 5.3 Adopt: Platform-Native Sandboxing (Critical)

**What Codex does:** OS-level sandbox on all three platforms. Tools declare sandbox preference. The sandbox physically prevents writes outside the project dir and blocks network by default.

**What we would change:** This is the largest gap. Currently we gate commands in the loop (command classifier + user approval). We should add an OS-level sandbox layer underneath:

- **macOS:** Seatbelt (`sandbox-exec` with generated `.sbpl` policy). Restrict writes to workspace dir. Block network unless explicitly allowed.
- **Linux:** bubblewrap (`bwrap`) for filesystem isolation + seccomp for syscall filtering. `--ro-bind` for system dirs, `--bind` for workspace dir.
- **Windows:** Restricted token via `CreateRestrictedToken`. This is the hardest platform — Codex's approach (two local users, firewall rules, DPAPI-encrypted creds) is complex.

**Effort:** High. This is a new subsystem. Start with macOS (Seatbelt is the simplest), then Linux (bubblewrap), then Windows (defer or use WSL).

**Impact:** Defense in depth. If the loop's command classifier fails (prompt injection, novel command pattern), the sandbox still prevents damage. This is the difference between a guardrail and a wall.

**How it fits our architecture:** Add a `sandbox` module to `agent-core` (or a new `agent-sandbox` package). `run_terminal`'s execute function wraps the command in the sandbox. The sandbox config comes from mode + posture: Ask/Plan = read-only sandbox, Agent = workspace-write sandbox. This maps cleanly to our existing posture system.

### 5.4 Adopt: Exec Policy Rules Files

**What Codex does:** `*.rules` files (with `default.rules`) loaded from project/user/system. `codex_execpolicy` evaluates commands against allow/deny patterns. `AskForApproval`: on-request (default), granular (per-category), never. A dangerous-command classifier catches `rm -rf`. The Guardian subsystem can model-review actions before approval.

**What we would change:** Our command gating is in the loop (`admission.ts` — repeat detection, posture enforcement, tool-call limits, research gate). We do not have user-editable rules files. Adopting Codex's rules-file approach would let users define per-project command policies without editing code.

**Effort:** Medium. Define a rules file format (TOML or YAML). Load from `<workspace>/.agents/rules.toml`, `~/.agents/rules.toml`, built-in defaults. Evaluate in `admission.ts` before the existing gates.

**Impact:** User-configurable safety. Especially valuable for teams sharing a monorepo — the repo can ship `.agents/rules.toml` that blocks dangerous commands.

### 5.5 Adopt: Hooks System

**What Codex does:** Hooks configured in `config.toml` or `hooks.json` as commands/MCP calls: `PreToolUse`, `PostToolUse`, `PreCompact`, `PostCompact`, `Stop`, `UserPromptSubmit`, `SubagentStart/Stop`, `Interrupt`, `SessionStart/End`, `PermissionRequest`.

**What we would change:** Our gates are code (`admit`, `memory gate`, `posture`), not user-configurable. Adding a hooks system would let users run custom checks (lint, test, security scan) at defined points without modifying the harness.

**Effort:** Medium. Define hook points in the loop. Load hook config from a file. Execute hooks as shell commands or MCP calls. Block/allow/modify based on hook output.

**Impact:** Extensibility without code changes. This is how Codex supports enterprise compliance (pre-commit hooks, audit logging) without custom builds.

### 5.6 Consider: Remote Compaction v2

**What Codex does:** The provider's `/responses/compact` endpoint returns a `type=compaction` item with opaque `encrypted_content` that preserves the model's latent understanding. The model can reason about compacted history without seeing raw text.

**What we would change:** This requires provider support. If our model provider (Ollama, or whatever we configure) supports a compaction endpoint, we could add it as a compaction strategy alongside our existing extractive + model-summary approaches.

**Effort:** Low if provider supports it (add a strategy to `compact-snapshot.ts`). High if we need to implement it ourselves (we cannot — the encrypted content is provider-side).

**Impact:** Better compaction quality. The model retains understanding of compacted history rather than losing it to a summary. But our `recall` tool already provides a different path to the same goal — the model can pull back specific evicted content rather than relying on a compressed understanding.

**Recommendation:** Monitor for provider support. Do not build it ourselves.

### 5.7 Keep As-Is: What We Already Do Better

- **In-run residency management.** Our multi-reason eviction (superseded/cited/budget/ephemeral) with per-tool-result traits is more granular than Codex's threshold-based compaction. Our `recall` tool makes eviction reversible. Keep this.
- **Memory gate.** Our deterministic gate (apply/reject/stage, no disk/model) is principled. Codex's `memories` extension is less documented. Keep this.
- **Skills precedence.** Our 4-root precedence with "workspace only adds names, never replaces" is cleaner than Codex's cwd→root scan. Keep this.
- **Ledger with blob offload.** Our `LedgerEnvelope` with `contentBlob` (sha256 offload) and `foldedTranscript` (full text as blob for recall) is a strong persistence model. Codex's `RolloutRecorder` is similar. Keep this.
- **Mode system.** Our HOME/WORKSPACE modes with per-mode budgets (steps, tool calls, prompt tokens, time) and the browser limit escalation are well-designed. Keep this.
- **Sub-agent token accounting.** Our `SubagentParent` (child tokens count to parent, shared capacity gate, child findings merge into parent task record) is explicit and correct. Keep this.

---

## 6. Architectural Benchmark Scorecard

Scoring each dimension 1-5 for both harnesses, with justification.

| Dimension | Codex | Ours | Winner | Notes |
|---|---|---|---|---|
| **Loop design** | 5 | 5 | Tie | Both batch tools per turn, both have phase-split loops, both emit events + traces |
| **Statelessness** | 5 | 4 | Codex | Codex is stateless per-turn (ZDR); we are stateless per-run. Mid-run crash recovery is the gap |
| **Context layers** | 4 | 5 | Ours | Our 10-layer assembleContext with promptTiers is more structured than Codex's WorldState fragments |
| **Compaction** | 5 | 4 | Codex | Remote v2 compaction with encrypted latent understanding is a capability we lack |
| **Eviction** | 3 | 5 | Ours | Our multi-reason semantic eviction with per-tool traits is far more granular |
| **Recall** | 2 | 5 | Ours | Our `recall` tool (sha256-indexed, 8000 chars, offset paging) makes eviction reversible. Codex has no documented equivalent |
| **Tool design** | 4 | 4 | Tie | Different philosophies. Codex: minimal + shell. Ours: specialized + semantic. Both valid |
| **Edit mechanism** | 5 | 3 | Codex | `apply_patch` streaming parser + custom grammar is more robust than unique-span replacement |
| **Sandboxing** | 5 | 1 | Codex | OS-native on all platforms vs none. This is our largest gap |
| **Exec policy** | 5 | 3 | Codex | User-editable rules files + Guardian model-review vs loop-level gating only |
| **Skills** | 4 | 5 | Ours | At parity on progressive disclosure. Our 4-root precedence is cleaner. Codex has plugins (bundles) we lack |
| **Memory** | 3 | 5 | Ours | Our deterministic gate with apply/reject/stage is more principled than Codex's undocumented memories extension |
| **Sub-agents** | 4 | 5 | Ours | Our delegate with profiles (explore/review/advisor), max 4 parallel, token accounting, finding merge is more structured |
| **Persistence** | 5 | 5 | Tie | Both append-only with sha256 offload. Codex: RolloutRecorder. Ours: LedgerEnvelope |
| **Protocol** | 5 | 3 | Codex | JSON-RPC with server-to-client approval requests is richer than HTTP+SSE |
| **Config** | 5 | 4 | Codex | Layered TOML with 7 precedence levels + profiles vs our loadConfig + mode system |
| **Hooks** | 5 | 2 | Codex | 11 hook points configurable as commands/MCP vs code-only gates |
| **Approval** | 5 | 4 | Codex | on-request/granular/never + Guardian vs Ask/Plan/Agent posture. Codex's granular per-category is more flexible |
| **Multi-platform** | 5 | 3 | Codex | Native sandbox on all 3 platforms. We support all 3 but without sandbox |
| **Determinism** | 4 | 5 | Ours | "Everything except the model is deterministic" is our stated principle. Our gates are code, not prompt text |
| **Eval/Traces** | 4 | 5 | Ours | Our trace system (per-run traces, eval tools read traces, never run a second loop) is purpose-built |

**Overall: Codex 84 / Ours 82**

The scores are close. Codex wins on infrastructure (sandboxing, protocol, config, hooks, exec policy). We win on context intelligence (eviction, recall, memory gate, context layers) and determinism. The overall picture: **Codex is a better-engineered system; we are a smarter-context system.**

---

## 7. Prioritized Adoption Roadmap

Ranked by impact/effort ratio.

### P0: Platform-Native Sandboxing (Impact: Critical, Effort: High)
Start with macOS Seatbelt. Add a `sandbox` module to `agent-core`. Wrap `run_terminal` execution. Map to existing posture system (Ask/Plan = read-only, Agent = workspace-write). Then Linux bubblewrap. Defer Windows.

### P1: Exec Policy Rules Files (Impact: High, Effort: Medium)
Define a rules file format. Load from workspace/user/system. Evaluate in `admission.ts`. This gives users configurable safety without code changes and complements the sandbox.

### P2: Hooks System (Impact: High, Effort: Medium)
Define hook points in the loop (PreToolUse, PostToolUse, PreCompact, Stop). Load hook config from a file. Execute as shell commands. Block/allow/modify based on output. This is the extensibility path for enterprise.

### P3: Mid-Run State Persistence (Impact: Medium, Effort: Medium)
Persist `RunState` to the ledger after each turn. On restart, resume from the last completed turn. This closes the statelessness gap for long Workspace runs.

### P4: apply_patch-Style Edit Grammar (Impact: Medium, Effort: Medium)
Add a patch-grammar edit mode alongside `edit_file`. The streaming parser lets the UI show diffs while the model writes. The `@@` context-line approach is more robust than quoting exact old text for large edits.

### P5: JSON-RPC Protocol (Impact: Medium, Effort: High)
Replace HTTP+SSE with JSON-RPC for richer server-to-client communication (approval as first-class RPC, not SSE event). This is a large change with diminishing returns unless we need the approval flow to be more interactive.

### P6: Plugin Bundles (Impact: Low, Effort: Medium)
Extend skills to support plugin bundles (multiple skills + MCP config + presentation assets). This aligns us with the Agent Skills ecosystem and Codex's universal plugin directory.

---

## 8. Competitive Landscape Summary

### Cursor
**Philosophy:** Dynamic context discovery. Treats everything (tool outputs, chat history, terminal sessions, MCP tool descriptions) as files the agent reads on demand. Minimal static context; the agent fetches what it needs.
**Distinctive:** Subagents with fresh context for mid-chat model switching. Cloud agents in Firecracker microVMs. Classifies tool call errors to combat "context rot." Syncs MCP tool descriptions to folders (46.9% token reduction).
**vs Codex:** Cursor is more dynamic (agent fetches context); Codex is more structured (WorldState fragments). Cursor's "everything is a file" is a simpler mental model but less precise than Codex's typed fragments.
**vs Ours:** Cursor's dynamic context discovery is philosophically opposite to our structured assembleContext. Both work. Cursor has cloud agents (Firecracker); we do not.

### Claude Code
**Philosophy:** Layered memory (CLAUDE.md hierarchy + auto MEMORY.md) + automatic compaction + ToolSearch for on-demand tool loading.
**Distinctive:** CLAUDE.md hierarchy (managed/user/project/local). PreCompact hooks. Read-only tools run concurrently; state-modifying tools run sequentially. OS-level sandboxing (bubblewrap/seatbelt + network proxy), open-sourced.
**vs Codex:** Similar sandboxing approach (OS-native). Claude Code's memory is more documented (CLAUDE.md hierarchy). Codex's WorldState is more structured than CLAUDE.md. Both use compaction.
**vs Ours:** Claude Code's CLAUDE.md hierarchy is similar to our AGENTS.md + USER.md + MEMORY.md. Claude Code has OS-level sandboxing; we do not. Claude Code's ToolSearch (on-demand tool loading) is similar to our progressive skill disclosure but applied to tools, not just skills.

### Windsurf Cascade
**Philosophy:** Dual-layer (Planning Agent + Execution Agent) under "AI Flow" paradigm. No explicit mode switching.
**Distinctive:** Planning Agent auto-constructs context via semantic search tools. `create_memory` for cross-session persistence. Simultaneous Cascades for parallelism. Split `write_to_file` (create-only) / `replace_file_content` (edit-only) as safety design. `browser_preview` / `deploy_web_app` close the verify loop in-IDE.
**vs Codex:** Windsurf's dual-agent (planner + executor) is a different architecture from Codex's single loop. Windsurf is more opinionated about task decomposition; Codex lets the model decide.
**vs Ours:** Our Ask/Plan/Agent posture system is a lighter version of Windsurf's planner/executor split. Windsurf's `create_memory` is less principled than our deterministic memory gate. Windsurf's split write tools (create vs edit) is a safety pattern we could consider.

---

## 9. Conclusion

Codex's superiority comes from **infrastructure discipline**, not from smarter context engineering. Our harness matches or exceeds Codex on context management (eviction, recall, memory gate, context layers, determinism). Where Codex dominates is the infrastructure layer that surrounds the context: OS-native sandboxing, user-editable exec policy, a hooks system, a richer protocol, and layered config.

The adoption roadmap is clear: **sandboxing first** (P0), then **exec policy rules** (P1) and **hooks** (P2). These three close 80% of the gap with medium-to-high effort. The remaining items (mid-run persistence, apply_patch grammar, JSON-RPC, plugin bundles) are refinements.

Our harness should not copy Codex's minimal-tool philosophy. Our specialized tools enable semantic eviction and recall, which are our genuine advantages. The right move is to keep our context intelligence and adopt Codex's infrastructure discipline.
