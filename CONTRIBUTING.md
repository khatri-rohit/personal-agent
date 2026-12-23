# Contributing

Read [AGENTS.md](./AGENTS.md) before you change code: it says which module owns what, and where each kind of change belongs. [ARCHITECTURE.md](./ARCHITECTURE.md) explains how the agent works.

## Set up

You need Node.js 24 or newer, npm and Git. Do not use pnpm.

```bash
npm install
```

```bash
npm start
```

This builds the app and opens the chat on http://localhost:3333. To work on the code, run this instead. It serves the chat page on http://localhost:4200 and the API on port 3333, and reloads both when a file changes:

```bash
npm run dev
```

To use any `pa` command from the source, build once with `npm start`, then write `npm run agent --` in place of `pa`:

```bash
npm run agent -- doctor
```

### Settings

Every setting is optional. Copy [.env.example](./.env.example) to `.env` to change one; that file explains each. Only the npm scripts of this repo read it. An installed `pa` does not.

`AGENT_HOME` decides where the data is. Set it to `.local/personal-assistant` to keep development data apart from your installed `pa`.

### The browser tool

Follow [BROWSER.md](./BROWSER.md), with `npm run agent -- browser setup` in place of `pa browser setup`. The server and the setup must use the same `AGENT_HOME`: the npm scripts take both from `.env`.

The version of the helper is `BROWSER_HELPER` in `packages/agent-service/src/lib/browser/browser-setup.ts`. Keep it equal to the `@playwright/mcp` development dependency. Users must run the setup again after you change it, so say that in the changelog.

## Before you push

```bash
npm run check
```

This runs lint, typecheck, tests and builds for what you changed. CI runs the same on Linux, macOS and Windows, then installs the package and starts it. Run that last part yourself when you change the command or the packaging:

```bash
npm run pack-smoke
```

- **Module boundaries.** Each package may import only some of the others (`MAY_IMPORT` in `packages/config/eslint.js`), and inside `agent-core` each folder only the ones below it (`LAYERS` in its `eslint.config.mjs`). A wrong import fails lint. Do not work around it: the code belongs in another module.
- **Goldens.** Some tests pin the HTTP routes, the events and whole runs. If you change behaviour on purpose, record them again with `vitest -u` and say why in the commit. They must be identical on every system.
- **Types.** Packages export their source, so a type error in one also shows in the packages that use it. Fix the one it names.
- **Text for the model.** Prompts, tool descriptions and notes use short, plain sentences. `plain-style.test.ts` checks them.

Update the docs in the same pull request. Each file has one job:

| File                                           | Holds                                         |
| ---------------------------------------------- | --------------------------------------------- |
| [README.md](./README.md)                       | What the project is, and how to start         |
| [INSTALL.md](./INSTALL.md)                     | Install, update, uninstall, optional features |
| [BROWSER.md](./BROWSER.md)                     | The browser tool, for its users               |
| [SECURITY.md](./SECURITY.md)                   | What protects the user, and what does not     |
| [ARCHITECTURE.md](./ARCHITECTURE.md)           | How it works inside                           |
| [AGENTS.md](./AGENTS.md)                       | The module map and rules for changing code    |
| [CHANGELOG.md](./CHANGELOG.md)                 | What users notice, per version                |
| [evals/README.md](./evals/README.md)           | Measuring the agent with a real model         |
| [apps/agent/README.md](./apps/agent/README.md) | The page shown on npm                         |
| [docker/README.md](./docker/README.md)         | Running the voice service with Docker Compose |

## Tasks

The repo is npm workspaces with [Turborepo](https://turborepo.dev/docs). A package's tasks are the `scripts` in its `package.json`. The root `turbo.json` says what runs before what, and what is cached; an app's own `turbo.json` holds its exceptions. To run one task in one package:

```bash
npx turbo run test --filter=@agent/agent-core
```

To add a package: create the folder under `packages/` with the same `package.json` scripts and config files as its neighbours, and give it a line in `MAY_IMPORT`.

## Add a tool

1. Write the `Tool` in `packages/agent-core/src/lib/tools/`, and add it to `listTools()` in `registry.ts`.
2. Set `availability` (Home, Workspace, always or opt-in), `stage` and `outputCap`.
3. Put rules for this tool in its `guidance`. Change `system-prompt.ts` only for rules across tools.

Tools that need the server's state, such as `memory`, are added in `packages/agent-service/src/lib/runs/run-context.ts`.

## Evals

An eval gives the agent a small task and checks the result with hidden tests. It uses a real model and costs tokens, so you run it by hand, after a change to a prompt, a tool or a limit:

```bash
npm run eval -- run
```

[evals/README.md](./evals/README.md) says when you need one and how to add a task.

## Debugging

The log is `AGENT_HOME/logs/agent.log`.

| You see                                | Look at                                                                                                     |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| The wrong tools are offered            | The tool's `availability`, the switches in the chat box, and Ask/Plan/Agent                                 |
| `web_search` fails                     | The Ollama key, or a rate limit (429)                                                                       |
| A run stays "running"                  | The event stream. Every run must end with `run.settled`                                                     |
| `npx vitest` finds no tests on Windows | The shell is in `d:\…`: `cd` to `D:\…`, or run it through `npx turbo run test`                              |
| A title stays "New Chat"               | `[title]` in the log                                                                                        |
| `[skills] skipped …` at start          | The reason is on the same line and in the Skills panel                                                      |
| No Listen, Auto or local dictation     | The service must list the exact model: `http://127.0.0.1:8000/v1/models`, `http://127.0.0.1:11434/api/tags` |

## Release

Merging to `main` does not publish anything. Until a release, users get the change only if they [install from `main`](./INSTALL.md#install-from-main).

1. Set the new `version` in `apps/agent/package.json`. A published version cannot be replaced, so the number must be new.
2. In [CHANGELOG.md](./CHANGELOG.md), rename **Unreleased** to that version and date.
3. Merge to `main` with CI green on all three systems.
4. Push a tag such as `v1.2.3`. [release.yml](./.github/workflows/release.yml) builds the package, tests it, and publishes it to npm as `next`.
5. Try it on another computer: `npm install -g pa-ai@next`.
6. Make it the version everyone gets: `npm dist-tag add pa-ai@1.2.3 latest`.

Step 4 needs a trusted publisher for `release.yml` on npmjs.com. Without one, publish by hand: `npm login`, `npm run pack-smoke`, then `npm publish` on the file in `dist/` with `--tag next --access public`.
