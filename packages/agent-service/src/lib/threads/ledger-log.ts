/**
 * The per-thread ledger: one JSON envelope per line of `ledger.jsonl`,
 * appended durably, rewritten when torn or rewound, and serialized per
 * thread so two writers never interleave.
 */

import { open, readFile } from 'node:fs/promises';

import {
  parseToolArtifact,
  type LedgerEnvelope,
  type ToolArtifact,
} from '@agent/agent-models';

import { writeFileAtomic } from '../platform/atomic-write';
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

  /** The cached tail seq of the ledger. */
  head(threadId: string): number {
    return this.heads.get(threadId) ?? 0;
  }

  setHead(threadId: string, seq: number): void {
    this.heads.set(threadId, seq);
  }

  /** Load the tail seq from the file on first use; a torn ledger is rewritten first. */
  async ensureHead(threadId: string): Promise<void> {
    if (this.heads.has(threadId)) return;
    const { envelopes, torn } = await this.load(threadId);
    if (torn) await this.rewrite(threadId, envelopes);
    const tail = envelopes.at(-1)?.seq ?? 0;
    this.heads.set(threadId, tail);
    this.persistHead(threadId, tail);
  }

  async read(threadId: string, fromSeq = 0): Promise<LedgerEnvelope[]> {
    const { envelopes } = await this.load(threadId);
    return fromSeq > 0
      ? envelopes.filter((envelope) => envelope.seq >= fromSeq)
      : envelopes;
  }

  async load(
    threadId: string,
  ): Promise<{ envelopes: LedgerEnvelope[]; torn: boolean }> {
    const raw = await readFile(ledgerPath(this.home, threadId), 'utf8').catch(
      () => '',
    );
    const envelopes: LedgerEnvelope[] = [];
    for (const line of raw.split('\n')) {
      if (!line) continue;
      try {
        const envelope = JSON.parse(line) as LedgerEnvelope;
        const artifacts = ledgerArtifacts(envelope.artifacts);
        if (artifacts) envelope.artifacts = artifacts;
        else delete envelope.artifacts;
        envelopes.push(envelope);
      } catch {
        return { envelopes, torn: true };
      }
    }
    return { envelopes, torn: false };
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
