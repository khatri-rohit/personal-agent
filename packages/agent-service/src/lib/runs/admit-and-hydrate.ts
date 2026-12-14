/**
 * Validates a start-run request, loads thread state, and hydrates a runnable turn.
 */

import type { RevertResult, StartRunRequest } from '@agent/agent-models';
import {
  HOME_MODE,
  imageAttachments,
  isReadOnlyPosture,
  isWorkspaceKind,
  MIN_CONTEXT_WINDOW_TOKENS,
  normalizeRunPosture,
  parseContextWindowMode,
  RUN_PAUSED_PREFIX,
} from '@agent/agent-models';
import {
  extraSkillRoots,
  getOllamaModelConfig,
  type RunClaim,
  runWithSkillRoots,
} from '@agent/agent-core';

import { capacityPauseReason } from '../models/capacity';
import { resolveContextBudget } from '../models/model-runtime';
import { resolveModelSettings } from '../models/model-settings-store';
import type { AgentService } from '../service';
import { revertRuns } from '../threads/checkpoints';
import { fileMentionAdmissionError } from '../threads/workspace-files';
import {
  endpointFromLocal,
  lastUserEnvelope,
  resolveRequestedSkills,
} from './run-context';
import {
  reject,
  type HydratedRun,
  type StartRunRejected,
} from './start-run-types';

/**
 * Refuse or land the user row. Returns a rejection or the hydrated tape
 * the later phases read. Does not claim the thread (startThreadRun does).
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
    local,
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

  const compactRoot = isWorkspaceKind(thread.kind)
    ? thread.workspaceRoot
    : undefined;
  const checkpointRoot =
    isWorkspaceKind(thread.kind) &&
    thread.workspaceRoot &&
    !isReadOnlyPosture(posture)
      ? thread.workspaceRoot
      : null;

  const paused =
    endpointFromLocal(local) === 'cloud'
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
            `Files were not restored: ${error instanceof Error ? error.message : String(error)} Nothing was changed; send again and keep the files to go on.`,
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

  const useModel = model ?? thread.model ?? HOME_MODE.model;
  const endpoint = endpointFromLocal(local);
  if (endpoint === 'cloud' && !service.ollama.status().cloud.connected) {
    return reject(
      'invalid',
      'Ollama Cloud is not connected. Add your API key under + → Provider.',
    );
  }
  const modelSettings = await resolveModelSettings(
    service.home(),
    useModel,
    endpoint,
  );

  if (
    imageAttachments(message?.attachments).length > 0 ||
    ledgerBefore.some(
      (envelope) => imageAttachments(envelope.attachments).length > 0,
    )
  ) {
    try {
      const config = await getOllamaModelConfig(useModel, endpoint);
      if (!config.supportsVision) {
        return reject(
          'invalid',
          'This model does not support images. Pick a vision model.',
        );
      }
    } catch {
      /* empty */
    }
  }

  const servedWindow = await resolveContextBudget(
    useModel,
    endpoint,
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

  if (message) {
    await store.append({
      threadId,
      runId: null,
      record: { role: 'user', content: message.content },
      ...(message.attachments?.length
        ? { attachments: message.attachments }
        : {}),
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
    endpoint,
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
