/**
 * The facade over one thread store: the catalog (SQL), the ledger (JSONL),
 * and the per-thread files (artifacts). Callers use this; the three modules
 * behind it are the seams.
 */

import { randomUUID } from 'node:crypto';

import {
  envelopeToChatMessage,
  envelopeToUiMessage,
  isWorkspaceKind,
  normalizeThreadKind,
  selectPlanForRewind,
  type ChatMessage,
  type ContextWindowMode,
  type LedgerAppendMeta,
  type LedgerEnvelope,
  type LedgerRecord,
  type Message,
  type MessageAttachment,
  type ProviderId,
  type QueuedMessage,
  type RunTaskRecord,
  type Snapshot,
  type Thread,
  type ThreadKind,
  type ThreadLastRun,
  type ThreadPlan,
  type ThreadSpace,
  type ToolArtifact,
} from '@agent/agent-models';
import type { SessionSearchHit } from '@agent/agent-core';

import { LedgerLog, ledgerArtifacts } from './ledger-log';
import { ThreadArtifacts } from './thread-artifacts';
import {
  openThreadCatalog,
  type ThreadCatalog,
  type ThreadListFilter,
  type ThreadPage,
} from './thread-catalog';

export { InvalidThreadCursorError } from './thread-catalog';
export type { ThreadListFilter, ThreadPage } from './thread-catalog';

type AppendInput = {
  threadId: string;
  runId: string | null;
  record: LedgerRecord;
  attachments?: MessageAttachment[];
  meta?: LedgerAppendMeta;
  skills?: { selected: string[] };
};

const BLOB_INLINE_MAX = 8 * 1024;

export class ThreadStore {
  readonly home: string;
  private readonly catalog: ThreadCatalog;
  private readonly ledger: LedgerLog;
  private readonly artifacts: ThreadArtifacts;

  constructor(home: string, catalog: ThreadCatalog) {
    this.home = home;
    this.catalog = catalog;
    this.ledger = new LedgerLog(home, (threadId, seq) =>
      catalog.setLastSeq(threadId, seq),
    );
    this.artifacts = new ThreadArtifacts(home);
  }

  close(): void {
    this.catalog.close();
  }

  listThreads(filter?: {
    kind?: ThreadKind;
    workspaceRoot?: string;
    includeSubagents?: boolean;
  }): Thread[] {
    return this.catalog.listThreads(filter);
  }

  listThreadPage(filter: ThreadListFilter = {}): ThreadPage {
    return this.catalog.listThreadPage(filter);
  }

  listThreadSpaces(): ThreadSpace[] {
    return this.catalog.listThreadSpaces();
  }

  getThread(id: string): Thread | undefined {
    return this.catalog.getThread(id);
  }

  async createThread(
    model: string,
    title = 'New Chat',
    options?: {
      provider?: ProviderId;
      kind?: ThreadKind;
      workspaceRoot?: string;
      parentThreadId?: string;
      parentRunId?: string;
      subagentProfile?: string;
    },
  ): Promise<Thread> {
    const id = randomUUID();
    const now = new Date().toISOString();
    const kind: ThreadKind = normalizeThreadKind(options?.kind);
    const workspaceRoot =
      isWorkspaceKind(kind) && options?.workspaceRoot
        ? options.workspaceRoot
        : null;
    await this.artifacts.initThread(id);
    this.catalog.insertThread({
      id,
      title,
      model,
      ...(options?.provider ? { provider: options.provider } : {}),
      createdAt: now,
      kind,
      workspaceRoot,
      ...(options?.parentThreadId ? { parentThreadId: options.parentThreadId } : {}),
      ...(options?.parentRunId ? { parentRunId: options.parentRunId } : {}),
      ...(options?.subagentProfile ? { subagentProfile: options.subagentProfile } : {}),
    });
    return {
      id,
      title,
      model,
      ...(options?.provider ? { provider: options.provider } : {}),
      createdAt: now,
      updatedAt: now,
      pinned: false,
      kind,
      ...(workspaceRoot ? { workspaceRoot } : {}),
      ...(options?.parentThreadId ? { parentThreadId: options.parentThreadId } : {}),
      ...(options?.parentRunId ? { parentRunId: options.parentRunId } : {}),
    };
  }

