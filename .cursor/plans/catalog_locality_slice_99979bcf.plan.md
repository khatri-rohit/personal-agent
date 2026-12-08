---
name: Catalog locality slice
overview: 'Finish the architecture work the Tool bind deferred: one file per workspace Tool, Skill catalog separate from the load_skill Tool, and one file per builtin sub-agent profile. Behavior, goldens, packages, and the loop stay as they are.'
todos:
  - id: split-workspace-tools
    content: Split workspace/tools.ts into limits.ts, fs.ts, and one file per Tool; registry lists named tools; delete WORKSPACE_TOOLS barrel
    status: completed
  - id: split-skills-catalog
    content: Split skills.ts into catalog.ts vs load-skill.ts; keep public agent-core exports; update internal imports
    status: completed
  - id: split-builtin-profiles
    content: One file each for explore/review/advisor; profiles.ts keeps user-agent loading and listSubagentProfiles
    status: completed
  - id: verify-catalog-locality
    content: nx test agent-core, agent-http contract, local-run contract, lint — no vitest -u unless protocol-proven
    status: completed
isProject: false
---

# Finish catalog locality (slice 2)

The last session bound the **Tool** module: [`Tool.availability`](packages/agent-core/src/lib/tools/types.ts) and `traits` live on each Tool; [`createRunToolset`](packages/agent-core/src/lib/tools/registry.ts) is the seam; [`ModeConfig`](packages/agent-models/src/lib/mode.ts) is only name / model / temperature / limits. Skills stay disk packs. No MCP. Goldens stay as the protocol pin.

That slice stopped at **registration**. Adding a workspace tool is still “edit the 1261-line god-file.” A Skill catalog change still lives in the same file as `load_skill`. Builtin sub-agents are still one array in [`profiles.ts`](packages/agent-core/src/lib/subagent/profiles.ts). Those were explicitly deferred. This slice finishes that locality. It does **not** start Run, Residency, or Loop.

```mermaid
flowchart LR
  subgraph catalogs [Three catalogs stay three]
    Tool[Tool code]
    Skill[Skill SKILL.md]
    Profile[Sub-agent profile]
  end
  Loop[runLoop]
  Load[load_skill Tool]
  Delegate[delegate Tool]
  Tool --> Loop
  Skill --> Load
  Load --> Loop
  Profile --> Delegate
  Delegate --> Loop
```

## Locked decisions (same as last session)

- Tool, Skill, Sub-agent stay three catalogs. Do not merge.
- No MCP. No plugin loader. Do not grow [`registerToolProvider`](packages/agent-core/src/lib/tools/registry.ts).
- Goldens stay. Do not delete them. Do not `vitest -u` unless a prompt hash is the only delta and protocol fields are unchanged.
- Child profiles keep `tools: string[]` (wanted ∩ parent registry − [`CHILD_STRIPPED_TOOLS`](packages/agent-core/src/lib/subagent/types.ts)). That is a **subset of the parent’s already-bound Tools**, not a second membership table. Do not encode it as `Tool.availability`.
- Ask posture still uses [`ASK_STRIPPED_TOOLS`](packages/agent-models/src/lib/run.ts) (`edit_file` / `run_terminal`). That is posture policy, not registration. Leave it.
- Package tiers, loop files, residency, `start-run.ts`, and prompt assembly are out of this slice.

## What we change

### 1. One file per workspace Tool

Split [`packages/agent-core/src/lib/tools/workspace/tools.ts`](packages/agent-core/src/lib/tools/workspace/tools.ts) (~1261 lines, six Tools + helpers).

Keep shared modules:

- [`path.ts`](packages/agent-core/src/lib/tools/workspace/path.ts) — jail / glob match (already)
- [`command-policy.ts`](packages/agent-core/src/lib/tools/workspace/command-policy.ts) — terminal policy (already)
- **New `limits.ts`** — the `WORKSPACE_*` aliases currently at the top of `tools.ts` (and `WORKSPACE_READ_MIN_LINES` next to `read_file`). [`limits-consistency.test.ts`](packages/agent-core/src/lib/limits-consistency.test.ts) imports from here.
- **New `fs.ts`** — `walkFiles`, `listWorkspaceFiles`, `gitListedFiles`, `workspaceRootReal`, `readTextCapped`, `truncated`, `SKIP_DIRS` (today ~L64–316)

