# Install `pa-ai` from the tarball

This is the supported v1 install. You build one package file in this repo. Then you install that file with `npm install -g`. The command is `pa`. The npm package name is `pa-ai`, because the name `pa` on npm belongs to someone else.

The file is `dist/pa-ai-0.1.1.tgz`. You can copy it to another computer. You do not need the repo after you install it.

Do not run `npm install -g pa-ai` without a path. That command fetches a published registry package. It does not install this checkout.

**CI.** `.github/workflows/ci.yml` runs on every pull request to `main`. It uses Node.js 24 on Ubuntu, macOS, and Windows. The `pack-smoke` job installs this tarball into a temporary npm prefix on each OS and runs the installed `pa`. That is the proof that the artifact works on all three systems.

**Release.** `.github/workflows/release.yml` runs on a `v*` tag or when you dispatch it. It packs once on Linux, runs `pack-smoke`, then publishes that tarball. Pull requests never publish. The first version is still published by hand. See [Publishing to npm](#publishing-to-npm).

Use the section for your system. The seven steps are the same. The commands differ.

---

## Windows

You need [Node.js 24 or newer](https://nodejs.org) and [Git for Windows](https://git-scm.com/download/win). The agent runs commands in Git Bash. Without Git for Windows, it uses Windows PowerShell. `pa doctor` shows which shell it found.

### 1. Check Node.js

In PowerShell:

```powershell
node -v
```

The first number must be 24 or higher, for example `v24.11.0`. If the command is missing, or the version is lower, install Node.js 24 from https://nodejs.org and open a new terminal.

```powershell
git --version
```

If `git` is missing, install Git for Windows. Then open a new terminal.

### 2. Clone the repo

```powershell
git clone https://github.com/khatri-rohit/personal-agent.git
cd personal-agent
```

### 3. Build the tarball

```powershell
npm install
```

```powershell
npm run package
```

This writes `dist/pa-ai-0.1.1.tgz`. Optional: `npm run pack-smoke` installs that file into a temporary folder, runs it, and removes it.

### 4. Install the tarball

```powershell
npm install -g ./dist/pa-ai-0.1.1.tgz
```

If you use nvm-windows, install again after you switch Node versions. Global commands belong to one Node version.

### 5. The Windows shim

npm writes a **cmd shim** named `pa.cmd` in the global prefix (often `%AppData%\npm`). It also writes a `pa` shell script for Git Bash. The shim runs `main.js` from the installed `pa-ai` package.

```powershell
where.exe pa
```

You must see a `pa.cmd` path. If PowerShell says that running scripts is disabled, run `pa.cmd`.

### 6. Verify

```powershell
pa --help
```

The text must list `serve`. Then:

```powershell
pa
```

`pa start` and `pa web` do the same. The browser opens the chat on the current folder.

### 7. If something fails

See [Troubleshooting](#troubleshooting). On Windows, read the path-comparison notes.

---

## Linux

You need Node.js 24 or newer and git.

### 1. Check Node.js

```bash
node -v
```

The first number must be 24 or higher, for example `v24.11.0`. If the command is missing, or the version is lower, install Node.js 24 from https://nodejs.org.

```bash
git --version
```

### 2. Clone the repo

```bash
git clone https://github.com/khatri-rohit/personal-agent.git
cd personal-agent
```

### 3. Build the tarball

```bash
npm install
```

```bash
npm run package
```

This writes `dist/pa-ai-0.1.1.tgz`. Optional: `npm run pack-smoke`.

### 4. Install the tarball

```bash
npm install -g ./dist/pa-ai-0.1.1.tgz
```

If you use nvm, install again after you switch Node versions.

### 5. The Unix shim

npm writes a **shell script** named `pa` in the global `bin` directory (for example `/usr/local/bin/pa` or `~/.nvm/versions/node/.../bin/pa`). That script runs `node` on `main.js` in the installed `pa-ai` package. `main.js` also starts with `#!/usr/bin/env node`.

```bash
command -v pa
head -n 1 "$(command -v pa)"
```

You must see a `pa` path. The first line of the shim is a shell `#!` line.

### 6. Verify

```bash
pa --help
```

The text must list `serve`. Then:

```bash
pa
```

`pa start` and `pa web` do the same.

### 7. If something fails

See [Troubleshooting](#troubleshooting).

---

## macOS

You need Node.js 24 or newer and git.

### 1. Check Node.js

```bash
node -v
```

The first number must be 24 or higher, for example `v24.11.0`. If the command is missing, or the version is lower, install Node.js 24 from https://nodejs.org.

```bash
git --version
```

### 2. Clone the repo

```bash
git clone https://github.com/khatri-rohit/personal-agent.git
cd personal-agent
```

### 3. Build the tarball

```bash
npm install
```

```bash
npm run package
```

This writes `dist/pa-ai-0.1.1.tgz`. Optional: `npm run pack-smoke`.

### 4. Install the tarball

```bash
npm install -g ./dist/pa-ai-0.1.1.tgz
```

If you use nvm, install again after you switch Node versions.

### 5. The Unix shim

npm writes a **shell script** named `pa` in the global `bin` directory (for example `/usr/local/bin/pa` or an nvm `bin` folder). That script runs `node` on `main.js` in the installed `pa-ai` package.

```bash
command -v pa
head -n 1 "$(command -v pa)"
```

You must see a `pa` path. The first line of the shim is a shell `#!` line.

### 6. Verify

```bash
pa --help
```

The text must list `serve`. Then:

```bash
pa
```

`pa start` and `pa web` do the same.

### 7. If something fails

See [Troubleshooting](#troubleshooting). On macOS, read the two-start notes.

---

## After it runs

The first time, choose where the models run: **+** → **Provider** in the chat box.

- **Ollama Cloud** needs a key ([create one](https://ollama.com/settings/keys)).
- **Ollama Local** uses Ollama on this computer (`http://127.0.0.1:11434`) and the models you have pulled.

One server runs per home. A second start in another folder opens that folder in the same server. Ctrl+C in the first terminal stops it.

Your whole user folder, or a drive, opens as Home chat, not as a workspace.

Data is in `~/.local/personal-assistant` (threads, settings, the key, `logs/agent.log`). Use `--home <folder>` for another place:

```bash
pa start --home ./try-home
```

`pa --help` lists every command. `pa doctor` prints what the install found.

### Enable the browser

Optional. It lets the agent use your own Chrome, with your logins. You do this once:

```bash
pa browser setup
```

1. It downloads the browser helper (about 19 MB) to `browser/` in your data folder.
2. It looks for the Playwright Extension in all your Chrome and Edge profiles, and names the one it found. When several have it, it asks which one to use: the agent gets the logins of that profile. It also says when the extension is turned off or too old. If none has it, add the [Playwright Extension](https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm) (version 0.7.0 or later) to the profile that the agent should use, and run the setup again.
3. Open that profile and click the icon of the extension. Copy the whole line, `PLAYWRIGHT_MCP_EXTENSION_TOKEN=...`, and paste it. The part after `=` alone works too. Nothing is shown as you paste. Each profile has its own token.
4. It connects once as a test, and saves the token only if that works.

Then turn on **+** → **Browser tool** in the chat. Chrome does not ask again.

Run the setup again after you rotate the token, reinstall the extension, or when `pa doctor` says that the helper needs an update. `pa browser status` shows the state. `pa browser remove` deletes the token and the helper.

The agent starts on a blank tab in its own tab group. To share a tab that is already open, drag it into that group. Files it downloads are in `browser/output/` in your data folder.

`npm start` in the repo is separate. It reads the repo's `.env`, and so the home that file names.

---

## Troubleshooting

### Two starts on an empty home (macOS)

One process serves one home. If you start two `pa serve` (or `pa start`) processes at the same time on a home that has no `server.json` yet, the second start can print that another process uses the home but **does not answer**.

Start one process. Wait until it prints the `#folder=` link. Then start the second. The second must print `Already running` and reuse the first server.

CI `pack-smoke` on macOS used to fail when it started two serves at once. It now starts one, then the second. Do not raise wait times to hide a race.

### Folder path looks short or encoded (Windows)

Windows can print an 8.3 name such as `RUNNER~1` or a URL-encoded `#folder=` value. That path is the same folder as the long path. The server stores the native path. `pack-smoke` compares those paths after `realpath`, not as raw strings.

If the chat opens the folder you ran `pa` in, the install is correct. If PowerShell blocks `pa`, run `pa.cmd`.

### Node is too old

The bundled `main.js` exits if Node.js is older than 24. Install Node.js 24. Then run `node -v` again. Then install the tarball again.

### `pa` is not found

The global npm `bin` directory is not on `PATH`. Run `npm prefix -g` and add its `bin` folder (Unix) or the prefix itself (Windows) to `PATH`. Then open a new terminal.

---

## Update

Stop the running server first (Ctrl+C). Then, in the repo:

```bash
npm run package
```

```bash
npm install -g ./dist/pa-ai-0.1.1.tgz
```

Threads and the key stay. To give the build a new version number, change `version` in `apps/agent/package.json`. The file name follows it.

---

## Uninstall

Stop the server, then:

```bash
npm uninstall -g pa-ai
```

Your data stays in `~/.local/personal-assistant`. Delete that folder only if you no longer want the threads in it.

---

## Publishing to npm

Do this when you want `npm install -g pa-ai` to work without a tarball path.

CI must be green on Windows, macOS, and Linux first (`.github/workflows/ci.yml`, including `pack-smoke` on each OS).

1. Confirm the name is free: `npm view pa-ai` (a 404 is free). If it is taken, change `packageName` in `packages/agent-models/src/lib/product.ts`.
2. Set `version` in `apps/agent/package.json` and add it to `CHANGELOG.md`.
3. Publish the first version by hand: `npm login`, then `npm run pack-smoke`, then `npm publish ./dist/pa-ai-0.1.1.tgz --tag next --access public`. Trusted publishing needs a package that already exists.
4. Try `npm install -g pa-ai@next` on another computer. Then `npm dist-tag add pa-ai@0.1.1 latest`.
5. Later versions: on npmjs.com, add a trusted publisher for this GitHub repository and workflow file `release.yml`. The workflow is [`.github/workflows/release.yml`](.github/workflows/release.yml). It packs on Ubuntu after `pack-smoke`, then publishes that tarball. It does not re-run macOS or Windows. The three-OS proof is the PR `pack-smoke` jobs.

A published version cannot be replaced. Unpublishing is limited. Fix a bad one by publishing the next number.
