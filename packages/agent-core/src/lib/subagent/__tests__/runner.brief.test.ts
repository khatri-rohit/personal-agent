/** What a review child is told: its model, its budget, and the user's own words. */

import { describe, expect, it } from 'vitest';

import {
  THOROUGHNESS_TOOL_CALLS,
  type AgentEventWithoutSeq,
} from '@agent/agent-models';

import { harness, budgetOf } from './runner-harness';

describe('review sub-agent: budget and brief', { timeout: 20_000 }, () => {
  it('announces the resolved child model when the sub-agent starts', async () => {
    const { run } = await harness(2_000);
    const events: AgentEventWithoutSeq[] = [];
    await run({}, undefined, undefined, {
      emit: (event) => events.push(event),
    });

    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'subrun.started',
        profile: 'explore',
        model: 'test-model',
      }),
    );
  });

  it('a review brief that names no effort still runs under a bounded budget', async () => {
    const { run, traces } = await harness(2_000);
    const result = await run({ profile: 'review' });
    const budget = budgetOf(traces.get(result.subThreadId))!;

    expect(budget.maxToolCalls).toBe(THOROUGHNESS_TOOL_CALLS.medium + 1);
  });

  it('the brief carries the user’s own words, not the harness text around them', async () => {
    const { run, briefs } = await harness(2_000);
    await run({ profile: 'review' }, undefined, undefined, {
      userRequest: 'continue with phase 3',
      forkMessages: () => [
        {
          role: 'user',
          content:
            "[Context from the harness for this message. The user did not write it.]\n\n# Plan\nPhase 1: bump dependencies.\n\n[End of harness context. The user's message follows.]\n\ncontinue with phase 3",
        },
        {
          role: 'user',
          content:
            '[Harness note, not from the user] Open todos remain on the Final plan.',
        },
      ],
    });
    expect(briefs[0]).toContain(
      "The user's request this work serves:\ncontinue with phase 3",
    );
    expect(briefs[0]).not.toContain('Harness note');
    expect(briefs[0]).not.toContain('Phase 1: bump dependencies');
  });

  it('a long request is stored whole and the brief points at it', async () => {
    const { run, briefs } = await harness(2_000);
    await run({ profile: 'review' }, undefined, undefined, {
      userRequest: 'word '.repeat(2_400),
    });
    expect(briefs[0]).not.toContain('…(truncated)');

    expect(briefs[0]).toContain(`full text: recall sha256:${'b'.repeat(64)}`);
  });
});
