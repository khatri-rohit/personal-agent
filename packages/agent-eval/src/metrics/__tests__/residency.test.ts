import { describe, expect, it } from 'vitest';

import type { TraceLine } from '../../read/trace.js';
import { residencyMetrics } from '../residency.js';

const base = { runId: 'r' };

describe('residencyMetrics', () => {
  it('reads cache hit, prefix kept, held reshapes, hard caps and files put back from the trace', () => {
    const lines = [
      { ...base, type: 'llm_response', iteration: 1, finishReason: 'tool_calls', hasToolCalls: true, durationMs: 1, usage: { promptTokens: 1_000, completionTokens: 10, totalTokens: 1_010, cachedTokens: 0 } },
      { ...base, type: 'llm_response', iteration: 2, finishReason: 'tool_calls', hasToolCalls: true, durationMs: 1, usage: { promptTokens: 3_000, completionTokens: 10, totalTokens: 3_010, cachedTokens: 3_000 } },
      { ...base, type: 'context_shape', iteration: 1, messages: 3, promptTokens: 1_000, residentToolTokens: 0, residueTokens: 0, prefixStableMessages: 0 },
      { ...base, type: 'context_shape', iteration: 2, messages: 5, promptTokens: 3_000, residentToolTokens: 0, residueTokens: 0, prefixStableMessages: 3, prefixStableTokens: 900 },
      { ...base, type: 'policy_decision', iteration: 2, kind: 'guard', ids: ['reshape_held:residue'], inputs: { freedTokens: 100, brokenTokens: 800, share: 0.47 } },
      { ...base, type: 'policy_decision', iteration: 3, kind: 'boundary', ids: ['boundary:hard_cap'] },
      { ...base, type: 'policy_decision', iteration: 3, kind: 'boundary', ids: ['boundary:restore_files'], inputs: { files: 2, tokens: 1_200 } },
    ] as unknown as TraceLine[];
    const m = residencyMetrics(lines);
    expect(m.cacheHit).toBeCloseTo(0.75);
    expect(m.prefixKept).toBeCloseTo(0.9);
    expect(m.held).toEqual({ workingSet: 0, residue: 1, freedTokens: 100, brokenTokens: 800, share: 0.47 });
    expect(m.hardCaps).toBe(1);
    expect(m.restoredFiles).toEqual({ times: 1, files: 2, tokens: 1_200 });
    expect(m.boundaries).toEqual({ 'boundary:hard_cap': 1, 'boundary:restore_files': 1 });
  });

  it('is null where the trace predates the fields', () => {
    const m = residencyMetrics([]);
    expect(m.cacheHit).toBeNull();
    expect(m.prefixKept).toBeNull();
  });
});
