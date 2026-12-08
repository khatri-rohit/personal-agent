import { describe, expect, it } from 'vitest';

import { WORKSPACE_MODE } from '@agent/agent-models';

import { createRunToolset } from '../tools/registry';
import { buildSystemPrompt } from './system-prompt';

const registry = createRunToolset({
  mode: WORKSPACE_MODE,
  posture: 'agent',
  webSearch: false,
  hostTools: [],
});

describe('workspace prompt and the harness card flag', () => {
  it('describes the card and the record on it when the card is on', () => {
    const prompt = buildSystemPrompt(registry, 'workspace', 'agent', { stateCard: true });
    expect(prompt).toContain('"[Harness card]" message');
    expect(prompt).toContain('The record stays on the harness card');
  });

  it('tells the parent to encode a recurring review finding and garden copies', () => {
    const prompt = buildSystemPrompt(registry, 'workspace', 'agent', { stateCard: true });
    expect(prompt).toContain('If the card names a check, run that command');
    expect(prompt).toMatch(/If a review finding used encode/);
    expect(prompt).toMatch(/grep for copies/);
  });

  it('does not teach this harness repo, Nx, or its package names', () => {
    for (const posture of ['agent', 'ask', 'plan'] as const) {
      const prompt = buildSystemPrompt(registry, 'workspace', posture, { stateCard: true });
      expect(prompt, posture).not.toMatch(/@agent\//);
      expect(prompt, posture).not.toMatch(/\bnpx nx\b/);
      expect(prompt, posture).not.toMatch(/delegate\.ts/);
      expect(prompt, posture).not.toMatch(/deleteThread/);
      expect(prompt, posture).not.toMatch(/resolveLimits/);
      expect(prompt, posture).not.toMatch(/subThreadId/);
    }
  });

  it('never mentions a card the model will not see when it is off (the A/B baseline)', () => {
    const prompt = buildSystemPrompt(registry, 'workspace', 'agent', { stateCard: false });
    expect(prompt).not.toMatch(/harness card/i);
    // Tool descriptions go to the model too, whatever the flag.
    for (const [name, tool] of registry.byName) {
      expect(JSON.stringify(tool.definition), name).not.toMatch(/harness card/i);
    }
    // record_finding is still offered, worded without the card.
    expect(prompt).toContain('Write the answer from your recorded findings');
  });
});
