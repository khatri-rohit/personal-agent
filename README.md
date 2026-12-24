# Personal Assistant

A personal AI agent that runs on your computer and opens in your browser. It chats, searches the web, works on the files in a folder you choose, and can use your own Chrome.

The command is `pa`. Models come from [Ollama](https://ollama.com) (its cloud with a key, or your own computer) or from [OpenCode](https://opencode.ai) (pay as you go, or a Go plan).

## Install

You need [Node.js 24 or newer](https://nodejs.org). On Windows, also install [Git for Windows](https://git-scm.com/download/win).

```bash
npm install -g pa-ai
```

Then go to the folder you want to work on, and start it:

```bash
pa
```

The chat opens in your browser. The first time, choose where the models run: **+** → **Provider**.

To get changes that are not released yet, [install from `main`](./INSTALL.md#install-from-main). Updates, uninstall and troubleshooting are in [INSTALL.md](./INSTALL.md).

## What it does

| Feature       | What you get                                                                                                                                             |
| ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Home**      | Chat, with optional web search. Your user folder or a whole drive opens as Home.                                                                         |
| **Workspace** | Chat on one folder. The agent reads and edits files and runs commands there. You choose Ask, Plan or Agent: only Agent can change files or run commands. |
| **Browser**   | The agent uses your own Chrome or Edge, with your logins. Off until you [set it up](./BROWSER.md). Needs 0.1.2 or later.                                 |
| **Memory**    | It remembers what you tell it to, and can search your other chats.                                                                                       |
| **Skills**    | Reusable instructions. Type `/` to name one.                                                                                                             |

### Optional extras

You do not need these. They use models on your own computer, and each one appears in the chat only when `pa` finds its service running:

- **Dictation and Listen:** speak your prompts, and hear the replies. Both run in Docker, with the `docker-compose.yml` of this repo or one `docker run` command.
- **Auto thinking (System 1):** a small model in Ollama chooses how hard the agent thinks at each step.

Without them, dictation uses your browser's own speech recognition where it has one, and the other two stay hidden. [Set them up](./INSTALL.md#optional-local-features).

## How it works

`pa` starts one local server, which serves both the chat page and the API. For each message, the server:

1. Builds the prompt from the chat, your memory and the rules of the folder.
2. Calls the model.
3. Runs the tools that the model asks for, and gives it the results.
4. Repeats steps 2 and 3 until the answer is done or a limit is reached.

It asks you before risky steps. Chats, settings and memory stay on your computer, in `~/.local/personal-assistant`. The text that the model needs is sent to the provider you pick for the chat.

For the details, read [ARCHITECTURE.md](./ARCHITECTURE.md).

## Commands

| Command               | What it does                                                           |
| --------------------- | ---------------------------------------------------------------------- |
| `pa`                  | Opens the chat on this folder.                                         |
| `pa serve`            | Starts the same server without opening the browser.                    |
| `pa auth login`       | Saves your Ollama key from the terminal. Add `opencode` for OpenCode.  |
| `pa browser setup`    | Connects your Chrome or Edge ([guide](./BROWSER.md)).                  |
| `pa run "<question>"` | Works on this folder once, without a chat or undo. `--ask` only reads. |
| `pa doctor`           | Shows what the install found.                                          |
| `pa --help`           | Lists every command and option.                                        |

## Safety

There is no sandbox: a command that runs has your permissions. Read [SECURITY.md](./SECURITY.md) before you use it on important files or accounts.

## Documentation

| Read this                            | For                                               |
| ------------------------------------ | ------------------------------------------------- |
| [INSTALL.md](./INSTALL.md)           | Install, update, uninstall, optional features     |
| [BROWSER.md](./BROWSER.md)           | Setting up and using the browser tool             |
| [SECURITY.md](./SECURITY.md)         | What protects you, what does not, reporting       |
| [ARCHITECTURE.md](./ARCHITECTURE.md) | How the agent works inside                        |
| [CONTRIBUTING.md](./CONTRIBUTING.md) | Running from source, changing the code, releasing |
| [CHANGELOG.md](./CHANGELOG.md)       | What changed in each version                      |

License: [MIT](./LICENSE).
