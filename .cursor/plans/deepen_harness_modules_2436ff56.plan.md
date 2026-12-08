---
name: Deepen harness modules
overview: Bind the Tool module. A Tool file owns schema, guidance, traits, admit, execute, and which Modes see it. createRunToolset reads that. Mode name lists and the traits table stop being extra registration. Skills stay disk packs. No MCP.
todos:
  - id: tool-availability
    content: Add Tool.availability; createRunToolset filters by it; ModeConfig drops tool-name lists
    status: completed
  - id: traits-on-tool
    content: Move BUILTIN_TOOL_TRAITS onto each Tool; catalog lookup for offline tests
    status: completed
  - id: host-tool-fields
    content: Put availability+traits on plan/memory/session/read_thread/delegate factory returns
    status: completed
  - id: verify
    content: Registry pin of Home/Workspace names; nx test agent-core, agent-http contract, lint
    status: completed
isProject: false
---

# Bind the Tool module

A Tool is callable work. Membership and loop treatment live on the Tool. Mode keeps name, model, temperature, limits. Skills stay `SKILL.md` packs loaded through `load_skill`. No MCP, no plugin loader.

**Add a Tool after this:** one file (`availability` + `traits` + `execute`) and one line in the builtin provider array in [registry.ts](packages/agent-core/src/lib/tools/registry.ts).
