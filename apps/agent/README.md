# The agent harness

A personal agent in your browser. It chats, searches the web, and works on the folder you start it from: reads and edits files and runs commands there. One process on your computer serves everything.

Needs Node.js 24 or newer and [Ollama](https://ollama.com) (Cloud with a key, or Local on this machine). Git is optional; without it, the agent's changes cannot be undone.

## Install

Build the tarball in this repo and install that file. Do not run `npm install -g pa-ai` without a path: that fetches a registry package, not this checkout.

Steps for Windows, Linux and macOS: [INSTALL.md](../../INSTALL.md).

## Use

In the folder you want to work on:

```
pa start
```

Your browser opens. The first time, choose a provider: Ollama Cloud (paste a key from [ollama.com/settings/keys](https://ollama.com/settings/keys)) or Ollama Local.

| Command                                | What it does                                                      |
| -------------------------------------- | ----------------------------------------------------------------- |
| `pa start` (or `pa web`, or just `pa`) | Opens the chat on this folder.                                    |
| `pa serve`                             | The same, without opening a browser.                              |
| `pa auth login`                        | Saves the Ollama key from the terminal (`list` and `logout` too). |
| `pa browser setup`                     | Lets the agent use your own Chrome (`status` and `remove` too).   |
| `pa run "<question>"`                  | One answer in the terminal, without a chat.                       |
| `pa doctor`                            | What the install found, for a bug report.                         |
| `pa --help`                            | Every option.                                                     |

Running it in a second folder opens that folder in the same server. Ctrl+C in the first terminal stops it.

Threads, settings and your key are in `~/.local/personal-assistant`. Uninstalling leaves them there.

## Safety

The agent asks before a command that reaches outside the folder or off your computer. There is no sandbox: a command that runs has your permissions. What it reads is sent to Ollama.

With the browser set up, the agent uses your own Chrome with your logins. It asks before it acts on a site, and every time before it sends, buys or deletes. It does not type passwords. A web page can still try to mislead it.

## Optional local features

Each turns on by itself, within seconds, when its service and model are running on your computer, and is hidden otherwise.

**Voice** ([Speaches](https://speaches.ai), in Docker). Without it, dictation uses the browser and there is no Listen button.

```
docker run -d --name speaches --restart unless-stopped -p 127.0.0.1:8000:8000 -v speaches-models:/home/ubuntu/.cache/huggingface/hub ghcr.io/speaches-ai/speaches:latest-cpu
```

Then download the models, for dictation and for Listen. In PowerShell, write `curl.exe`.

```
curl -X POST "http://127.0.0.1:8000/v1/models/Systran%2Ffaster-distil-whisper-large-v3"
```

```
curl -X POST "http://127.0.0.1:8000/v1/models/speaches-ai%2FKokoro-82M-v1.0-ONNX-fp16"
```

**System 1** (Ollama 0.40.4 or newer on your computer). Adds "Auto" to the thinking picker: a small local model picks how hard the agent thinks at each step. The model is 9.5 GB and licensed for non-commercial use (CC BY-NC 4.0).

```
ollama pull nimble-v3:9b
```
