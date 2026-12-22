/**
 * The files one thread keeps beside its ledger: blobs, images and
 * artifacts, the plan and its log, the snapshot, the last run, the queued
 * send, and the task records. A missing or unparsable JSON file reads as
 * absent.
 */

import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  artifactExtension,
  dataUrlMime,
  emptyThreadPlan,
  imageSize,
  isArtifactName,
  isThreadPlanEmpty,
  MAX_IMAGE_BYTES,
  parseQueuedMessage,
  parseRunTaskRecords,
  parseSnapshot,
  parseThreadLastRun,
  parseThreadPlan,
  type LedgerEnvelope,
  type QueuedMessage,
  type RunTaskRecord,
  type Snapshot,
  type ThreadLastRun,
  type ThreadPlan,
  type ToolArtifact,
} from '@agent/agent-models';

import { jsonFileText, writeFileAtomic } from '../platform/atomic-write';
import {
  artifactsDir,
  blobsDir,
  lastRunPath,
  ledgerPath,
  planLogPath,
  planPath,
  queuedPath,
  snapshotPath,
  taskRecordsPath,
  threadDir,
  traceDir as threadTraceDir,
} from './thread-paths';

const TASK_RECORDS_MAX = 200;

export class ThreadArtifacts {
  constructor(readonly home: string) {}

  /** Create the thread's directory and its empty ledger file (wx: a new thread's id is fresh). */
  async initThread(threadId: string): Promise<void> {
    await mkdir(blobsDir(this.home, threadId), { recursive: true });
    await writeFile(ledgerPath(this.home, threadId), '', { flag: 'wx' });
  }

  async removeThread(threadId: string): Promise<void> {
    await rm(threadDir(this.home, threadId), { recursive: true, force: true });
  }

  traceDir(threadId: string): string {
    return threadTraceDir(this.home, threadId);
  }

  async readBlob(threadId: string, sha256: string): Promise<Buffer> {
    return readFile(path.join(blobsDir(this.home, threadId), sha256));
  }

  async readBlobText(
    threadId: string,
    sha256: string,
    offset?: number,
    length?: number,
  ): Promise<string> {
    const text = (await this.readBlob(threadId, sha256)).toString('utf8');
    if (offset === undefined && length === undefined) return text;
    const start = offset ?? 0;
    return text.slice(start, length === undefined ? undefined : start + length);
  }

