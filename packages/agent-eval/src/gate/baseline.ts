/** Baseline file load, fingerprint, and tamper checks. */
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';

import { compareToBaseline, type Baseline } from './gate';
import type { SuiteStats } from './summary';

type StoredBaseline = Baseline & { integrity: string };

function integrityOf(baseline: Baseline): string {
  return createHash('sha256').update(JSON.stringify(baseline)).digest('hex');
}

/**
 * The stored baseline, or null when there is none. Throws when the file was
 * edited by hand: baselines are written only by `baseline`.
 */
export async function readBaseline(file: string): Promise<Baseline | null> {
  let text: string;
  try {
    text = await readFile(file, 'utf8');
  } catch {
    return null;
  }
  const { integrity, ...baseline } = JSON.parse(text) as StoredBaseline;
  if (integrity !== integrityOf(baseline)) {
    throw new Error(
      `${file} was edited by hand (integrity hash mismatch). Restore it from git or record a new one with: baseline --accept "<reason>".`,
    );
  }
  return baseline;
}

/**
 * Write the baseline. Allowed when there is none yet, when the candidate
 * passes the gate against the current one, or with an explicit accept reason
 * (an intended trade-off); the reason is stored in the file.
 */
export async function recordBaseline(input: {
  file: string;
  stats: SuiteStats;
  acceptReason?: string;
}): Promise<{ written: true } | { written: false; why: string }> {
  const current = input.acceptReason
    ? await readBaseline(input.file).catch(() => null)
    : await readBaseline(input.file);
  if (current && !input.acceptReason) {
    const result = compareToBaseline(current, input.stats);
    if (result.kind === 'refuse') {
      return {
        written: false,
        why: `gate refused: ${result.reasons.join('; ')}. Use --accept "<reason>" to replace it.`,
      };
    }
    if (!result.passed) {
      return {
        written: false,
        why: 'the candidate fails the gate against the current baseline. Use --accept "<reason>" if this is intended.',
      };
    }
  }
  const baseline: Baseline = {
    recordedAt: new Date().toISOString(),
    ...input.stats,
    ...(input.acceptReason ? { acceptReason: input.acceptReason } : {}),
  };
  const stored: StoredBaseline = {
    ...baseline,
    integrity: integrityOf(baseline),
  };
  await writeFile(input.file, `${JSON.stringify(stored, null, 2)}\n`);
  return { written: true };
}
