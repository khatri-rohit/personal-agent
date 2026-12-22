/** `run` CLI: one isolated workspace or home run in this terminal. */
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import type { ModeName, RunPosture } from '@agent/agent-models';
import { errorText, modeForKind } from '@agent/agent-models';
import {
  configureOllama,
  streamModelTurn,
  consoleTrace,
  teeTrace,
  type ModelCallFn,
} from '@agent/agent-core';
import {
  createJsonlTraceSink,
  loadConfig,
  OllamaConnection,
  resolveHome,
  resolveWorkspaceDir,
} from '@agent/agent-service';

import { runLocally } from './local-run';
import type { Install } from './runtime';

export type RunTarget = {
  kind: ModeName;
  workspaceRoot?: string;
  posture: RunPosture;
  query: string;
  /** Why the current folder is not used, when it was not. */
  refused?: string;
};

/**
 * What `pa run` works on: the folder it is started in, as `pa` itself does.
 * A folder too broad to work in (the user's home, a drive) is refused when it
 * was named, and answered without files when it is only where the user is.
 */
export async function runTarget(
  argv: string[],
  cwd: string,
  homedir: string,
): Promise<RunTarget> {
  const { values, positionals } = parseArgs({
    args: argv,
    options: {
      workspace: { type: 'string' },
      mode: { type: 'string' },
      ask: { type: 'boolean', default: false },
    },
    allowPositionals: true,
  });
  const { workspace, mode } = values;
  if (mode !== undefined && mode !== 'home' && mode !== 'workspace')
    throw new Error('--mode is home or workspace');
  const query = positionals.join(' ').trim();
  const home: RunTarget = { kind: 'home', posture: 'agent', query };
  if (mode === 'home' && workspace === undefined) return home;

  const folder = await resolveWorkspaceDir(workspace ?? cwd, homedir);
  if (folder.ok)
    return {
      kind: 'workspace',
      workspaceRoot: folder.root,
      posture: values.ask ? 'ask' : 'agent',
      query,
    };
  if (workspace !== undefined || mode === 'workspace')
    throw new Error(folder.error);
  return { ...home, refused: folder.error };
}

/** `agent run`: one isolated in-process run. From the agent home it takes only the Ollama key; there it writes only its trace. */
export async function runCommand(
  argv: string[],
  install: Install,
): Promise<number> {
  try {
    const config = loadConfig(process.env, os.homedir());
    const target = await runTarget(argv, process.cwd(), config.homedir);
    const { kind, workspaceRoot, posture } = target;
    const mode = modeForKind(kind);
    if (target.refused)
      console.log(`${target.refused} Answering without files.`);

    const query =
      target.query ||
      (kind === 'workspace'
        ? posture === 'ask'
          ? 'List the files in this workspace and say what the project appears to be. Do not edit.'
          : 'List the files in this workspace and say what the project appears to be.'
        : 'What is value of PI in 3 decimal places?');

    const callOptions = { temperature: mode.temperature };
    const modelCall: ModelCallFn = (model, msgs, t, onDelta) =>
      streamModelTurn(model, msgs, t, onDelta, callOptions);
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
    console.error(errorText(err));
    return 1;
  }
}
