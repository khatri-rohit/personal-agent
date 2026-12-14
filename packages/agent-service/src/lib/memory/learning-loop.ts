/**
 * Idle-timer driven memory review for threads after runs settle.
 */

import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ChatCompletionCreateParamsNonStreaming } from 'openai/resources/chat/completions';

import {
  isWorkspaceKind,
  type OllamaEndpoint,
  type ResolvedModelSettings,
  type SideCallThinking,
} from '@agent/agent-models';
import {
  buildReviewMessages,
  gateMemoryOps,
  getClient,
  getOllamaModelConfig,
  newUserTurns,
  parseReviewProposals,
  sideCallReasoningEffort,
} from '@agent/agent-core';

import { sideCallBudget } from '../models/model-settings-store';
import { writeFileAtomic } from '../platform/atomic-write';
import type { ServiceCore } from '../service';


const MIN_NEW_USER_TURNS = 2;

type ReviewInput = {
  threadId: string;
  model: string;
  endpoint: OllamaEndpoint;
  modelSettings?: ResolvedModelSettings;
};

export type LearningLoop = {
  rewindCursor(threadId: string, keepThroughSeq: number): Promise<void>;
  schedule(input: ReviewInput & { enabled: boolean }): void;
  cancel(threadId: string): void;
};

function reviewModelFor(
  model: string,
  modelSettings: ResolvedModelSettings | undefined,
): string {
  const summary = modelSettings?.roles.summary;
  return summary && summary.source !== 'default' ? summary.model : model;
}

async function reviewThinking(
  model: string,
  endpoint: OllamaEndpoint,
  thinking: SideCallThinking,
): Promise<string | undefined> {
  try {
    const config = await getOllamaModelConfig(model, endpoint);
    return sideCallReasoningEffort(config, thinking);
  } catch {
    return undefined;
  }
}

export function createLearningLoop(service: ServiceCore): LearningLoop {
  const timers = new Map<string, NodeJS.Timeout>();


  function reviewedPath(threadId: string): string {
    return path.join(service.home(), 'learning', `${threadId}.json`);
  }

  async function readReviewedSeq(threadId: string): Promise<number> {
    try {
      const raw = JSON.parse(await readFile(reviewedPath(threadId), 'utf8')) as { throughSeq?: unknown };
      return typeof raw.throughSeq === 'number' ? raw.throughSeq : 0;
    } catch {
      return 0;
    }
  }

  async function writeReviewedSeq(threadId: string, throughSeq: number): Promise<void> {
    const target = reviewedPath(threadId);
    await mkdir(path.dirname(target), { recursive: true });
    await writeFileAtomic(target, JSON.stringify({ throughSeq }));
  }

  async function reviewThread(input: ReviewInput): Promise<void> {
    const store = await service.threads();
    const thread = store.getThread(input.threadId);
    if (!thread || thread.parentThreadId) return;
    const afterSeq = await readReviewedSeq(input.threadId);
    const envelopes = await store.readLedger(input.threadId, 0);
    const lastSeq = envelopes.at(-1)?.seq ?? 0;
    if (lastSeq <= afterSeq || newUserTurns(envelopes, afterSeq) < MIN_NEW_USER_TURNS) return;

    const workspaceRoot = isWorkspaceKind(thread.kind) ? thread.workspaceRoot : undefined;
    const memory = service.memory();
    const files = await memory.read(workspaceRoot);
    const model = reviewModelFor(input.model, input.modelSettings);
    const thinking = input.modelSettings?.thinking.learningReview ?? 'off';
    const reasoningEffort = await reviewThinking(model, input.endpoint, thinking);
    const budget = sideCallBudget(thinking);
    const completion = await getClient(input.endpoint).chat.completions.create(
      {
        model,
        messages: buildReviewMessages({ envelopes, afterSeq, memory: files }),
        max_tokens: budget.maxTokens,
        temperature: 0.2,
        ...(reasoningEffort !== undefined ? { reasoning_effort: reasoningEffort } : {}),
      } as ChatCompletionCreateParamsNonStreaming,
      { signal: AbortSignal.timeout(budget.timeoutMs) },
    );
    const proposals = parseReviewProposals(completion.choices[0]?.message?.content ?? '', {
      threadId: input.threadId,
      seq: lastSeq,
    });

    const pending = await memory.listPending();
    const gated = gateMemoryOps(files, proposals);
    let staged = 0;
    for (const result of gated) {
      if (result.verdict === 'reject') continue;
      const content = result.op.content?.trim();
      if (pending.some((op) => op.content?.trim() === content)) continue;
      await memory.stage(result.op, workspaceRoot);
      staged += 1;
    }
    await writeReviewedSeq(input.threadId, lastSeq);
    if (staged > 0) {
      console.info(`[learning] ${input.threadId}: ${staged} memory suggestion(s) staged for approval`);
    }
  }

  async function rewindCursor(threadId: string, keepThroughSeq: number): Promise<void> {
    const reviewed = await readReviewedSeq(threadId);
    if (reviewed > keepThroughSeq) await writeReviewedSeq(threadId, keepThroughSeq);
  }

  function schedule(input: ReviewInput & { enabled: boolean }): void {
    if (!input.enabled) return;
    const existing = timers.get(input.threadId);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      timers.delete(input.threadId);
      if (service.runs.activeRun(input.threadId)) {
        schedule(input);
        return;
      }
      reviewThread(input).catch((error: unknown) => {
        console.warn(
          `[learning] review of ${input.threadId} failed:`,
          error instanceof Error ? error.message : error,
        );
      });
    }, service.config.learningIdleMs);
    timer.unref();
    timers.set(input.threadId, timer);
  }

  function cancel(threadId: string): void {
    const timer = timers.get(threadId);
    if (timer) {
      clearTimeout(timer);
      timers.delete(threadId);
    }
  }

  return { rewindCursor, schedule, cancel };
}
