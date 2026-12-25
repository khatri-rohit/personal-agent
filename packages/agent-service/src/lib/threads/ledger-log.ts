/**
 * The per-thread ledger: one JSON envelope per line of `ledger.jsonl`,
 * appended durably, rewritten only by a rewind, and serialized per thread so
 * two writers never interleave.
 */

import { open } from 'node:fs/promises';

import {
  parseLedgerLine,
  parseToolArtifact,
  type LedgerEnvelope,
  type ToolArtifact,
} from '@agent/agent-models';

import { writeFileAtomic } from '../platform/atomic-write';
import { readTextIfExists } from '../platform/read-text';
import { ledgerPath } from './thread-paths';

/** The valid artifacts of a raw list, or undefined when none are. */
export function ledgerArtifacts(raw: unknown): ToolArtifact[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const kept = raw
    .map((item) => parseToolArtifact(item))
    .filter((item): item is ToolArtifact => item !== null);
  return kept.length > 0 ? kept : undefined;
}

async function appendLineDurable(filePath: string, line: string): Promise<void> {
  const fh = await open(filePath, 'a');
  try {
    await fh.write(line);
    await fh.datasync();
  } finally {
    await fh.close();
  }
}

/** What is on disk. A line that is not a row costs that row, never the ones around it. */
type LedgerFile = {
  envelopes: LedgerEnvelope[];
  /** Lines that are not rows: cut short by a crash, or damaged. They stay in the file. */
  damagedLines: number;
  /** The file ends inside a line, so the next row would join it. */
  openEnded: boolean;
};

export class LedgerLog {
  private readonly writers = new Map<string, Promise<unknown>>();
  private readonly heads = new Map<string, number>();

  /** `persistHead` keeps the catalog's `last_seq` in step with the file's tail. */
  constructor(
    private readonly home: string,
    private readonly persistHead: (threadId: string, seq: number) => void,
  ) {}

  forget(threadId: string): void {
    this.writers.delete(threadId);
    this.heads.delete(threadId);
  }

  /** Run one write for a thread after every earlier write for it. */
  serialize<T>(threadId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.writers.get(threadId) ?? Promise.resolve();
    const next = previous.then(work, work);
    this.writers.set(
      threadId,
      next.then(
        () => undefined,
        () => undefined,
      ),
    );
    return next;
  }

  head(threadId: string): number {
    return this.heads.get(threadId) ?? 0;
  }

  setHead(threadId: string, seq: number): void {
    this.heads.set(threadId, seq);
  }

  /** After a failed append the tail is unknown: the next write reads it again. */
  forgetHead(threadId: string): void {
    this.heads.delete(threadId);
  }

  /**
   * Load the highest seq from the file on first use, and close a line a crash
   * left open. Nothing is removed: only a rewind takes rows away.
   */
  async ensureHead(threadId: string): Promise<void> {
    if (this.heads.has(threadId)) return;
    const { envelopes, damagedLines, openEnded } = await this.load(threadId);
    if (openEnded) await this.appendLine(threadId, '\n');
    if (damagedLines > 0)
      console.warn(
        `[ledger] ${threadId}: skipped ${damagedLines} line(s) that are not rows`,
      );
    const head = envelopes.reduce((max, { seq }) => Math.max(max, seq), 0);
    this.heads.set(threadId, head);
    this.persistHead(threadId, head);
  }

  async read(threadId: string, fromSeq = 0): Promise<LedgerEnvelope[]> {
    const { envelopes } = await this.load(threadId);
    return fromSeq > 0
      ? envelopes.filter((envelope) => envelope.seq >= fromSeq)
      : envelopes;
  }

  /** The rows on disk; a missing file is an empty ledger. */
  async load(threadId: string): Promise<LedgerFile> {
    const raw =
      (await readTextIfExists(ledgerPath(this.home, threadId))) ?? '';
    const envelopes: LedgerEnvelope[] = [];
    let damagedLines = 0;
    for (const line of raw.split('\n')) {
      if (!line) continue;
      const envelope = parseLedgerLine(line);
      if (!envelope) {
        damagedLines += 1;
        continue;
      }
      const artifacts = ledgerArtifacts(envelope.artifacts);
      if (artifacts) envelope.artifacts = artifacts;
      else delete envelope.artifacts;
      envelopes.push(envelope);
    }
    return {
      envelopes,
      damagedLines,
      openEnded: raw.length > 0 && !raw.endsWith('\n'),
    };
  }

  async rewrite(threadId: string, envelopes: LedgerEnvelope[]): Promise<void> {
    const body = envelopes
      .map((envelope) => JSON.stringify(envelope))
      .join('\n');
    await writeFileAtomic(
      ledgerPath(this.home, threadId),
      body.length > 0 ? `${body}\n` : '',
    );
  }

  appendLine(threadId: string, line: string): Promise<void> {
    return appendLineDurable(ledgerPath(this.home, threadId), line);
  }
}
