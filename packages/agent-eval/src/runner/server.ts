/** The agent under test: this checkout's own build, on an eval home of its own, for as long as a run needs it. */
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

import {
  parseServerInfo,
  SERVER_FILE,
  serverOrigin,
  type ServerInfo,
} from '@agent/agent-models';

import { ApiClient } from './api-client';

const START_TIMEOUT_MS = 60_000;

export type EvalServer = { api: ApiClient; stop: () => Promise<void> };

/**
 * Build the app and start it on `home`. It runs with an empty user folder:
 * no skills, agents or memory of the person who runs the eval, so everyone
 * measures the same agent. The folder has `AppData/Local`, or programs such
 * as pip put their cache into the task's workspace on Windows. Keys and the
 * Ollama address come from the environment or the repo's `.env`.
 */
export async function startServer(input: {
  repo: string;
  home: string;
}): Promise<EvalServer> {
  const { repo, home } = input;
  const built = spawnSync('npm run --silent build:agent', {
    cwd: repo,
    encoding: 'utf8',
    shell: true,
  });
  if (built.status !== 0)
    throw new Error(`The agent did not build:\n${built.stdout}${built.stderr}`);

  const userFolder = path.join(home, 'user');
  await mkdir(path.join(userFolder, 'AppData', 'Local'), { recursive: true });
  const startedAfter = Date.now() - 1_000;
  let output = '';
  const child = spawn(
    process.execPath,
    [
      path.join(repo, 'apps/agent/dist/main.js'),
      ...['--dev-env', path.join(repo, '.env')],
      ...['serve', '--home', home, '--port', '0', '--no-ui'],
    ],
    {
      cwd: repo,
      env: {
        ...process.env,
        HOME: userFolder,
        USERPROFILE: userFolder,
        AGENT_RECORD_MODEL_CALLS: '1',
      },
    },
  );
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk: Buffer) => {
      output = `${output}${chunk.toString('utf8')}`.slice(-4_000);
    });
  const exited = new Promise<void>((resolve) =>
    child.once('exit', () => resolve()),
  );
  const stop = async () => {
    child.kill();
    await exited;
  };

  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline && child.exitCode === null) {
    const info = serverInfo(home);
    if (info && Date.parse(info.startedAt) >= startedAfter) {
      const token = readFileSync(path.join(home, 'api-token'), 'utf8').trim();
      const api = new ApiClient(`${serverOrigin(info)}/api/agent`, token);
      if (await api.reachable()) return { api, stop };
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  await stop();
  throw new Error(`The agent did not start:\n${output}`);
}

function serverInfo(home: string): ServerInfo | null {
  const file = path.join(home, SERVER_FILE);
  if (!existsSync(file)) return null;
  try {
    return parseServerInfo(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return null; // half written: the next look reads it whole
  }
}
