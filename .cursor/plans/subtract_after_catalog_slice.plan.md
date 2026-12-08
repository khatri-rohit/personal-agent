---
name: Subtract after catalog
overview: 'Slice 3 (leftover deletion after the catalog split) is done. Next session continues subtract-first extract on skills, start-run, turn-tools, and the sub-agent runner. Do not add files unless a function moves. Goldens stay.'
todos:
  - id: slice-3-leftovers
    content: Flatten listTools; delete registerToolProvider, workspace/limits.ts, WEB_SEARCH_TOOLS; CHILD_STRIPPED extends ASK_STRIPPED; drop dead Ask-strip admission
    status: completed
  - id: skill-catalog-extract
    content: Move load/prompt helpers out of skills/catalog.ts so the catalog file is scan/list only
    status: pending
  - id: one-prepare-path
    content: Collapse the double prepareRun around compactThread in start-run.ts
    status: pending
  - id: turn-tools-one-execute
    content: One executeReadyCall path; executeReadyBatch only chooses serial vs Promise.all
    status: pending
  - id: runner-one-budget-refuse
    content: One child-budget refuse site in runner.ts (allocate is currently checked twice with the same error)
    status: pending
  - id: verify-subtract
    content: nx test agent-core, agent-http contracts, local-run contract, lint — no vitest -u unless protocol-proven
    status: pending
isProject: false
---

# Subtract after catalog locality

Slice 2 split god-files into one file per Tool / Skill Tool / builtin profile. That **added files** without deleting the leftover seams. Slice 3 (this session) deleted those seams. The next session extracts remaining duplicated execute paths — still subtract-first.

## Slice 3 done (this session)

- [`listTools()`](packages/agent-core/src/lib/tools/registry.ts) is a literal array. Deleted `ToolProvider`, the providers Map, and `registerToolProvider`.
- Unexported `registerToolProvider` / `ToolProvider` / `BOTH_*` / `WORKSPACE_GLOBAL` from [`agent-core` `index.ts`](packages/agent-core/src/index.ts) (constants stay internal).
- Deleted [`workspace/limits.ts`](packages/agent-core/src/lib/tools/workspace/) alias shim. Tools and tests import `READ_WINDOW` / `GREP_WINDOW` / `TERMINAL_WINDOW` / `DIFF_MAX_CHARS` / `GLOB_MAX_RESULTS` / `WALK_MAX_FILES` / `liveResultCapChars` from `@agent/agent-models`.
- [`CHILD_STRIPPED_TOOLS`](packages/agent-core/src/lib/subagent/types.ts) is `[delegate, offer_choice, memory, plan, todo, ...ASK_STRIPPED_TOOLS]`. `RESEARCH_LIMITS` lives next to `SubagentLimits` (deleted `profiles/limits.ts`).
- `isEditSuccess` is local to `edit_file.ts`.
- Deleted the dead Ask-strip branch in [`admission.ts`](packages/agent-core/src/lib/loop/admission.ts) (unknown-tool fires first on a production `createRunToolset`; posture still strips in `createToolRegistry`).
- Docs: README adding-a-tool step 2 is `listTools()`; AGENTS.md `skills.ts` → `skills/`.

Keep: `explore.ts` / `review.ts` / `advisor.ts`. Keep goldens. No MCP.

## Original goal vs what is left

The program was: deepen catalogs so adding a tool/profile is one file, then **delete redundant lists and rewrite complex agentic-flow logic**. Tool bind subtracted Mode lists. Catalog split achieved locality but grew line count. Slice 3 deleted the plugin fiction and alias module. Remaining complexity is still in execute paths, not in extra catalogs:

