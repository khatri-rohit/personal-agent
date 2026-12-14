import {
  HOME_BROWSER_LIMITS,
  isPlanScoped,
  isWorkspaceKind,
  planHasOpenWork,
  SYSTEM1_AUTO_THINKING,
} from '@agent/agent-models';
import {
  buildEffortPolicy,
  createStreamModelCall,
  createSubagentRunner,
  modelOwnsAuto,
  peekOllamaModelConfig,
  type RunClaim,
  webTrustFromLedger,
} from '@agent/agent-core';

import {
  capacityEnabled,
  capacitySnapshot,
  createCapacityGate,
} from '../models/capacity';
import { resolveCallOptions } from '../models/model-runtime';
import type { AgentService } from '../service';
import { threadTraceSink } from '../platform/trace-sink.js';
import type { PrepareRunResult } from './run-context';
import type { HydratedRun } from './start-run-types';
import { createSubagentHost } from './subagent-host';
import { system1EnforceAvailable, system1PortForRun } from './system1-runtime';

type LoopBuilt = {
  startOptions: Parameters<RunClaim['start']>[0];
  system1: ReturnType<typeof system1PortForRun>;
  balanceBefore: ReturnType<typeof capacitySnapshot>;
};

/**
 * Model, thinking, System 1, capacity, and the options bag claim.start takes.
 * Does not write last-run, checkpoint, or load approvals: those are start
 * side effects, not loop config.
 */
export async function buildLoopConfig(
  service: AgentService,
  run: HydratedRun,
  prepared: PrepareRunResult,
): Promise<LoopBuilt> {
  const { thinking, useModel, endpoint, thread, store, threadId, runId } = run;

  // Auto (System 1) starts from the model's default; the router moves from
  // there. A model that lists its own `auto` level gets that value instead.
  // Same guard resolveCallOptions applies, so the policy baseline and the
  // closed-over reasoning_effort always agree.
  const requestedThinking =
    typeof thinking === 'boolean' ||
    (typeof thinking === 'string' && thinking.length > 0)
      ? thinking
      : undefined;
  let callOptions = await resolveCallOptions(
    useModel,
    requestedThinking === SYSTEM1_AUTO_THINKING ? undefined : requestedThinking,
    endpoint,
    prepared.mode.temperature,
  );
  // Cached by resolveCallOptions; never refetched here, so a failed
  // /api/show costs nothing extra (the run then uses a fixed policy).
  const modelConfig = peekOllamaModelConfig(useModel, endpoint) ?? null;
  if (
    requestedThinking === SYSTEM1_AUTO_THINKING &&
    modelConfig &&
    modelOwnsAuto(modelConfig)
  ) {
    callOptions = await resolveCallOptions(
      useModel,
      requestedThinking,
      endpoint,
      prepared.mode.temperature,
    );
  }
  const modelCall = createStreamModelCall(callOptions);
  const scorer = service.features.scorerReady() ? service.config.system1 : null;
  const effortPolicy = buildEffortPolicy(
    modelConfig,
    requestedThinking,
    system1EnforceAvailable(scorer, endpoint),
  );
  const system1 = system1PortForRun(
    scorer,
    endpoint,
    prepared.mode.limits.maxWallMs,
  );
  // Cloud runs share one account: pause on a spent session/week instead of
  // erroring, and steer tighter when behind even weekly pace.
  const capacity =
    endpoint === 'cloud' && capacityEnabled(run.accountKey)
      ? createCapacityGate(run.accountKey)
      : undefined;
  const balanceBefore = capacitySnapshot(run.accountKey);
  const codeVersion = service.install.harnessVersion;
  const approvalRoot = thread.workspaceRoot;
  await store.sweepArtifacts(threadId, run.envelopes);

  return {
    system1,
    balanceBefore,
    startOptions: {
      model: useModel,
      messages: prepared.messages,
      tools: prepared.tools,
      modelCall,
      ...(modelConfig ? { supportsVision: modelConfig.supportsVision } : {}),
      limits: prepared.mode.limits,
      // Workspace limits are far above what a browser task needs.
      ...(run.browser === true && prepared.mode.name === 'home'
        ? { browserLimits: HOME_BROWSER_LIMITS }
        : {}),
      mode: prepared.mode.name,
      posture: prepared.posture,
      estimatedPromptTokens: prepared.report.occupiedTokens,
      contextReport: prepared.report,
      contextBudget: prepared.report.budget,
      flags: prepared.flags,
      ...(prepared.proof && prepared.proof.commands.length > 0
        ? { proof: prepared.proof }
        : {}),
      ...(codeVersion ? { harnessVersion: codeVersion } : {}),
      modelSettings: run.modelSettings,
      ...(thread.workspaceRoot ? { workspaceRoot: thread.workspaceRoot } : {}),
      // The service answers spawn approvals (the isolated CLI run cannot:
      // its ask-tier spawns are refused, fail closed). Rules are read live.
      approvals: true,
      ...(approvalRoot
        ? { approvalRules: () => service.approvals().rules(approvalRoot) }
        : {}),
      putBlob: (text) => store.putBlob(threadId, text),
      saveImage: (dataUrl) => store.putImage(threadId, dataUrl),
      // Every model call's exact input/output, for the eval viewer. Off unless AGENT_RECORD_MODEL_CALLS=1.
      recordCalls: service.config.recordModelCalls,
      readBlob: (sha256, offset, length) =>
        store.readBlobText(threadId, sha256, offset, length),
      onMessage: async (record, meta) => {
        if (record.role === 'system') return;
        await store.append({
          threadId,
          runId,
          record,
          ...(meta ? { meta } : {}),
        });
      },
      hasOpenPlanWork: async () =>
        planHasOpenWork(await store.readPlan(threadId)),
      isPlanScoped: async () => isPlanScoped(await store.readPlan(threadId)),
      // The loop binds the runner to this run (signal, budget, capabilities).
      ...(isWorkspaceKind(thread.kind) && thread.workspaceRoot
        ? {
            subagents: createSubagentRunner({
              runManager: service.runs,
              host: createSubagentHost({
                store,
                endpoint,
                modelSettings: run.modelSettings,
                accountKey: run.accountKey,
              }),
            }),
          }
        : {}),
      trace: threadTraceSink(store, threadId),
      ...(run.skillNames.length > 0 ? { pinnedSkills: run.skillNames } : {}),
      ...(run.skillRoots.length > 0 ? { skillRoots: run.skillRoots } : {}),
      ...(capacity ? { capacity } : {}),
      ...(system1 ? { system1 } : {}),
      effortPolicy,
      webTrust: webTrustFromLedger(run.envelopes),
    },
  };
}