  async putBlob(threadId: string, text: string): Promise<string> {
    const bytes = Buffer.from(text, 'utf8');
    const sha = createHash('sha256').update(bytes).digest('hex');
    const dest = path.join(blobsDir(this.home, threadId), sha);
    await mkdir(path.dirname(dest), { recursive: true });
    try {
      await writeFile(dest, bytes, { flag: 'wx' });
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code !== 'EEXIST') throw error;
    }
    return sha;
  }

  async putImage(threadId: string, dataUrl: string): Promise<ToolArtifact | null> {
    const mime = dataUrlMime(dataUrl);
    const extension = mime ? artifactExtension(mime) : null;
    if (!mime || !extension || !dataUrl.startsWith(`data:${mime};base64,`)) {
      return null;
    }
    const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
    if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) return null;
    const sha = createHash('sha256').update(bytes).digest('hex');
    const dir = artifactsDir(this.home, threadId);
    await mkdir(dir, { recursive: true });
    try {
      await writeFile(path.join(dir, `${sha}.${extension}`), bytes, {
        flag: 'wx',
      });
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code !== 'EEXIST') throw error;
    }
    const size = imageSize(bytes);
    return {
      name: `${sha}.${extension}`,
      kind: 'image',
      mime,
      bytes: bytes.length,
      ...(size ? { width: size.width, height: size.height } : {}),
    };
  }

  async readArtifact(threadId: string, name: string): Promise<Buffer | null> {
    if (!isArtifactName(name)) return null;
    try {
      return await readFile(path.join(artifactsDir(this.home, threadId), name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  async sweepArtifacts(threadId: string, kept: LedgerEnvelope[]): Promise<void> {
    const dir = artifactsDir(this.home, threadId);
    const names = await readdir(dir).catch(() => null);
    if (!names) return;
    const named = new Set(
      kept.flatMap((envelope) => envelope.artifacts ?? []).map((artifact) => artifact.name),
    );
    for (const name of names) {
      if (!named.has(name)) await rm(path.join(dir, name), { force: true });
    }
  }

  private async readJsonFile<T>(
    filePath: string,
    parse: (raw: unknown) => T,
    fallback: T,
  ): Promise<T> {
    try {
      const raw = await readFile(filePath, 'utf8');
      return parse(JSON.parse(raw));
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === 'ENOENT' || error instanceof SyntaxError) return fallback;
      throw error;
    }
  }

  readSnapshot(threadId: string): Promise<Snapshot | null> {
    return this.readJsonFile(snapshotPath(this.home, threadId), parseSnapshot, null);
  }

  async writeSnapshot(threadId: string, snapshot: Snapshot): Promise<void> {
    await writeFile(snapshotPath(this.home, threadId), jsonFileText(snapshot), 'utf8');
  }

  deleteSnapshot(threadId: string): Promise<void> {
    return rm(snapshotPath(this.home, threadId), { force: true });
  }

  async invalidateSnapshot(threadId: string, keepThroughSeq: number): Promise<void> {
    const snapshot = await this.readSnapshot(threadId);
    if (snapshot && keepThroughSeq < snapshot.throughSeq) {
      await this.deleteSnapshot(threadId);
    }
  }

  readLastRun(threadId: string): Promise<ThreadLastRun | null> {
    return this.readJsonFile(lastRunPath(this.home, threadId), parseThreadLastRun, null);
  }

  async writeLastRun(threadId: string, lastRun: ThreadLastRun): Promise<void> {
    await writeFile(lastRunPath(this.home, threadId), jsonFileText(lastRun), 'utf8');
  }

  deleteLastRun(threadId: string): Promise<void> {
    return rm(lastRunPath(this.home, threadId), { force: true });
  }

  readQueued(threadId: string): Promise<QueuedMessage | null> {
    return this.readJsonFile(queuedPath(this.home, threadId), parseQueuedMessage, null);
  }

  async writeQueued(threadId: string, queued: QueuedMessage | null): Promise<void> {
    const target = queuedPath(this.home, threadId);
    if (!queued) {
      await rm(target, { force: true });
      return;
    }
    await writeFileAtomic(target, `${JSON.stringify(queued)}\n`);
  }

  readTaskRecords(threadId: string): Promise<RunTaskRecord[]> {
    return this.readJsonFile(taskRecordsPath(this.home, threadId), parseRunTaskRecords, []);
  }

  async appendTaskRecord(threadId: string, record: RunTaskRecord): Promise<void> {
    const records = (await this.readTaskRecords(threadId)).filter(
      (entry) => entry.runId !== record.runId,
    );
    records.push(record);
    await writeFile(
      taskRecordsPath(this.home, threadId),
      jsonFileText(records.slice(-TASK_RECORDS_MAX)),
      'utf8',
    );
  }

  async dropTaskRecords(threadId: string, runIds: Set<string>): Promise<void> {
    if (runIds.size === 0) return;
    const records = await this.readTaskRecords(threadId);
    const kept = records.filter((record) => !runIds.has(record.runId));
    if (kept.length === records.length) return;
    await writeFile(taskRecordsPath(this.home, threadId), jsonFileText(kept), 'utf8');
  }

  readPlan(threadId: string): Promise<ThreadPlan> {
    return this.readJsonFile(
      planPath(this.home, threadId),
      (raw) => parseThreadPlan(raw, threadId),
      emptyThreadPlan(threadId),
    );
  }

  readPlanLog(threadId: string): Promise<ThreadPlan[]> {
    return this.readJsonFile(
      planLogPath(this.home, threadId),
      (raw) =>
        Array.isArray(raw) ? raw.map((item) => parseThreadPlan(item, threadId)) : [],
      [],
    );
  }

  async writePlanFiles(
    threadId: string,
    plan: ThreadPlan,
    revisions: ThreadPlan[],
  ): Promise<void> {
    await writeFile(planPath(this.home, threadId), jsonFileText(plan), 'utf8');
    await writeFile(planLogPath(this.home, threadId), jsonFileText(revisions), 'utf8');
  }

  /** The non-empty plan file, if any: the first revision written into an empty log. */
  async hasExistingPlan(threadId: string): Promise<ThreadPlan | null> {
    const existing = await this.readPlan(threadId);
    return isThreadPlanEmpty(existing) ? null : existing;
  }
}
