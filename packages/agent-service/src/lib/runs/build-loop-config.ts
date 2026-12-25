/**
 * Wires `LoopStartOptions` for a thread run from service config and prepared context.
 */

import {
  HOME_BROWSER_LIMITS,
  isOpenCode,
  isWorkspaceKind,
  runsInCloud,
  SYSTEM1_AUTO_THINKING,
} from '@agent/agent-models';
import {
  buildEffortPolicy,
  createStreamModelCall,
  createSubagentRunner,
  modelOwnsAuto,
  peekModelConfig,
  type RunClaim,
  webTrustFromLedger,
} from '@agent/agent-core';

import {
  capacityEnabled,
  capacitySnapshot,
  createCapacityGate,
  unseenAccountGate,
} from '../models/capacity';
import { createOpenCodeGate } from '../models/opencode-usage';
import { resolveCallOptions } from '../models/model-runtime';
import type { AgentService } from '../service';
import { threadTraceSink } from '../platform/trace-sink';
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
  const { thinking, useModel, provider, thread, store, threadId, runId } = run;

  const requestedThinking =
    typeof thinking === 'boolean' ||
    (typeof thinking === 'string' && thinking.length > 0)
      ? thinking
      : undefined;
  const call = {
    model: useModel,
    provider,
    conversationId: threadId,
    temperature: prepared.mode.temperature,
  };
  let callOptions = await resolveCallOptions({
    ...call,
    thinking:
      requestedThinking === SYSTEM1_AUTO_THINKING ? undefined : requestedThinking,
  });
  const modelConfig = peekModelConfig(useModel, provider) ?? null;
  if (
    requestedThinking === SYSTEM1_AUTO_THINKING &&
    modelConfig &&
    modelOwnsAuto(modelConfig)
  ) {
    callOptions = await resolveCallOptions({ ...call, thinking: requestedThinking });
  }
  const modelCall = createStreamModelCall(callOptions);
  const scorer = service.features.scorerReady() ? service.config.system1 : null;
  const effortPolicy = buildEffortPolicy(
    modelConfig,
    requestedThinking,
    system1EnforceAvailable(scorer, provider),
  );
  const system1 = system1PortForRun(
    scorer,
    provider,
    prepared.mode.limits.maxWallMs,
  );
  // Each provider's limits are its own: one that ran out never stops a run on another.
  const capacity = isOpenCode(provider)
    ? createOpenCodeGate(
        provider === 'opencode-go' ? () => service.openCode.goUsage() : undefined,
      )
    : provider === 'cloud' && capacityEnabled(run.accountKey)
      ? createCapacityGate(run.accountKey)
      : provider === 'local' && runsInCloud(provider, useModel)
        ? unseenAccountGate
        : undefined;
  const balanceBefore = isOpenCode(provider)
    ? null
    : capacitySnapshot(run.accountKey);
  const codeVersion = service.install.harnessVersion;
  const approvalRoot = thread.workspaceRoot;
  await store.sweepArtifacts(threadId, run.envelopes);

  return {
    system1,
    balanceBefore,
    startOptions: {
      model: useModel,
      provider,
      ...(modelConfig?.price ? { price: modelConfig.price } : {}),
      messages: prepared.messages,
      tools: prepared.tools,
      modelCall,
      ...(modelConfig ? { supportsVision: modelConfig.supportsVision } : {}),
      limits: prepared.mode.limits,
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
      ...(prepared.carriedCheck ? { carriedCheck: prepared.carriedCheck } : {}),
      ...(codeVersion ? { harnessVersion: codeVersion } : {}),
      modelSettings: run.modelSettings,
      ...(thread.workspaceRoot ? { workspaceRoot: thread.workspaceRoot } : {}),
      approvals: service.canApprove,
      ...(approvalRoot
        ? { approvalRules: () => service.approvals().rules(approvalRoot) }
        : {}),
      putBlob: (text) => store.putBlob(threadId, text),
      saveImage: (dataUrl) => store.putImage(threadId, dataUrl),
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
      readPlan: () => store.readPlan(threadId),
      ...(isWorkspaceKind(thread.kind) && thread.workspaceRoot
        ? {
            subagents: createSubagentRunner({
              runManager: service.runs,
              host: createSubagentHost({ store, provider }),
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