  updateThread(
    id: string,
    changes: {
      title?: string;
      model?: string;
      provider?: ProviderId;
      pinned?: boolean;
      kind?: ThreadKind;
      workspaceRoot?: string | null;
      contextWindowMode?: ContextWindowMode;
    },
  ): Thread | undefined {
    return this.catalog.updateThread(id, changes);
  }

  subagentProfile(id: string): string | undefined {
    return this.catalog.subagentProfile(id);
  }

  /** The sub-agent threads of a thread. */
  childThreadIds(parentThreadId: string): string[] {
    return this.catalog.childThreads(parentThreadId).map((row) => row.id);
  }

  async deleteChildThreads(
    parentThreadId: string,
    select?: (child: { parentRunId?: string; createdAt: string }) => boolean,
  ): Promise<void> {
    for (const row of this.catalog.childThreads(parentThreadId)) {
      if (
        select &&
        !select({
          ...(row.parentRunId ? { parentRunId: row.parentRunId } : {}),
          createdAt: row.createdAt,
        })
      ) {
        continue;
      }
      await this.deleteThread(row.id);
    }
  }

  async deleteThread(id: string): Promise<boolean> {
    if (!this.catalog.getThread(id)) return false;
    await this.deleteChildThreads(id);
    await this.artifacts.removeThread(id);
    this.catalog.deleteThreadRows(id);
    this.ledger.forget(id);
    return true;
  }

  append(input: AppendInput): Promise<LedgerEnvelope> {
    return this.ledger.serialize(input.threadId, () => this.appendUnlocked(input));
  }

  readLedger(threadId: string, fromSeq = 0): Promise<LedgerEnvelope[]> {
    return this.ledger.read(threadId, fromSeq);
  }

  readBlob(threadId: string, sha256: string): Promise<Buffer> {
    return this.artifacts.readBlob(threadId, sha256);
  }

  readBlobText(
    threadId: string,
    sha256: string,
    offset?: number,
    length?: number,
  ): Promise<string> {
    return this.artifacts.readBlobText(threadId, sha256, offset, length);
  }

  rewind(threadId: string, keepThroughSeq: number): Promise<void> {
    return this.ledger.serialize(threadId, () =>
      this.rewindUnlocked(threadId, keepThroughSeq),
    );
  }

  async hydrateToolContent(
    threadId: string,
    envelope: LedgerEnvelope,
  ): Promise<string | undefined> {
    if (!envelope.contentBlob) return undefined;
    const buf = await this.artifacts.readBlob(threadId, envelope.contentBlob);
    return buf.toString('utf8');
  }

  async hydrateEnvelopes(threadId: string): Promise<LedgerEnvelope[]> {
    const envelopes = await this.readLedger(threadId, 0);
    const hydrated: LedgerEnvelope[] = [];
    for (const envelope of envelopes) {
      const toolContent = await this.hydrateToolContent(threadId, envelope);
      if (!toolContent || envelope.record.role !== 'tool') {
        hydrated.push(envelope);
        continue;
      }
      hydrated.push({
        ...envelope,
        record: { ...envelope.record, content: toolContent },
      });
    }
    return hydrated;
  }

  /** Every ledger row as a message, with each tool result's blob content put back. */
  private async toMessages<T>(
    threadId: string,
    toMessage: (envelope: LedgerEnvelope, toolContent: string | undefined) => T | null,
  ): Promise<T[]> {
    const envelopes = await this.readLedger(threadId, 0);
    const messages: T[] = [];
    for (const envelope of envelopes) {
      const message = toMessage(
        envelope,
        (await this.hydrateToolContent(threadId, envelope)) || undefined,
      );
      if (message) messages.push(message);
    }
    return messages;
  }

  toChatMessages(threadId: string): Promise<ChatMessage[]> {
    return this.toMessages(threadId, envelopeToChatMessage);
  }

  toUiMessages(threadId: string): Promise<Message[]> {
    return this.toMessages(threadId, envelopeToUiMessage);
  }

  searchMessages(
    query: string,
    options: { excludeThreadId?: string; limit: number },
  ): SessionSearchHit[] {
    return this.catalog.searchMessages(query, options);
  }

