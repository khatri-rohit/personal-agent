/**
 * Estimates token usage for a draft send without starting a run.
 */

import {
  HOME_MODE,
  parseRunDraft,
  type ContextReport,
  type LedgerEnvelope,
  type MessageAttachment,
  type SentAttachment,
} from '@agent/agent-models';
import { extraSkillRoots, runWithSkillRoots } from '@agent/agent-core';

import { ServiceError } from '../errors';
import type { AgentService } from '../service';
import {
  DRAFT_THREAD_ID,
  prepareRun,
  resolveRequestedSkills,
} from './run-context';

/** An unsent file has no reference yet, and its one line is not worth storing it for. */
function isStored(item: SentAttachment): item is MessageAttachment {
  return !('text' in item);
}

type ContextEstimate = {
  estimatedPromptTokens: number;
  contextLength: number;
  source: 'estimate';
  contextReport: ContextReport;
};

/**
 * What a run would send, without starting one: the same assembler as a run
 * (host ledger, memory files, skills, the optional draft). `body` is the
 * request as sent; unknown thread → not_found, a bad field → invalid.
 */
export async function estimateContext(
  service: AgentService,
  body: unknown,
): Promise<ContextEstimate> {
  const draft = parseRunDraft(body);
  if (typeof draft === 'string') throw new ServiceError('invalid', draft);

  const store = await service.threads();
  let envelopes: LedgerEnvelope[] = [];
  const id = draft.threadId ?? DRAFT_THREAD_ID;
  const thread = id === DRAFT_THREAD_ID ? undefined : store.getThread(id);
  if (id !== DRAFT_THREAD_ID) {
    if (!thread) throw new ServiceError('not_found', 'Thread not found');
    envelopes = await store.hydrateEnvelopes(id);
  }

  const useModel = draft.model ?? thread?.model ?? HOME_MODE.model;
  const skillRoots = extraSkillRoots(thread?.workspaceRoot);
  const { report } = await runWithSkillRoots(skillRoots, () => {
    const trimmed = draft.draft?.trim() ?? '';
    const selected = resolveRequestedSkills(draft.skills);
    const attachments = (draft.attachments ?? []).filter(isStored);
    if (trimmed || attachments.length > 0 || selected.length > 0) {
      envelopes = [
        ...envelopes,
        {
          v: 1,
          seq: (envelopes.at(-1)?.seq ?? 0) + 1,
          ts: new Date().toISOString(),
          threadId: id,
          runId: null,
          record: { role: 'user', content: trimmed },
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(selected.length > 0 ? { skills: { selected } } : {}),
        },
      ];
    }
    return prepareRun(service, {
      threadId: id,
      thread,
      webSearch: draft.webSearch,
      browser: draft.browser,
      posture: draft.posture,
      lastUserSeq: store.lastUserSeq(envelopes) ?? 0,
      envelopes,
      model: useModel,
      ...(draft.provider ? { provider: draft.provider } : {}),
      ...(draft.contextWindowMode
        ? { contextWindowMode: draft.contextWindowMode }
        : {}),
    });
  });

  return {
    estimatedPromptTokens: report.occupiedTokens,
    contextLength: report.budget.windowTokens,
    source: 'estimate' as const,
    contextReport: report,
  };
}
