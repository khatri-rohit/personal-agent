/** `run` CLI: one isolated workspace or home run in this terminal. */
import os from 'node:os';
import path from 'node:path';

import type { ModeName, RunPosture } from '@agent/agent-models';
import {
  modeForKind,
  normalizeRunPosture,
  normalizeThreadKind,
} from '@agent/agent-models';
import {
  configureOllama,
  streamModelTurn,
  consoleTrace,
  teeTrace,
  type ModelCallFn,
} from '@agent/agent-core';
import { createJsonlTraceSink, loadConfig, OllamaConnection, resolveHome } from '@agent/agent-service';

import { runLocally } from './local-run';
import type { Install } from './runtime';

function parseHarnessArgs(argv: string[]): {
  mode: ModeName;
  workspace?: string;
  posture: RunPosture;
  query: string;
} {
  let mode: ModeName = 'home';
  let workspace: string | undefined;
  let posture: RunPosture = 'agent';
  const rest: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--mode') {
      const value = argv[++i];
      if (
        value === 'home' ||
        value === 'workspace' ||
        value === 'research' ||
        value === 'coding'
      ) {
        mode = normalizeThreadKind(value);
      }
      continue;
    }
    if (arg === '--workspace') {
      workspace = argv[++i];
      mode = 'workspace';
      continue;
    }
    if (arg === '--ask') {
      posture = 'ask';
      continue;
    }
    rest.push(arg);
  }
  return { mode, workspace, posture, query: rest.join(' ').trim() };
}

/** `agent run`: one isolated in-process run. From the agent home it takes only the Ollama key; there it writes only its trace. */
export async function runCommand(argv: string[], install: Install): Promise<number> {
  try {
    const parsed = parseHarnessArgs(argv);
    const kind = normalizeThreadKind(parsed.mode);
    const mode = modeForKind(kind);
    const workspaceRoot = parsed.workspace
      ? path.resolve(parsed.workspace)
      : undefined;
    if (kind === 'workspace' && !workspaceRoot) {
      throw new Error('workspace profile requires --workspace <path>');
    }
    const posture =
      kind === 'workspace' ? normalizeRunPosture(parsed.posture) : 'agent';

    const query =
      parsed.query ||
      (kind === 'workspace'
        ? posture === 'ask'
          ? 'List the files in this workspace and say what the project appears to be. Do not edit.'
          : 'List the files in this workspace and say what the project appears to be.'
        : 'What is value of PI in 3 decimal places?');

    const callOptions = { temperature: mode.temperature };
    const modelCall: ModelCallFn = (model, msgs, t, onDelta) =>
      streamModelTurn(model, msgs, t, onDelta, callOptions);
    const config = loadConfig(process.env, os.homedir());
    const home = resolveHome(config);
    const ollama = new OllamaConnection(config, home);
    configureOllama(() => ollama.access());
    const tracesDir = path.join(home, 'traces');

    console.log(`Profile: ${mode.name} / ${posture} (streaming)`);
    if (workspaceRoot) console.log(`Workspace: ${workspaceRoot}`);
    console.log('================================================');

    const { result, outcome } = await runLocally({
      query,
      mode,
      posture,
      model: mode.model,
      modelCall,
      skillsDir: install.skillsDir,
      ...(workspaceRoot ? { workspaceRoot } : {}),
      trace: teeTrace(consoleTrace, createJsonlTraceSink(tracesDir)),
      onEvent: (event) => {
        if (event.type === 'assistant.delta') process.stdout.write(event.delta);
      },
    });

    console.log('');
    console.log('================================================');
    console.log('Status:', outcome, '| iterations:', result.iterations);
    return 0;
  } catch (err) {
    console.error(err);
    return 1;
  }
}
