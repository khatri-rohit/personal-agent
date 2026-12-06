import { linesOf, type TraceLine } from '../read/trace.js';

/**
 * What the in-run residency did to the provider's prompt cache, from the
 * trace alone (agent-core loop/residency-pass, context/reshape-cost). Fields
 * are null when the trace predates the event or field they need.
 */
export type ResidencyMetrics = {
  /** Provider prefix cache: cached prompt tokens ÷ prompt tokens, over own calls that reported them. */
  cacheHit: number | null;
  /**
   * Tokens of each call's prompt equal to the previous call's leading
   * messages, ÷ the previous call's prompt (`context_shape.prefixStableTokens`):
   * how much of what the cache held the harness kept.
   */
  prefixKept: number | null;
  /** Steps whose prompt was reshaped, by trigger (`boundary:stub`, `boundary:residue`, `boundary:hard_cap`, …). */
  boundaries: Record<string, number>;
  /**
   * Optional reshapes held because they would re-bill more cached tokens than
   * they free (`reshape_held:*`), with the tokens they would have freed and
   * broken, and the payback share the run judged by.
   */
  held: { workingSet: number; residue: number; freedTokens: number; brokenTokens: number; share: number | null };
  /** Forced mid-run compactions at the hard cap. */
  hardCaps: number;
  /** Files put back after a hard-cap compaction (`boundary:restore_files`). */
  restoredFiles: { times: number; files: number; tokens: number };
};

function num(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

export function residencyMetrics(lines: TraceLine[]): ResidencyMetrics {
  let prompt = 0;
  let cached = 0;
  for (const response of linesOf(lines, 'llm_response')) {
    const usage = response.usage;
    if (!usage || usage.cachedTokens === undefined) continue;
    prompt += usage.promptTokens;
    cached += Math.min(usage.cachedTokens, usage.promptTokens);
  }

  let keptTokens = 0;
  let previousTokens = 0;
  const shapes = linesOf(lines, 'context_shape');
  for (let i = 1; i < shapes.length; i++) {
    const previous = shapes[i - 1];
    const current = shapes[i];
    if (!previous || current?.prefixStableTokens === undefined) continue;
    keptTokens += current.prefixStableTokens;
    previousTokens += previous.promptTokens;
  }

  const boundaries: Record<string, number> = {};
  const held: ResidencyMetrics['held'] = { workingSet: 0, residue: 0, freedTokens: 0, brokenTokens: 0, share: null };
  const restoredFiles = { times: 0, files: 0, tokens: 0 };
  let hardCaps = 0;
  for (const decision of linesOf(lines, 'policy_decision')) {
    if (decision.kind === 'boundary') {
      for (const id of decision.ids) boundaries[id] = (boundaries[id] ?? 0) + 1;
      if (decision.ids.includes('boundary:hard_cap')) hardCaps += 1;
      if (decision.ids.includes('boundary:restore_files')) {
        restoredFiles.times += 1;
        restoredFiles.files += num(decision.inputs?.files);
        restoredFiles.tokens += num(decision.inputs?.tokens);
      }
    }
    for (const id of decision.ids) {
      if (!id.startsWith('reshape_held:')) continue;
      if (id === 'reshape_held:working_set') held.workingSet += 1;
      else held.residue += 1;
      held.freedTokens += num(decision.inputs?.freedTokens);
      held.brokenTokens += num(decision.inputs?.brokenTokens);
      if (typeof decision.inputs?.share === 'number') held.share = decision.inputs.share;
    }
  }

  return {
    cacheHit: prompt > 0 ? cached / prompt : null,
    prefixKept: previousTokens > 0 ? keptTokens / previousTokens : null,
    boundaries,
    held,
    hardCaps,
    restoredFiles,
  };
}