One Tool file each (move the existing objects, no behavior edit):

- `glob.ts`, `grep.ts`, `read_file.ts`, `edit_file.ts` (owns `formatEditReport` / `replaceOnce` — only edit uses them), `run_terminal.ts`, `diff.ts`

[`registry.ts`](packages/agent-core/src/lib/tools/registry.ts) lists those six by name. **Delete `WORKSPACE_TOOLS`.** Tests import named Tools (`globTool`, …) instead of the barrel.

[`assemble-context.ts`](packages/agent-core/src/lib/context/assemble-context.ts) currently imports `liveResultCapChars` from `workspace/tools`. Import it from `@agent/agent-models` (already the source). Delete `tools.ts`.

Preserve builtin provider **order**: `load_skill`, `offer_choice`, `recall`, `record_finding`, web, then glob → grep → read_file → edit_file → run_terminal → diff.

Leave [`web/tools.ts`](packages/agent-core/src/lib/tools/web/tools.ts) as-is (two Tools, already a real module).

### 2. Skill catalog vs `load_skill`

Split [`packages/agent-core/src/lib/tools/skills.ts`](packages/agent-core/src/lib/tools/skills.ts) (~815 lines).

- **New `skills/catalog.ts`** — roots, scan, `configureSkillRoots`, `getSkill`, `listSkills`, `formatSkillsCatalog`, `runWithSkillRoots`, parse/read helpers (today ~L1–750)
- **New `skills/load-skill.ts`** — the `load_skill` Tool only (today ~L752–815)

Update internal imports (`registry.ts`, `turn-tools.ts`, `assemble-context.ts`, `profiles.ts`, `runner.ts`, `prompt.ts`, `run-manager.ts`). Keep the same public names from [`packages/agent-core/src/index.ts`](packages/agent-core/src/index.ts). Delete the mixed `skills.ts`. No new Skill execute path around the loop.

### 3. One file per builtin sub-agent profile

Split [`BUILTIN_PROFILES`](packages/agent-core/src/lib/subagent/profiles.ts) (L29–103) into:

- `subagent/profiles/explore.ts`
- `subagent/profiles/review.ts`
- `subagent/profiles/advisor.ts`

[`profiles.ts`](packages/agent-core/src/lib/subagent/profiles.ts) keeps user-agent loading (`$AGENT_HOME/agents/*.md`) and `listSubagentProfiles` / `getSubagentProfile`. It concatenates the three builtins with user profiles.

Do **not** rewrite [`runner.ts`](packages/agent-core/src/lib/subagent/runner.ts) (867 lines). Child toolset stays `createToolRegistry(listTools() + report, wanted ∩ parent − CHILD_STRIPPED, parent.posture)`.

## Out of this slice (later program)

These were the other Strong / Worth-exploring candidates from the architecture review. Do not mix them in:

- **Run** — fold [`start-run.ts`](packages/agent-service/src/lib/runs/start-run.ts) (~602) behind phases; [`prepareRun`](packages/agent-service/src/lib/runs/run-context.ts) is already the core seam
- **Residency** — one eviction policy facade over [`residency.ts`](packages/agent-core/src/lib/context/residency.ts) + [`reshape-cost.ts`](packages/agent-core/src/lib/context/reshape-cost.ts) + [`residency-pass.ts`](packages/agent-core/src/lib/loop/residency-pass.ts)
- **Loop** — `TurnView` for [`turn-tools.ts`](packages/agent-core/src/lib/loop/turn-tools.ts) (~746); high golden risk
- **Prompt** — [`system-prompt.ts`](packages/agent-core/src/lib/prompts/system-prompt.ts) as composer only; `toolProtocol` still switches on names
- Slim goldens (drop prompt sha/chars), package merge, posture-as-traits

## Proof

Behavior pin: same Tool names, same schemas, same Home / Workspace / Ask / webSearch filtering, same builtin profile names and `tools[]`, same skill catalog APIs.

- `npx nx test @agent/agent-core` (workspace tools, skills, profiles, registry availability, replay)
- `npx nx test @agent/agent-http` (workspace golden — expect **no** `-u`)
- `npx nx test @agent/agent -- src/local-run.contract.test.ts`
- `npx nx lint @agent/agent-core @agent/agent-service`

No prompt-text edits, so protocol goldens should match without re-record. If a hash moves anyway, stop and prove protocol fields are unchanged before `-u`.
