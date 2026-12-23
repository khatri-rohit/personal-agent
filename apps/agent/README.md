# Personal Assistant

A personal AI agent that runs on your computer and opens in your browser. It chats, searches the web, works on the files in a folder you choose, and can use your own Chrome or Edge.

## Install

You need [Node.js 24 or newer](https://nodejs.org), and [Ollama](https://ollama.com): Ollama Cloud with a key, or Ollama on your computer. On Windows, also install [Git for Windows](https://git-scm.com/download/win).

```bash
npm install -g pa-ai
```

Then, in the folder you want to work on:

```bash
pa
```

Your browser opens the chat. The first time, choose where the models run: **+** → **Provider**.

## Commands

| Command               | What it does                                                           |
| --------------------- | ---------------------------------------------------------------------- |
| `pa`                  | Opens the chat on this folder.                                         |
| `pa serve`            | Starts the same server without opening the browser.                    |
| `pa auth login`       | Saves your Ollama key from the terminal.                               |
| `pa browser setup`    | Lets the agent use your Chrome or Edge, with your logins.              |
| `pa run "<question>"` | Works on this folder once, without a chat or undo. `--ask` only reads. |
| `pa doctor`           | Shows what the install found.                                          |
| `pa update`           | Installs the latest published package from npm.                        |
| `pa --help`           | Lists every command and option.                                        |

Press Ctrl+C in the first terminal to stop the server. Your chats, settings and key are in `~/.local/personal-assistant`, and stay there if you uninstall.

## Safety

The agent asks before a command that reaches outside the folder or off your computer, and before it acts on a website. There is no sandbox: a command that runs has your permissions. What the agent reads is sent to Ollama. [More on security](https://github.com/khatri-rohit/personal-agent/blob/main/SECURITY.md).

## More

- [Update, uninstall and troubleshooting](https://github.com/khatri-rohit/personal-agent/blob/main/INSTALL.md)
- [Optional: dictation, replies read aloud and Auto thinking](https://github.com/khatri-rohit/personal-agent/blob/main/INSTALL.md#optional-local-features), with local models in Docker or Ollama
- [Set up the browser](https://github.com/khatri-rohit/personal-agent/blob/main/BROWSER.md)
- [What changed](https://github.com/khatri-rohit/personal-agent/blob/main/CHANGELOG.md)
