/**
 * Between-run and pre-run ledger compaction with model summarization.
 */

import {
  compactionMarks,
  restoreFilesTokens,
  type ContextReport,
  type HarnessFlags,
  type LedgerEnvelope,
  type ProviderId,
  type SideCallSettings,
  type Snapshot,
  type ContextBudget,
} from '@agent/agent-models';
import {
  acceptSectionedSummary,
  buildExtractiveSnapshot,
  buildSummaryMessages,
  changedFilesThrough,
  foldedTranscript,
  planCompaction,
  readRestoredFiles,
  traceCompactionEvent,
  type ChangedFile,
  type RunManager,
} from '@agent/agent-core';

import { askSummaryModel } from '../models/side-call';
import { threadTraceSink } from '../platform/trace-sink';
import type { ThreadStore } from '../threads/thread-store';

async function sectionedSummary(input: {
  home: string;
  threadId: string;
  model: string;
  provider: ProviderId;
  budget: ContextBudget;
  envelopes: LedgerEnvelope[];
  throughSeq: number;
  previous: Snapshot | null;
  modelSettings: SideCallSettings | undefined;
  changed: readonly ChangedFile[];
}): Promise<string | null> {
  try {
    const marks = compactionMarks(input.budget);
    const reply = await askSummaryModel({
      home: input.home,
      use: 'summary',
      runModel: input.model,
      provider: input.provider,
      threadId: input.threadId,
      modelSettings: input.modelSettings,
      messages: buildSummaryMessages(input),
      maxTokens: Math.min(
        marks.to,
        Math.max(0, input.budget.windowTokens - marks.at),
      ),
    });
    return acceptSectionedSummary(reply, input.throughSeq, input.changed);
  } catch (error) {
    console.warn(
      '[compaction] sectioned summary failed, keeping the extractive one:',
      error instanceof Error ? error.message : error,
    );
    return null;
  }
}

/**
 * Write the snapshot core's compaction decision asks for (see planCompaction).
 * Returns it, or null when nothing was compacted. Runs after every run that
 * was not cancelled and, for an oversized start, before one. The brief is
 * always extractive; the summary is sectioned when the flag is on and the
 * model call succeeds. In a Workspace thread (`workspaceRoot`), the files
 * the compacted turns changed go back in as their current contents, within
 * `restoreFilesTokens`: the compaction breaks the cache anyway, and the
 * agent then edits them without reading them again.
 */
export async function compactThread(input: {
  store: ThreadStore;
  threadId: string;
  model: string;
  provider: ProviderId;
  flags: HarnessFlags;
  envelopes: LedgerEnvelope[];
  report: ContextReport;
  modelSettings?: SideCallSettings;
  workspaceRoot?: string;
  onStart?: () => void;
}): Promise<Snapshot | null> {
  const { store, envelopes } = input;
  const throughSeq = planCompaction(envelopes, input.report);
  if (throughSeq == null) return null;
  const existing = await store.readSnapshot(input.threadId);
  if (existing && existing.throughSeq >= throughSeq) return null;
  input.onStart?.();

  const changed = changedFilesThrough(envelopes, throughSeq);
  const extractive = buildExtractiveSnapshot({
    threadId: input.threadId,
    model: input.model,
    envelopes,
    throughSeq,
  });
  const sectioned = input.flags.sectionedSummary
    ? await sectionedSummary({
        home: store.home,
        threadId: input.threadId,
        model: input.model,
        provider: input.provider,
        budget: input.report.budget,
        envelopes,
        throughSeq,
        previous: existing,
        modelSettings: input.modelSettings,
        changed,
      })
    : null;
  const files = await readRestoredFiles(
    input.workspaceRoot,
    changed.map((file) => file.path),
    restoreFilesTokens(input.report.budget),
  );
  let transcriptSha: string | undefined;
  try {
    transcriptSha = await store.putBlob(
      input.threadId,
      foldedTranscript(envelopes, throughSeq),
    );
  } catch (error) {
    console.warn(
      '[compaction] transcript blob failed:',
      error instanceof Error ? error.message : error,
    );
  }
  const snapshot: Snapshot = {
    ...(sectioned
      ? { ...extractive, summary: sectioned, promptVersion: 'sectioned-v1' }
      : extractive),
    ...(transcriptSha ? { transcriptSha } : {}),
    ...(files.length > 0 ? { files } : {}),
  };
  await store.writeSnapshot(input.threadId, snapshot);
  return snapshot;
}

export function emitCompacted(
  runs: Pick<RunManager, 'publish'>,
  store: ThreadStore,
  runId: string,
  threadId: string,
  snapshot: Snapshot,
): void {
  runs.publish(runId, {
    type: 'context.compacted',
    runId,
    threadId,
    throughSeq: snapshot.throughSeq,
    brief: snapshot.brief,
    summary: snapshot.summary,
    createdAt: snapshot.createdAt,
  });
  threadTraceSink(
    store,
    threadId,
  )(traceCompactionEvent({ runId, threadId, snapshot }));
}

/**
 * After a run: compact when the run's own closing report (the context after
 * its final answer) is over the threshold. No re-assembly: the next run's
 * pre-run pass catches anything this estimate misses.
 */
export async function maybeCompactThread(input: {
  runs: Pick<RunManager, 'publish'>;
  store: ThreadStore;
  threadId: string;
  runId: string;
  model: string;
  provider: ProviderId;
  flags: HarnessFlags;
  report: ContextReport;
  modelSettings?: SideCallSettings;
  workspaceRoot?: string;
}): Promise<void> {
  if (!input.report.needsCompaction) return;
  const { runs, store, threadId, runId } = input;
  const snapshot = await compactThread({
    store,
    threadId,
    model: input.model,
    provider: input.provider,
    flags: input.flags,
    envelopes: await store.hydrateEnvelopes(threadId),
    report: input.report,
    modelSettings: input.modelSettings,
    ...(input.workspaceRoot ? { workspaceRoot: input.workspaceRoot } : {}),
    onStart: () =>
      runs.publish(runId, { type: 'context.compacting', runId, threadId }),
  });
  if (snapshot) emitCompacted(runs, store, runId, threadId, snapshot);
}
