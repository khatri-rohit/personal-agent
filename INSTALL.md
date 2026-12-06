# Install the harness as a global command

How to build the package file on your own computer, install it globally, and use it from any folder. Nothing here publishes anything: the package is marked `private`, so npm refuses to publish it.

The command is `pa`; the package is `pa-ai`, because the npm name `pa` belongs to someone else.

## Install

You need Node.js 24 or newer. Run these in the repo.

**1. Build the package file** (one to two minutes):

```powershell
npm install
```

```powershell
npm run package
```

This writes `dist/pa-ai-0.1.0.tgz`: the only file an install needs. You can copy it to another computer.

**2. Optional: test it without installing** (about 20 seconds). This installs the file into a temporary folder, runs it there against a fake Ollama, and removes it:

```powershell
npm run pack-smoke
```

**3. Install it:**

```powershell
npm install -g ./dist/pa-ai-0.1.0.tgz
```

With nvm, global commands belong to one Node version: install again after switching.

## Run

From any folder, in any terminal:

```powershell
pa start
```

`pa web` and plain `pa` do the same. The browser opens on that folder. The first time, it asks for an Ollama key ([create one](https://ollama.com/settings/keys)), checks it and saves it.

- **One server.** Running it in a second folder opens that folder in the same server. Ctrl+C in the first terminal stops it.
- **Your whole user folder, or a drive,** opens as Home chat, not as a workspace.
- **Data** is in `~/.local/personal-assistant` (threads, settings, the key, `logs/agent.log`). Use `--home <folder>` for another place, for example to try it with empty data:

  ```powershell
  pa start --home ./try-home
  ```

- **Other commands:** `pa --help`. `pa doctor` prints what the install found.

`npm start` in the repo is separate: it reads the repo's `.env`, and so the home that file names.

If PowerShell says that running scripts is disabled, run `pa.cmd`.

## Update

Stop the running server first (Ctrl+C). Then, in the repo:

```powershell
npm run package
```

```powershell
npm install -g ./dist/pa-ai-0.1.0.tgz
```

Threads and the key stay. To give the build a new version number, change `version` in `apps/agent/package.json`; the file name follows it.

## Uninstall

Stop the server, then:

```powershell
npm uninstall -g pa-ai
```

Your data stays in `~/.local/personal-assistant`. Delete that folder only if you no longer want the threads in it.

---

## Publishing to npm, later

None of this is done yet. Do it in this order, when you want `npm install -g pa-ai` to work for everyone.

### 1. Check the name

A 404 means `pa-ai` is still free:

```powershell
npm view pa-ai
```

If it is taken, change `packageName` in `packages/agent-models/src/lib/product.ts`, and replace `pa-ai` in this file and `apps/agent/README.md`.

### 2. Check it

- CI is green on Windows, macOS and Linux (`.github/workflows/nx-ci.yml`).
- By hand, on each system, with a real key: connect, chat, let it edit a file, approve a command, undo, update, uninstall.
- The live eval gate. It spends your Ollama quota.

### 3. Allow publishing

In `apps/agent/scripts/package.mjs`, remove `private: true` and add:

```js
repository: { type: 'git', url: 'git+https://github.com/khatri-rohit/personal-agent.git' },
```

Set the version in `apps/agent/package.json` and add it to `CHANGELOG.md`.

### 4. Publish the first version by hand

Trusted publishing (step 5) can only be set up for a package that exists.

```powershell
npm login
```

```powershell
npm run pack-smoke
```

```powershell
npm publish ./dist/pa-ai-0.1.0.tgz --tag next --access public
```

Try it on another computer with `npm install -g pa-ai@next`. When it is good:

```powershell
npm dist-tag add pa-ai@0.1.0 latest
```

A published version cannot be replaced, and unpublishing is limited. Fix a bad one by publishing the next number.

### 5. Publish the next versions from GitHub, without a password

On npmjs.com, open the package's settings and add a **trusted publisher**: this GitHub repository, workflow file `release.yml`. Then add `.github/workflows/release.yml`:

```yaml
name: release
on: workflow_dispatch
permissions:
  contents: read
  id-token: write
jobs:
  publish:
    runs-on: ubuntu-latest
    env:
      NX_NO_CLOUD: 'true'
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 24
          registry-url: https://registry.npmjs.org
      - run: npm ci
      - run: npm run pack-smoke
      - run: npm publish ./dist/*.tgz --tag next --access public
```

It runs only when you press "Run workflow" on GitHub.
