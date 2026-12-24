/** `run` CLI: one isolated workspace or home run in this terminal. */
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import {
  errorText,
  isOpenCode,
  modeForKind,
  parseProviderId,
  PROVIDER_IDS,
  PROVIDER_NAMES,
  providerRefusal,
  totalRunUsage,
  type ModeName,
  type ProviderId,
  type RunPosture,
} from '@agent/agent-models';
import {
  createStreamModelCall,
  getModelConfig,
  notConnected,
  consoleTrace,
  teeTrace,
} from '@agent/agent-core';
import {
  connectProviders,
  createJsonlTraceSink,
  createOpenCodeGate,
  loadConfig,
  resolveCallOptions,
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
  provider: ProviderId;
  /** Without one: the mode's own, an Ollama Cloud model. */
  model?: string;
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
      provider: { type: 'string' },
      model: { type: 'string' },
    },
    allowPositionals: true,
  });
  const { workspace, mode } = values;
  if (mode !== undefined && mode !== 'home' && mode !== 'workspace')
    throw new Error('--mode is home or workspace');
  const provider = parseProviderId(values.provider ?? 'cloud');
  if (!provider)
    throw new Error(`--provider is one of: ${PROVIDER_IDS.join(', ')}`);
  const model = values.model?.trim();
  if (provider !== 'cloud' && !model)
    throw new Error(`--provider ${provider} needs --model <id>`);
  const asked = {
    query: positionals.join(' ').trim(),
    provider,
    ...(model ? { model } : {}),
  };
  const home: RunTarget = { kind: 'home', posture: 'agent', ...asked };
  if (mode === 'home' && workspace === undefined) return home;

  const folder = await resolveWorkspaceDir(workspace ?? cwd, homedir);
  if (folder.ok)
    return {
      kind: 'workspace',
      workspaceRoot: folder.root,
      posture: values.ask ? 'ask' : 'agent',
      ...asked,
    };
  if (workspace !== undefined || mode === 'workspace')
    throw new Error(folder.error);
  return { ...home, refused: folder.error };
}

/** `agent run`: one isolated in-process run. From the agent home it takes only the provider's key; there it writes only its trace. */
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

    const { provider } = target;
    const refusal = providerRefusal(provider, kind);
    if (refusal) throw new Error(refusal);
    const model = target.model ?? mode.model;
    const home = resolveHome(config);
    const { openCode } = connectProviders(
      config,
      home,
      install.build?.version ?? null,
    );
    if (isOpenCode(provider) && !openCode.key())
      throw new Error(notConnected(provider));
    const facts = isOpenCode(provider)
      ? await getModelConfig(model, provider)
      : null;
    const callOptions = facts
      ? await resolveCallOptions({
          model,
          provider,
          conversationId: randomUUID(),
          thinking: undefined,
          temperature: mode.temperature,
        })
      : { provider, temperature: mode.temperature };
    const tracesDir = path.join(home, 'traces');

    console.log(`Profile: ${mode.name} / ${posture} (streaming)`);
    if (target.model) console.log(`Model: ${model} on ${PROVIDER_NAMES[provider]}`);
    if (workspaceRoot) console.log(`Workspace: ${workspaceRoot}`);
    console.log('================================================');

    const { result, outcome } = await runLocally({
      query,
      mode,
      posture,
      model,
      provider,
      modelCall: createStreamModelCall(callOptions),
      ...(facts?.price ? { price: facts.price } : {}),
      ...(isOpenCode(provider)
        ? {
            capacity: createOpenCodeGate(
              provider === 'opencode-go'
                ? () => openCode.goUsage()
                : undefined,
            ),
          }
        : {}),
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
    if (result.limitReason) console.log(`Stopped: ${result.limitReason}`);
    const { cost } = totalRunUsage(result.usage);
    if (cost)
      console.log(
        `Cost: $${cost.chargedUsd.toFixed(4)} charged, $${cost.listUsd.toFixed(4)} at list price`,
      );
    return 0;
  } catch (err) {
    console.error(errorText(err));
    return 1;
  }
}
