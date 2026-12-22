/**
 * Idle-timer driven memory review for threads after runs settle.
 */

import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import {
  isWorkspaceKind,
  type OllamaEndpoint,
  type ResolvedModelSettings,
} from '@agent/agent-models';
import {
  buildReviewMessages,
  gateMemoryOps,
  newUserTurns,
  parseReviewProposals,
  type RunManager,
} from '@agent/agent-core';

import type { AgentConfig } from '../config';
import { askSummaryModel } from '../models/side-call';
import { writeFileAtomic } from '../platform/atomic-write';
import type { ThreadStore } from '../threads/thread-store';
import type { MemoryStore } from './memory-store';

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

/** The parts of the service a review reads and writes. */
type LearningHost = {
  config: Pick<AgentConfig, 'learningIdleMs'>;
  runs: Pick<RunManager, 'activeRun'>;
  home(): string;
  threads(): Promise<ThreadStore>;
  memory(): MemoryStore;
};

export function createLearningLoop(service: LearningHost): LearningLoop {
  const timers = new Map<string, NodeJS.Timeout>();

  function reviewedPath(threadId: string): string {
    return path.join(service.home(), 'learning', `${threadId}.json`);
  }

  async function readReviewedSeq(threadId: string): Promise<number> {
    try {
      const raw = JSON.parse(
        await readFile(reviewedPath(threadId), 'utf8'),
      ) as { throughSeq?: unknown };
      return typeof raw.throughSeq === 'number' ? raw.throughSeq : 0;
    } catch {
      return 0;
    }
  }

  async function writeReviewedSeq(
    threadId: string,
    throughSeq: number,
  ): Promise<void> {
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
    if (
      lastSeq <= afterSeq ||
      newUserTurns(envelopes, afterSeq) < MIN_NEW_USER_TURNS
    )
      return;

    const workspaceRoot = isWorkspaceKind(thread.kind)
      ? thread.workspaceRoot
      : undefined;
    const memory = service.memory();
    const files = await memory.read(workspaceRoot);
    const reply = await askSummaryModel({
      use: 'learningReview',
      runModel: input.model,
      endpoint: input.endpoint,
      modelSettings: input.modelSettings,
      messages: buildReviewMessages({ envelopes, afterSeq, memory: files }),
    });
    const proposals = parseReviewProposals(reply, {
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
      console.info(
        `[learning] ${input.threadId}: ${staged} memory suggestion(s) staged for approval`,
      );
    }
  }

  async function rewindCursor(
    threadId: string,
    keepThroughSeq: number,
  ): Promise<void> {
    const reviewed = await readReviewedSeq(threadId);
    if (reviewed > keepThroughSeq)
      await writeReviewedSeq(threadId, keepThroughSeq);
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
