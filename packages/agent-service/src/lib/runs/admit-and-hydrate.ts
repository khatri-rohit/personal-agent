/**
 * Validates a start-run request, loads thread state, and hydrates a runnable turn.
 */

import {
  errorText,
  HOME_MODE,
  imageAttachments,
  isOpenCode,
  isReadOnlyPosture,
  isWorkspaceKind,
  MIN_CONTEXT_WINDOW_TOKENS,
  normalizeRunPosture,
  parseContextWindowMode,
  providerRefusal,
  RUN_PAUSED_PREFIX,
  type ProviderId,
  type RevertResult,
  type StartRunRequest,
  type Thread,
} from '@agent/agent-models';
import {
  extraSkillRoots,
  getModelConfig,
  notConnected,
  type RunClaim,
  runWithSkillRoots,
} from '@agent/agent-core';

import { capacityPauseReason } from '../models/capacity';
import { isConnected } from '../models/connections';
import { resolveContextBudget } from '../models/model-runtime';
import { resolveModelSettings } from '../models/model-settings-store';
import type { AgentService } from '../service';
import { revertRuns } from '../threads/checkpoints';
import { fileMentionAdmissionError } from '../threads/workspace-files';
import {
  lastUserEnvelope,
  resolveRequestedSkills,
} from './run-context';
import { storeUploads } from './store-uploads';
import {
  reject,
  type HydratedRun,
  type StartRunRejected,
} from './start-run-types';

/**
 * Why this provider cannot run this model here, or null. OpenCode's model must
 * be on its list: the facts there (reasoning to send back, no temperature) are
 * what makes a call work, and what is not on it is free-tier or translated.
 */
async function providerProblem(
  service: AgentService,
  thread: Thread,
  provider: ProviderId,
  model: string,
): Promise<string | null> {
  const refusal = providerRefusal(provider, thread.kind ?? 'home');
  if (refusal) return refusal;
  if (!isConnected(service, provider)) return notConnected(provider);
  if (!isOpenCode(provider)) return null;
  try {
    await getModelConfig(model, provider);
    return null;
  } catch (error) {
    return errorText(error);
  }
}

/**
 * Refuse or land the user row. Returns a rejection or the hydrated tape
 * the later phases read. Does not claim the thread (startRun does).
 */
