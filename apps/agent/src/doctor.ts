/** `doctor` command: install and home diagnostics for bug reports. */
import { spawnSync } from 'node:child_process';
import { accessSync, constants, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { shellName, TERMINAL_SHELL } from '@agent/agent-core';
import { createAgentService, loadConfig, resolveHome } from '@agent/agent-service';

import { browserLine } from './browser';
import type { Install } from './runtime';
import { say } from './say';
import { liveServer } from './server-file';

/** Undo works through git snapshots of the workspace. */
export function hasGit(): boolean {
  return spawnSync('git', ['--version'], { stdio: 'ignore', windowsHide: true }).status === 0;
}

/** `doctor`: what this install found, for a bug report. Never prints a key. */
export async function doctorCommand(install: Install, home: string | undefined): Promise<number> {
  const config = loadConfig(home ? { ...process.env, AGENT_HOME: home } : process.env, os.homedir());
  const dir = resolveHome(config);
  const row = (name: string, value: string) => say(`  ${name.padEnd(10)} ${value}`);

  row('Version', `${install.build?.version ?? 'development'} (Node ${process.versions.node}, ${process.platform} ${process.arch})`);
  row('Home', `${dir}${homeState(dir)}`);
  row('Log', path.join(dir, 'logs', 'agent.log'));
  const server = await liveServer(dir);
  row('Server', server ? `running on port ${server.port} (pid ${server.pid})` : 'not running');
  const service = createAgentService({ config, install: { skillsDir: install.skillsDir, harnessVersion: null, productVersion: install.build?.version ?? null } });
  const { cloud, local } = service.ollama.status();
  row('Ollama', cloud.source ? `key from ${cloud.source === 'saved' ? 'this home' : 'OLLAMA_API_KEY'}, for ${cloud.url}` : 'no key: run "auth login", or add it in the app');
  row('', `local at ${local.url}`);
  const openCode = service.openCode.status();
  if (openCode.source) {
    const plan = { active: 'Go plan active', none: 'no Go plan', unknown: 'could not check the Go plan' };
    row('OpenCode', `key from ${openCode.source === 'saved' ? 'this home' : 'OPENCODE_API_KEY'}, ${plan[(await service.openCode.goPlan()) ?? 'unknown']}`);
  } else row('OpenCode', 'no key (optional): run "auth login opencode"');
  row('Git', hasGit() ? 'found' : 'not found: changes the agent makes cannot be undone');
  row('Shell', `${shellName(TERMINAL_SHELL)} (${TERMINAL_SHELL.file})`);
  const features = await service.features.check();
  row('Dictation', features.dictation === 'speaches' ? 'Speaches' : features.dictation);
  row('Listen', features.listen ? 'Speaches' : 'off');
  row('Browser', browserLine(await service.browserSetup.status()));
  return 0;
}

function homeState(dir: string): string {
  if (!existsSync(dir)) return ' (created on the first start)';
  try {
    accessSync(dir, constants.W_OK);
    return '';
  } catch {
    return ' (cannot be written to)';
  }
}
