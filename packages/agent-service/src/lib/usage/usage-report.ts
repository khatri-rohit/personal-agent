/** The usage summary of one home, and the one-time fill of old runs that did not record their cached tokens. */

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { errorText, totalRunUsage, type TraceEvent, type UsagePeriod, type UsageSummary } from '@agent/agent-models';

import { traceDir } from '../threads/thread-paths';
import type { ThreadStore } from '../threads/thread-store';
import { appendRow, readRows, type RunRow } from './usage-files';
import { summarizeUsage } from './usage-summary';

type Tokens = { promptTokens: number; cachedTokens: number; parentRunId?: string };

/** The tokens of one trace file, or null when it cannot be read or a reply does not say what was cached. */
async function traceTokens(file: string): Promise<Tokens | null> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return null;
  }
  const tokens: Tokens = { promptTokens: 0, cachedTokens: 0 };
  for (const line of text.split('\n')) {
    if (!line.includes('"llm_response"') && !line.includes('"run_start"')) continue;
    let event: TraceEvent;
    try {
      event = JSON.parse(line) as TraceEvent;
    } catch {
      continue;
    }
    if (event.type === 'run_start') {
      if (event.parentRunId) tokens.parentRunId = event.parentRunId;
    } else if (event.type === 'llm_response') {
      if (event.usage?.cachedTokens === undefined) return null;
      tokens.promptTokens += event.usage.promptTokens;
      tokens.cachedTokens += event.usage.cachedTokens;
    }
  }
  return tokens;
}

/** What every sub-agent run of a thread read. */
async function childTokens(home: string, childThreadIds: string[]): Promise<Tokens[]> {
  const all: Tokens[] = [];
  for (const threadId of childThreadIds) {
    const dir = traceDir(home, threadId);
    for (const file of await readdir(dir).catch(() => [])) {
      const tokens = await traceTokens(path.join(dir, file));
      if (tokens) all.push(tokens);
    }
  }
  return all;
}

/** The cached tokens of an old run with its sub-agents; null unless the traces add up to what its row says. */
async function cachedTokensOf(home: string, row: RunRow, children: Tokens[]): Promise<number | null> {
  const own = await traceTokens(path.join(traceDir(home, row.threadId), `${row.runId}.jsonl`));
  if (!own || !row.usage) return null;
  const parts = [own, ...children.filter((child) => child.parentRunId === row.runId)];
  const sum = (field: 'promptTokens' | 'cachedTokens') => parts.reduce((total, part) => total + part[field], 0);
  return sum('promptTokens') === totalRunUsage(row.usage).promptTokens ? sum('cachedTokens') : null;
}

export class UsageReport {
  private filling: Promise<void> | null = null;

  constructor(
    private readonly home: string,
    private readonly threads: () => Promise<ThreadStore>,
  ) {}

  async summary(period: UsagePeriod, now = new Date()): Promise<UsageSummary> {
    const [runs, sideCalls, filledRows] = await Promise.all([
      readRows(this.home, 'usage.jsonl'),
      readRows(this.home, 'side-calls.jsonl'),
      readRows(this.home, 'filled.jsonl'),
    ]);
    const filled = new Map(filledRows.map((row) => [row.runId, row.cachedTokens]));
    const missing = runs.filter((row) => row.usage && row.listUsd === undefined && !filled.has(row.runId));
    if (missing.length > 0) this.fill(missing);
    return { ...summarizeUsage({ runs, sideCalls, filled, period, now }), filling: this.filling !== null };
  }

  /** In the background, newest first. Each run is written as it is done, so a stop loses nothing and the next start goes on. */
  private fill(rows: RunRow[]): void {
    if (this.filling) return;
    this.filling = (async () => {
      const store = await this.threads();
      const children = new Map<string, Tokens[]>();
      for (const row of [...rows].reverse()) {
        const known = children.get(row.threadId) ?? (await childTokens(this.home, store.childThreadIds(row.threadId)));
        children.set(row.threadId, known);
        await appendRow(this.home, 'filled.jsonl', { runId: row.runId, cachedTokens: await cachedTokensOf(this.home, row, known) });
      }
    })()
      .catch((error: unknown) => console.warn('[usage] old runs were not read:', errorText(error)))
      .finally(() => {
        this.filling = null;
      });
  }

  /** For tests: the background work, when there is any. */
  async settled(): Promise<void> {
    await this.filling;
  }
}