  async backfillSearchIndex(): Promise<void> {
    await this.catalog.backfillSearchIndex((threadId) =>
      this.ledger.read(threadId, 0),
    );
  }

  lastUserSeq(envelopes: LedgerEnvelope[]): number | undefined {
    for (let i = envelopes.length - 1; i >= 0; i--) {
      if (envelopes[i].record.role === 'user') return envelopes[i].seq;
    }
    return undefined;
  }

  private async appendUnlocked(input: AppendInput): Promise<LedgerEnvelope> {
    if (!this.catalog.getThread(input.threadId)) {
      throw new Error(`Thread not found: ${input.threadId}`);
    }

    await this.ledger.ensureHead(input.threadId);
    const seq = this.ledger.head(input.threadId) + 1;

    let record = input.record;
    let contentBlob: string | undefined;

    if (record.role === 'tool' && record.content.length > BLOB_INLINE_MAX) {
      contentBlob = await this.artifacts.putBlob(input.threadId, record.content);
      record = {
        ...record,
        content: `(full result in blob sha256:${contentBlob})`,
      };
    }

    const artifacts = ledgerArtifacts(input.meta?.artifacts);
    const envelope: LedgerEnvelope = {
      v: 1,
      seq,
      ts: new Date().toISOString(),
      threadId: input.threadId,
      runId: input.runId,
      record,
      ...(contentBlob ? { contentBlob } : {}),
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
      ...(input.meta?.durationMs != null
        ? { durationMs: input.meta.durationMs }
        : {}),
      ...(input.meta?.runDurationMs != null
        ? { runDurationMs: input.meta.runDurationMs }
        : {}),
      ...(input.meta?.toolOutcome ? { toolOutcome: input.meta.toolOutcome } : {}),
      ...(input.meta?.webTrust ? { webTrust: input.meta.webTrust } : {}),
      ...(artifacts ? { artifacts } : {}),
      ...(input.meta?.messageId ? { messageId: input.meta.messageId } : {}),
      ...(input.skills ? { skills: input.skills } : {}),
    };

    try {
      await this.ledger.appendLine(input.threadId, `${JSON.stringify(envelope)}\n`);
    } catch (error) {
      const { envelopes } = await this.ledger.load(input.threadId);
      await this.ledger.rewrite(input.threadId, envelopes);
      throw error;
    }
    this.ledger.setHead(input.threadId, seq);

    this.catalog.setLastSeq(input.threadId, seq, envelope.ts);
    this.catalog.indexForSearch(envelope);

    return envelope;
  }

  private async rewindUnlocked(
    threadId: string,
    keepThroughSeq: number,
  ): Promise<void> {
    if (!this.catalog.getThread(threadId)) {
      throw new Error(`Thread not found: ${threadId}`);
    }
    const all = (await this.ledger.load(threadId)).envelopes;
    const kept = all.filter((envelope) => envelope.seq <= keepThroughSeq);
    const lastKeptTs = new Map<string, string>();
    for (const envelope of kept) {
      if (envelope.runId) lastKeptTs.set(envelope.runId, envelope.ts);
    }
    const touchedRuns = new Set(
      all
        .filter((envelope) => envelope.seq > keepThroughSeq && envelope.runId)
        .map((envelope) => envelope.runId as string),
    );
    await this.ledger.rewrite(threadId, kept);
    await this.artifacts.sweepArtifacts(threadId, kept);
    this.catalog.dropSearchAfter(threadId, keepThroughSeq);
    if (touchedRuns.size > 0) {
      await this.deleteChildThreads(threadId, (child) => {
        if (!child.parentRunId || !touchedRuns.has(child.parentRunId)) return false;
        const cut = lastKeptTs.get(child.parentRunId);
        return cut === undefined || child.createdAt > cut;
      });
    }
    const now = new Date().toISOString();
    const lastSeq = kept.at(-1)?.seq ?? 0;
    this.ledger.setHead(threadId, lastSeq);
    this.catalog.setLastSeq(threadId, lastSeq, now);
    await this.artifacts.invalidateSnapshot(threadId, keepThroughSeq);
    await this.restorePlanAfterRewind(threadId, keepThroughSeq);
    const lastRun = await this.artifacts.readLastRun(threadId);
    if (lastRun && touchedRuns.has(lastRun.runId)) {
      await this.artifacts.deleteLastRun(threadId);
    }
    await this.artifacts.dropTaskRecords(threadId, touchedRuns);
  }

