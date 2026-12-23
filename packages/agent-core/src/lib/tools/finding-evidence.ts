/** How `record_finding` evidence is written and read back: citations, and the tool's result line. */
import type { TaskFinding } from '@agent/agent-models';

export type Citation = { path: string; from?: number; to?: number };

/** Finding evidence split into its parts (separated by `;` or `,`). */
export function evidenceParts(evidence: string): string[] {
  return evidence
    .split(/\s*[;,]\s*/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * One evidence part as a file citation: `src/a.ts`, `src/a.ts:12`,
 * `src/a.ts:12-30` or `src/a.ts:12–30` (anything after the first space is
 * a note). URLs, quoted text and words without a path shape → null.
 */
export function parseCitation(part: string): Citation | null {
  const first = (part.trim().split(/\s+/)[0] ?? '').replace(/[),.:]+$/, '');
  if (!first || /^[a-z]+:\/\//i.test(first) || /^["'`“]/.test(first))
    return null;
  const lines = /^(.+?):(\d+)(?:[-–](\d+))?$/.exec(first);
  const path = (lines ? lines[1] : first)
    .replace(/\\/g, '/')
    .replace(/^(\.\/)+/, '');
  if (!/[./]/.test(path)) return null;
  if (!lines) return { path };
  const a = Number(lines[2]);
  const b = lines[3] ? Number(lines[3]) : a;
  return { path, from: Math.min(a, b), to: Math.max(a, b) };
}

/** `src/a.ts:12`, `src/a.ts:12-30` or `src/a.ts` → `src/a.ts`; URLs and quotes → null. */
export function citedPath(evidence: string): string | null {
  const first = evidence.trim().split(/[\s,;]+/)[0] ?? '';
  return parseCitation(first)?.path ?? null;
}

export type FindingVerification = TaskFinding['verification'];

/**
 * What record_finding's result says it checked, and the evidence it
 * recorded (canonical, possibly corrected). The first line reads
 * `Recorded (<verification…>) — evidence: <evidence>`.
 * A result cut inside its first line (trace previews) gives no evidence.
 */
export function readRecordedResult(result: string): {
  verification: FindingVerification;
  evidence?: string;
} {
  const [line = ''] = result.split('\n', 1);
  const label =
    /^Recorded \((verified|evidence corrected|unverified|verification skipped)/.exec(
      line,
    )?.[1];
  const verification: FindingVerification =
    label === 'verified'
      ? 'verified'
      : label === 'evidence corrected'
        ? 'corrected'
        : label === 'unverified'
          ? 'unverified'
          : 'skipped';
  const cut = !result.includes('\n') && result.endsWith('...');
  const evidence = cut
    ? undefined
    : /\s—\sevidence: (.+)$/.exec(line)?.[1]?.trim();
  return evidence ? { verification, evidence } : { verification };
}