| File | ~lines | Job left |
| --- | --- | --- |
| `tools/skills/catalog.ts` | ~748 | Disk scan **and** load/prompt helpers |
| `loop/turn-tools.ts` | ~880 | Two execute bodies (serial vs parallel) |
| `runs/start-run.ts` | ~602 | `prepareRun` twice around compact |
| `subagent/runner.ts` | ~959 | `allocate()` refuse duplicated |
| `prompts/system-prompt.ts` | | Ask/Plan already share `isAsk`; leftover is copy, not a second policy |
| `context/assemble-context.ts` ~1118, `residency.ts` ~1000 | | **Do not split** until they lose code |

## Next session (allowed paths)

**Allowed:** `packages/agent-core/src/lib/tools/skills/**`, `packages/agent-core/src/lib/loop/turn-tools.ts`, `packages/agent-core/src/lib/subagent/runner.ts`, `packages/agent-service/src/lib/runs/start-run.ts`, `packages/agent-service/src/lib/runs/run-context.ts` (only if prepare's return shape must shrink), tests that import moved symbols.

**Forbidden:** residency / `shapeBareResult` rewrite; loop orchestrators (`loop.ts`); goldens unless protocol fields unchanged; new plugin/MCP layer; collapsing builtin profile files.

**Proof:** `npx nx test @agent/agent-core`; `npx nx test @agent/agent-http`; local-run contract on `@agent/agent`; `npx nx run-many -t lint -p @agent/agent-core @agent/agent-service @agent/agent-models`. No `vitest -u` unless a prompt hash is the only delta and protocol fields are unchanged.

### 1. Skill catalog extract

[`catalog.ts`](packages/agent-core/src/lib/tools/skills/catalog.ts) still mixes scan with load/prompt:

- Stay in catalog: roots, listings, `getSkill`, `listSkills`, `listSkillCatalogs`, `formatSkillsCatalog`.
- Move next to [`load-skill.ts`](packages/agent-core/src/lib/tools/skills/load-skill.ts) (same file, or the callers already in assemble-context import from there): `formatSkillLoad`, `readSkillResource`, `skillLoadFromArgs`, `isSkillBody`, `skillBodyInPrompt`, `skillAlreadyLoadedNote`.

Do not add a third skills file unless two files still mix two jobs after the move. Public `agent-core` re-exports stay stable.

### 2. One prepare path

[`start-run.ts`](packages/agent-service/src/lib/runs/start-run.ts) calls `prepareRun` (L317) then, after optional `compactThread`, calls it again (L334) with the same `prepareInput`. Collapse so compact is inside prepare, or the second call is a named smaller `rebindAfterCompact`. [`estimate-context.ts`](packages/agent-service/src/lib/runs/estimate-context.ts) also calls `prepareRun` — keep one function.

### 3. One execute path in turn-tools

[`executeReadyBatch`](packages/agent-core/src/lib/loop/turn-tools.ts) (~L657): serial `for` vs `Promise.all` both `runTool` / `shapeToolResult` / settle. Keep the write/exec serial rule. One `executeReadyCall`; the batch only chooses sequential vs parallel.

### 4. One child-budget refuse

[`runner.ts`](packages/agent-core/src/lib/subagent/runner.ts) `allocate()` fails at L357 (before a thread) and again at L510 (after prompt assembly) with the same `"No run budget left for a sub-agent"` string. Keep the advisor fork size check. One refuse site.

### Optional, later

- Ask/Plan prompt: [`system-prompt.ts`](packages/agent-core/src/lib/prompts/system-prompt.ts) already uses `isAsk = posture !== 'agent'`. Further string merge changes golden prompt hashes — only if the protocol is proven unchanged.
- `assemble-context` / residency / `shapeBareResult`: subtract inside those files first; do not split them to “organize.”

## Locked (same as prior slices)

- Tool, Skill, Sub-agent stay three catalogs. No MCP. No plugin loader.
- Ask posture still strips `edit_file` / `run_terminal` by name in `applyPostureToTools` / `ASK_STRIPPED_TOOLS`.
- Child `tools: string[]` stays a subset of the parent's bound Tools minus `CHILD_STRIPPED_TOOLS`.
- Package tiers unchanged. Do not commit unless asked.
