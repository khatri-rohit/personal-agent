/**
 * The usage files under `<home>/usage`, one JSON object per line, append only:
 * `usage.jsonl` (a row per finished run), `side-calls.jsonl` (a row per small
 * call outside a run) and `filled.jsonl` (what old run rows did not say).
 */

import { appendFile, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import {
  callCostUsd,
  errorText,
  isOpenCode,
  usageAccount,
  type ProviderId,
  type RunUsage,
  type UsageTotals,
} from '@agent/agent-models';

export type RunRow = {
  ts: string;
  runId: string;
  threadId: string;
  model: string;
  /** The provider. The name is from when there were two. */
  endpoint: ProviderId;
  usage?: RunUsage;
  /** At list price when the run ended; null = not known. Missing on rows from before it was written. */
  listUsd?: number | null;
};

export type SideCallUse = 'title' | 'summary' | 'learningReview';

export type SideCallRow = {
  ts: string;
  threadId: string;
  use: SideCallUse;
  model: string;
  endpoint: ProviderId;
  usage: Pick<UsageTotals, 'promptTokens' | 'completionTokens' | 'cachedTokens' | 'cost'>;
  listUsd: number | null;
};

/** Read from an old run's traces. `cachedTokens: null` = its traces are gone. */
export type FilledRow = { runId: string; cachedTokens: number | null };

type Rows = { 'usage.jsonl': RunRow; 'side-calls.jsonl': SideCallRow; 'filled.jsonl': FilledRow };

/** Best effort: a full disk must not fail the work being recorded. */
export async function appendRow<File extends keyof Rows>(home: string, file: File, row: Rows[File]): Promise<void> {
  try {
    const dir = path.join(home, 'usage');
    await mkdir(dir, { recursive: true });
    await appendFile(path.join(dir, file), `${JSON.stringify(row)}\n`, 'utf8');
  } catch (error) {
    console.error(`[usage] ${file} was not written:`, errorText(error));
  }
}

/** Every row that can be read; a line cut off by a crash is skipped. */
export async function readRows<File extends keyof Rows>(home: string, file: File): Promise<Rows[File][]> {
  let text: string;
  try {
    text = await readFile(path.join(home, 'usage', file), 'utf8');
  } catch {
    return [];
  }
  return text.split('\n').flatMap((line) => {
    try {
      const row: unknown = JSON.parse(line);
      return row && typeof row === 'object' ? [row as Rows[File]] : [];
    } catch {
      return [];
    }
  });
}

/** What tokens cost at list price: as OpenCode reports it, or by Ollama's price list. Null = not known. */
export function listPriceUsd(
  provider: ProviderId,
  model: string,
  usage: Pick<UsageTotals, 'promptTokens' | 'completionTokens' | 'cachedTokens' | 'cost'>,
): number | null {
  // Refused before the model read a word: no credit, or a limit.
  if (usage.promptTokens === 0 && usage.completionTokens === 0) return 0;
  if (isOpenCode(provider)) return usage.cost?.listUsd ?? null;
  return usageAccount(provider, model) === 'computer' ? 0 : callCostUsd(model, usage);
}