export async function admitAndHydrate(
  service: AgentService,
  request: StartRunRequest,
  claim: RunClaim,
): Promise<StartRunRejected | (HydratedRun & { ok: true })> {
  const runId = claim.runId;
  const accountKey = service.ollama.key();
  if (!(await claim.ready)) {
    return reject('busy', 'The previous run on this thread is still stopping');
  }

  const {
    threadId,
    message,
    rewindThroughSeq,
    model,
    webSearch,
    browser,
    thinking,
    posture: rawPosture,
    skills: rawSkills,
    contextWindowMode: rawWindowMode,
  } = request;
  const posture = normalizeRunPosture(rawPosture);

  const store = await service.threads();
  const found = store.getThread(threadId);
  if (!found) {
    return reject('not_found', 'Thread not found');
  }
  const windowMode = parseContextWindowMode(rawWindowMode);
  const thread =
    windowMode && windowMode !== (found.contextWindowMode ?? 'default')
      ? (store.updateThread(threadId, { contextWindowMode: windowMode }) ??
        found)
      : found;

  if (thread.parentThreadId) {
    return reject('invalid', 'Sub-agent threads are read-only');
  }

  if (isWorkspaceKind(thread.kind) && !thread.workspaceRoot) {
    return reject('invalid', 'workspace thread has no workspaceRoot');
  }

  const fileMentionError = await fileMentionAdmissionError(
    thread,
    message?.attachments,
  );
  if (fileMentionError) {
    return reject('invalid', fileMentionError);
  }

  const attachments = await storeUploads(
    store,
    threadId,
    message?.attachments ?? [],
  );
  if (typeof attachments === 'string') return reject('invalid', attachments);

  const compactRoot = isWorkspaceKind(thread.kind)
    ? thread.workspaceRoot
    : undefined;
  const checkpointRoot =
    isWorkspaceKind(thread.kind) &&
    thread.workspaceRoot &&
    !isReadOnlyPosture(posture)
      ? thread.workspaceRoot
      : null;

  const provider = request.provider ?? thread.provider ?? 'cloud';
  const useModel = model ?? thread.model ?? HOME_MODE.model;
  const refused = await providerProblem(service, thread, provider, useModel);
  if (refused) return reject('invalid', refused);
  const paused =
    provider === 'cloud'
      ? capacityPauseReason(accountKey)
      : null;
  if (paused) {
    return reject(
      'paused',
      `${RUN_PAUSED_PREFIX} ${paused}. Your message was not sent; send it again after the reset.`,
    );
  }

  let restore: RevertResult | undefined;
  if (rewindThroughSeq !== undefined) {
    if (request.restoreFiles && thread.workspaceRoot) {
      const cutRunIds = [
        ...new Set(
          (await store.readLedger(threadId, 0))
            .filter(
              (envelope) => envelope.seq > rewindThroughSeq && envelope.runId,
            )
            .map((envelope) => envelope.runId as string),
        ),
      ];
      if (cutRunIds.length > 0) {
        try {
          restore = await revertRuns({
            agentHome: service.home(),
            root: thread.workspaceRoot,
            runIds: cutRunIds,
          });
        } catch (error) {
          return reject(
            'invalid',
            `Files were not restored: ${errorText(error)} Nothing was changed; send again and keep the files to go on.`,
          );
        }
      }
    }
    await store.rewind(threadId, rewindThroughSeq);
    await service.learning.rewindCursor(threadId, rewindThroughSeq);
  }

  const ledgerBefore = await store.readLedger(threadId, 0);
  const isFirstUserTurn = ledgerBefore.length === 0 && Boolean(message);
  const priorUser = lastUserEnvelope(ledgerBefore);
  const skillRoots = extraSkillRoots(thread.workspaceRoot);
  const skillNames = runWithSkillRoots(skillRoots, () =>
    resolveRequestedSkills(
      rawSkills,
      message ? undefined : priorUser?.skills?.selected,
    ),
  );

  const modelSettings = await resolveModelSettings(
    service.home(),
    useModel,
    provider,
  );

  if (
    imageAttachments(message?.attachments).length > 0 ||
    ledgerBefore.some(
      (envelope) => imageAttachments(envelope.attachments).length > 0,
    )
  ) {
    try {
      const config = await getModelConfig(useModel, provider);
      if (!config.supportsVision) {
        return reject(
          'invalid',
          'This model does not support images. Pick a vision model.',
        );
      }
    } catch {}
  }

  const servedWindow = await resolveContextBudget(
    useModel,
    provider,
    thread.contextWindowMode,
  );
  if (servedWindow.budget.windowTokens < MIN_CONTEXT_WINDOW_TOKENS) {
    return reject(
      'invalid',
      servedWindow.source === 'served'
        ? `Local Ollama is serving ${useModel} with a ${servedWindow.budget.windowTokens.toLocaleString()}-token context; the agent needs at least ${MIN_CONTEXT_WINDOW_TOKENS.toLocaleString()}. Raise OLLAMA_CONTEXT_LENGTH on the daemon and restart it.`
        : `${useModel} has a ${servedWindow.budget.windowTokens.toLocaleString()}-token context; the agent needs at least ${MIN_CONTEXT_WINDOW_TOKENS.toLocaleString()}. Pick a model with a larger window.`,
    );
  }

  // The pair is saved together: a model name alone may mean another provider's model.
  if (thread.provider !== provider || thread.model !== useModel)
    store.updateThread(threadId, { model: useModel, provider });

  if (message) {
    await store.append({
      threadId,
      runId: null,
      record: { role: 'user', content: message.content },
      ...(attachments.length > 0 ? { attachments } : {}),
      skills: { selected: skillNames },
    });
  }

  const envelopes = await store.hydrateEnvelopes(threadId);
  if (envelopes.length === 0) {
    return reject('invalid', 'thread has no messages');
  }

  return {
    ok: true,
    runId,
    threadId,
    thread,
    store,
    posture,
    ...(restore ? { restore } : {}),
    skillRoots,
    skillNames,
    useModel,
    provider,
    modelSettings,
    compactRoot,
    checkpointRoot,
    envelopes,
    isFirstUserTurn,
    message,
    webSearch,
    browser,
    thinking,
    accountKey,
  };
}
