# Architecture

How the agent works inside, and why. For the module map, the request flow and the files that matter, read [AGENTS.md](./AGENTS.md). To build and change it, read [CONTRIBUTING.md](./CONTRIBUTING.md).

## The shape

One app (`apps/agent`) runs one process on one port. It serves the HTTP API and the chat page, which are built from libraries:

```
agent-models    shared types and limits
  ← agent-core      the runtime: loop, tools, context, model calls, sub-agents
  ← agent-service   state on disk: chats, runs, memory, skills, settings
  ← agent-http      routes, access rules, the chat page's files
  ← apps/agent      the `pa` command
```

`apps/web` is the chat page. `apps/eval` is a separate viewer that measures runs. Lint enforces the direction of the arrows, and the same one-way rule between the folders inside `agent-core` ([AGENTS.md](./AGENTS.md#modules)).

## Principles

1. **The loop is a budget machine.** Each mode has limits on steps, tool calls, tokens and time.
2. **Context is a cache.** The start of the prompt stays the same, so the provider can reuse it. Old content leaves only when that pays.
3. **Gates are code, not prompt text.** Memory writes, the Ask/Plan/Agent rules and the folder limits are fixed checks.
4. **The ledger is the truth.** Each chat is one append-only file. The page can always be rebuilt from it.
5. **Everything except the model is deterministic.** The same input gives the same decision.

## Runs

- One run at a time per chat. A message sent during a run waits on the server, and starts when the run ends.
- The page follows a run over server-sent events. After a restart, it rebuilds from the ledger.
- Retry and edit **rewind** the ledger: the later rows are removed. Nothing else removes a row. A damaged line costs that line only, and a file that cannot be read is an error, never an empty chat.
- A call that can change something and was stopped while it ran is recorded as **unknown**: it may have taken effect. A stopped call that only reads is recorded as skipped.
- When a run stops early, the next one learns from the ledger which edits no check followed.
- A Workspace run is Ask, Plan or Agent. Ask and Plan cannot change files or run commands.
- Before an Agent run in a Workspace, the server takes a checkpoint of the files, so you can restore them. This needs Git. When the server itself stops during a run, the end is recorded the next time the server opens that folder's checkpoints: for a new Agent run, or to show or undo changes. The page says that it can include your own later edits.

## Tools

| Tool                                             | Where        | Purpose                                                              |
| ------------------------------------------------ | ------------ | -------------------------------------------------------------------- |
| `web_search`                                     | Both, opt-in | Search: Ollama, then Firecrawl and Tavily where turned on            |
| `web_fetch`                                      | Both         | Read a page. The full text is stored, and the model pages through it |
| `browser_*`                                      | Both, opt-in | Use the user's Chrome or Edge ([below](#the-browser))                |
| `recall`                                         | Both         | Read back something that left the prompt                             |
| `memory`, `session_search`, `read_thread`        | Both         | Remember facts, and search and read other chats                      |
| `load_skill`                                     | Both         | Load the instructions of a skill                                     |
| `plan`, `todo`, `record_finding`, `offer_choice` | Both         | Plan the work, keep findings, ask the user to choose                 |
| `glob`, `grep`, `read_file`, `diff`              | Workspace    | Read the folder                                                      |
| `edit_file`, `run_terminal`                      | Workspace    | Change files and run commands. Agent only                            |
| `delegate`                                       | Workspace    | Give a side task to a sub-agent                                      |

`run_terminal` uses Git Bash on Windows and bash elsewhere. Its commands do not get the server's secrets. A command asks first when it reaches outside the folder, leaves the computer, or does something that undo cannot bring back, such as stopping a program or deleting files Git does not track. The question says why, and an answer covers only what it shows.

Text from the web is marked as untrusted before the model sees it.

## Context and limits

- **Window.** A chat uses 260K tokens by default, or the model's full window.
- **Between runs.** When a chat gets too long for another run, older turns are replaced by a summary. The current contents of recently edited files go back in.
- **Inside a run.** Old tool results become short cards, and large ones move to disk. `recall` brings them back. Near the end of the window, the oldest steps are summarised once and the run continues.
- **Limits per run.** The run gets one note at 80% of a limit, and stops at 100%.

| Mode                           | Steps | Tool calls | Prompt tokens | Time   |
| ------------------------------ | ----: | ---------: | ------------: | ------ |
| Home                           |    40 |         80 |          400K | 15 min |
| Home, once the browser is used |    80 |        160 |          1.5M | 30 min |
| Workspace                      |   500 |      1,200 |           10M | 2 h    |

The exact rules are in `packages/agent-core/src/lib/context/` and `packages/agent-models/src/lib/mode.ts`.

## Sub-agents

A Workspace run can give side tasks to sub-agents: `explore`, `review`, `advisor`, or your own in `$AGENT_HOME/agents/<name>.md`. They can read but not write, cannot start others, and at most four run at once. They use the chat's model, and their tokens count against the main run.

## Skills

Skills are [Agent Skills](https://agentskills.io) folders with a `SKILL.md`. They are read from these places. A later one wins over an earlier one with the same name, except the last, which can only add new names:

1. The built-in skills.
2. `~/.agents/skills`, where `npx skills add <owner/repo> -g` installs.
3. `$AGENT_HOME/skills`, your own.
4. `<workspace>/.agents/skills`.

The prompt holds only names and descriptions. The model loads a skill when it needs it. `/skill` and `@chat` in a message work in the same way: they are references, and the model loads what they name.

## The browser

The setup and the rules for the user are in [BROWSER.md](./BROWSER.md). Inside:

- **Connection.** The server starts a Playwright helper (`@playwright/mcp`) at the first browser call, one per chat. The helper talks to the Playwright Extension in the profile that the setup saved. It ends 10 minutes after the last run, and the tabs stay open.
- **Not in the package.** `pa browser setup` downloads a fixed version of the helper to `$AGENT_HOME/browser/`. The profile and its token are in `$AGENT_HOME/browser.json`.
- **Permission.** The decision comes from the page itself, such as the role and name of a button, never from what the model says about it. After the user allows a step, the page is checked again: if it changed, nothing is done.
- **Going in circles.** After 5 tries with no new page the model gets a note. After 8 the run stops.

## Traces and evals

Each run writes a trace to `$AGENT_HOME/sessions/<chat>/traces/`: model calls, usage, timing, and what left the prompt. The eval tools read these files and never run a second loop.

The harness is checked in two ways. Tests run it with a scripted model: they are free, and prove what the harness decides. [Evals](./evals/README.md) run it with a real model on small tasks: they cost tokens, and show whether the work still gets done.