  readSnapshot(threadId: string): Promise<Snapshot | null> {
    return this.artifacts.readSnapshot(threadId);
  }

  writeSnapshot(threadId: string, snapshot: Snapshot): Promise<void> {
    return this.artifacts.writeSnapshot(threadId, snapshot);
  }

  deleteSnapshot(threadId: string): Promise<void> {
    return this.artifacts.deleteSnapshot(threadId);
  }

  readLastRun(threadId: string): Promise<ThreadLastRun | null> {
    return this.artifacts.readLastRun(threadId);
  }

  writeLastRun(threadId: string, lastRun: ThreadLastRun): Promise<void> {
    return this.artifacts.writeLastRun(threadId, lastRun);
  }

  readQueued(threadId: string): Promise<QueuedMessage | null> {
    return this.artifacts.readQueued(threadId);
  }

  writeQueued(threadId: string, queued: QueuedMessage | null): Promise<void> {
    return this.artifacts.writeQueued(threadId, queued);
  }

  readTaskRecords(threadId: string): Promise<RunTaskRecord[]> {
    return this.artifacts.readTaskRecords(threadId);
  }

  appendTaskRecord(threadId: string, record: RunTaskRecord): Promise<void> {
    return this.artifacts.appendTaskRecord(threadId, record);
  }

  readPlan(threadId: string): Promise<ThreadPlan> {
    return this.artifacts.readPlan(threadId);
  }

  writePlan(threadId: string, plan: ThreadPlan): Promise<ThreadPlan> {
    return this.ledger.serialize(threadId, () => this.writePlanUnlocked(threadId, plan));
  }

  private async writePlanUnlocked(
    threadId: string,
    plan: ThreadPlan,
  ): Promise<ThreadPlan> {
    await this.ledger.ensureHead(threadId);
    const ledgerSeq = this.ledger.head(threadId) + 1;
    const next: ThreadPlan = {
      ...plan,
      threadId,
      updatedAt: new Date().toISOString(),
      ledgerSeq,
    };
    const revisions = await this.artifacts.readPlanLog(threadId);
    if (revisions.length === 0) {
      const existing = await this.artifacts.hasExistingPlan(threadId);
      if (existing) {
        revisions.push({
          ...existing,
          ledgerSeq: existing.ledgerSeq ?? 0,
        });
      }
    }
    revisions.push(next);
    const oldestLedgerSeq = (await this.ledger.load(threadId)).envelopes[0]?.seq ?? 0;
    const kept = revisions.filter(
      (revision) => (revision.ledgerSeq ?? 0) >= oldestLedgerSeq,
    );
    await this.artifacts.writePlanFiles(threadId, next, kept);
    return next;
  }

  private async restorePlanAfterRewind(
    threadId: string,
    keepThroughSeq: number,
  ): Promise<void> {
    const revisions = await this.artifacts.readPlanLog(threadId);
    if (revisions.length === 0) return;
    const restored = selectPlanForRewind(revisions, keepThroughSeq, threadId);
    const kept = revisions.filter(
      (revision) => (revision.ledgerSeq ?? 0) <= keepThroughSeq,
    );
    await this.artifacts.writePlanFiles(threadId, restored, kept);
  }

  putBlob(threadId: string, text: string): Promise<string> {
    return this.artifacts.putBlob(threadId, text);
  }

  putImage(threadId: string, dataUrl: string): Promise<ToolArtifact | null> {
    return this.artifacts.putImage(threadId, dataUrl);
  }

  readArtifact(threadId: string, name: string): Promise<Buffer | null> {
    return this.artifacts.readArtifact(threadId, name);
  }

  sweepArtifacts(threadId: string, kept: LedgerEnvelope[]): Promise<void> {
    return this.artifacts.sweepArtifacts(threadId, kept);
  }

  traceDir(threadId: string): string {
    return this.artifacts.traceDir(threadId);
  }
}

export async function openThreadStore(home: string): Promise<ThreadStore> {
  return new ThreadStore(home, await openThreadCatalog(home));
}
