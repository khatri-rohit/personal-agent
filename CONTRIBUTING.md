# Contribute

Read [AGENTS.md](./AGENTS.md) before changing code. It is the ownership map, the lint-enforced module boundaries, and where each kind of change belongs.

Product intro, install, env, Nx commands and the quality bar: [README.md](./README.md).

## Setup

Needs **Node.js 24+** and **npm** (`package-lock.json`). Do not use pnpm.

```bash
npm install
npm start          # API + chat on http://localhost:3333
npm run dev        # Vite on :4200, proxying /api to :3333
```

Copy [.env.example](./.env.example) to `.env` if you want local overrides. Only the repo's npm scripts read it (`--dev-env`). An installed `pa` does not.

## Before a push

```bash
npm run check      # affected lint, typecheck, test, build
```

CI (`.github/workflows/ci.yml`) runs the same on Linux, macOS and Windows (Node 24), plus `pack-smoke` (build the tarball, install it, run `pa`). Live evals that call a model are not in CI.

A deliberate behaviour change that breaks a golden: re-record with `vitest -u` and say why in the commit. Goldens must be byte-identical on every OS.

Do not guess module placement. A wrong import fails `@nx/enforce-module-boundaries`.

## Docs that already exist

| Topic                            | File                                           |
| -------------------------------- | ---------------------------------------------- |
| Install `pa` from the tarball    | [INSTALL.md](./INSTALL.md)                     |
| Command surface, voice, System 1 | [apps/agent/README.md](./apps/agent/README.md) |
| Security / reporting             | [SECURITY.md](./SECURITY.md)                   |
| User-facing changes              | [CHANGELOG.md](./CHANGELOG.md)                 |
| Speaches compose                 | [docker/README.md](./docker/README.md)         |
