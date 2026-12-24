# Install

There are two ways to install `pa`. Both give you the same command and use the same data folder, so you can change from one to the other at any time.

| Way                               | Choose it when                                                |
| --------------------------------- | ------------------------------------------------------------- |
| [From npm](#install-from-npm)     | You want the released version. This is right for most people. |
| [From `main`](#install-from-main) | You want changes that are merged but not released yet.        |

The browser tool is in 0.1.2 and later. If `pa --help` does not list `browser`, [update](#update).

## What you need

- **[Node.js](https://nodejs.org) 24 or newer.** Check it with `node -v`.
- **A place for the models to run:** an [Ollama Cloud key](https://ollama.com/settings/keys), an [OpenCode key](https://opencode.ai/console), or [Ollama](https://ollama.com) on this computer.
- **Git.** Needed to install from `main`, and to undo changes the agent makes. On Windows, install [Git for Windows](https://git-scm.com/download/win): the agent runs its commands in Git Bash.

## Install from npm

```bash
npm install -g pa-ai
```

The package is `pa-ai`. The command is `pa`.

## Install from `main`

This builds one package file from the source and installs it.

```bash
git clone https://github.com/khatri-rohit/personal-agent.git
```

```bash
cd personal-agent
```

```bash
npm install
```

```bash
npm run package
```

The last command writes `dist/pa-ai-<version>.tgz`. Install that file. On macOS and Linux:

```bash
npm install -g ./dist/pa-ai-*.tgz
```

On Windows, in PowerShell:

```powershell
npm install -g "./dist/$((Get-Item dist/pa-ai-*.tgz).Name)"
```

The installed command does not need the cloned folder. Keep the folder only to update later.

## First start

Go to the folder you want to work on, and run:

```bash
pa
```

1. Your browser opens the chat.
2. Connect an account: **Settings** → **Models and accounts**. Ollama Cloud and OpenCode ask for your key. Ollama Local uses the models you have pulled.
3. Choose where a chat runs: **+** → **Provider**, then its model. OpenCode Go is for workspace chats only.
4. Send a message.

To let the agent use your Chrome or Edge, follow [BROWSER.md](./BROWSER.md).

One server runs per data folder. If you run `pa` in a second folder, that folder opens in the same server. Press Ctrl+C in the first terminal to stop it.

## Your data

Chats, settings, your key and the log are in `~/.local/personal-assistant`. To use another folder, add `--home <folder>` to the command. Use the same `--home` for `pa browser`, `pa auth` and `pa doctor`.

## Update

Stop the server first (Ctrl+C). Your data stays.

If you installed from npm (or want the released package):

```bash
pa update
```

That checks npm and installs `pa-ai@latest` when a newer version exists. `pa update --check` only reports. You can still run `npm install -g pa-ai@latest` yourself.

From `main`, in the cloned folder:

```bash
git pull
```

Then run `npm install`, `npm run package` and the install command for your system again, as in [Install from `main`](#install-from-main). Running `pa update` after a from-`main` install switches you onto the npm release.

After an update, run `pa doctor`. If it says that the browser helper needs an update, run `pa browser setup` again.

## Uninstall

Stop the server. If you set up the browser, remove that first:

```bash
pa browser remove
```

```bash
npm uninstall -g pa-ai
```

Your data stays in `~/.local/personal-assistant`. Delete that folder only if you no longer need your chats.

## Optional local features

You do not need any of this: chat, web search, Workspace and the browser tool work without it. These features use models that run on your own computer, and you can add each one on its own.

| Feature                      | What it adds                                                  | What it needs                         | Without it                                                                           |
| ---------------------------- | ------------------------------------------------------------- | ------------------------------------- | ------------------------------------------------------------------------------------ |
| **Dictation**                | Speak your prompts. The audio stays on your computer.         | Speaches, in Docker                   | Your browser's own speech recognition is used. If the browser has none, it is hidden |
| **Listen**                   | Hear the replies read aloud.                                  | Speaches, in Docker                   | Hidden                                                                               |
| **Auto thinking (System 1)** | A small model chooses how hard the agent thinks at each step. | Ollama on this computer, or in Docker | Hidden. You choose the thinking level yourself                                       |

`pa` looks for these services while it runs. It does not start or install them. When it finds a service with the right model, the feature appears in the chat within about 30 seconds, without a restart. System 1 can take longer the first time, because its model must load. When the service stops, the feature goes away again and the rest keeps working.

### Dictation and Listen

Both use [Speaches](https://speaches.ai). You need [Docker](https://www.docker.com/products/docker-desktop/).

**1. Start the service.** Choose one of these. Both use port 8000, so do not run them together.

If you have this repo, use its `docker-compose.yml`. In the root of the repo:

```bash
docker compose --profile cpu up -d
```

If you installed from npm, you do not need the repo:

```bash
docker run -d --name speaches --restart unless-stopped -p 127.0.0.1:8000:8000 -v speaches-models:/home/ubuntu/.cache/huggingface/hub ghcr.io/speaches-ai/speaches:latest-cpu
```

**2. Download the models, once.** Take one or both. In PowerShell, write `curl.exe` instead of `curl`.

For dictation:

```bash
curl -X POST "http://127.0.0.1:8000/v1/models/Systran%2Ffaster-distil-whisper-large-v3"
```

For Listen:

```bash
curl -X POST "http://127.0.0.1:8000/v1/models/speaches-ai%2FKokoro-82M-v1.0-ONNX-fp16"
```

**3. Turn them on in the chat.** Both are off at first. Open **Settings** in the sidebar, and look under **Voice add-ons**:

- **Voice input** adds a microphone button to the chat box. Alt+A does the same.
- **Read replies aloud** adds a **Listen** button next to **Copy** on each reply.

To check what `pa` found, run `pa doctor`. **Dictation** and **Listen** must both say `Speaches`.

Docker starts the service again by itself after a restart. For an NVIDIA GPU, other models or other settings, see [docker/README.md](./docker/README.md).

### Auto thinking (System 1)

This is separate from Speaches and is not in `docker-compose.yml`. It runs on Ollama 0.40.4 or newer on this computer. The model is 9.5 GB and is licensed for non-commercial use (CC BY-NC 4.0).

If Ollama is installed on your computer:

```bash
ollama pull nimble-v3:9b
```

If you prefer Docker, start Ollama there, and then download the model into it. For an NVIDIA GPU, add `--gpus all` after `-d`.

```bash
docker run -d --name ollama --restart unless-stopped -p 127.0.0.1:11434:11434 -v ollama:/root/.ollama ollama/ollama
```

```bash
docker exec ollama ollama pull nimble-v3:9b
```

Then choose **Auto** in the thinking picker of the chat box. It is there only when the provider is **Ollama Cloud** and the chat model has thinking levels to choose from. The chat model still runs in the cloud; only the small model runs on your computer.

## Troubleshooting

Start with `pa doctor`. It shows what the install found, and never prints your key.

| You see                                                | Do this                                                                                                               |
| ------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------- |
| `pa` is not found                                      | Run `npm prefix -g`. Add that folder (Windows) or its `bin` folder (macOS, Linux) to `PATH`, and open a new terminal. |
| `pa` disappeared after you changed the Node.js version | With nvm, each Node.js version has its own global commands. Install again.                                            |
| PowerShell says that running scripts is disabled       | Run `pa.cmd` instead of `pa`.                                                                                         |
| "This needs Node.js 24 or newer"                       | Install Node.js 24, open a new terminal, and install `pa` again.                                                      |
| "It runs another version"                              | An older server still runs. Press Ctrl+C in its terminal, and start again.                                            |
| Another process uses the home but does not answer      | Two servers started at the same moment. Start one, wait until it prints its link, then start the second.              |
| `pa --help` does not list `browser`                    | Your version is older than the browser tool. [Update](#update) it.                                                    |
| No **Voice add-ons** in Settings, or no **Listen**     | The service must run and have the model. Open `http://127.0.0.1:8000/v1/models`: the model must be in the list.       |
| No **Auto** in the thinking picker                     | Choose Ollama Cloud as the provider. Open `http://127.0.0.1:11434/api/tags`: `nimble-v3:9b` must be in the list.      |
| The browser tool does not work                         | See [BROWSER.md](./BROWSER.md#troubleshooting).                                                                       |

Still stuck? Open an [issue](https://github.com/khatri-rohit/personal-agent/issues) with the output of `pa doctor`.
