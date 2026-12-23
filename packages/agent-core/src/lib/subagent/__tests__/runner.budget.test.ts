/**
 * The sub-agent runner applies the effort budget end to end: the limits it
 * computes are the ones the child run stops at, the brief names the same
 * number, and `child_budget` records them. (childAllocation itself is
 * covered by limits-consistency.test.ts; this covers the wiring.)
 */

import { describe, expect, it } from 'vitest';

import {
  childAllocation,
  REPORT_MAX_CHARS,
  THOROUGHNESS_TOOL_CALLS,
  type TraceEvent,
} from '@agent/agent-models';

import { getSubagentProfile } from '../../agents/profiles';

import {
  DIGEST_MAX_CHARS,
  UNTRUSTED_SUBAGENT_BEGIN,
  UNTRUSTED_SUBAGENT_END,
} from '../../agents/types';

import {
  PROMPT_PER_CALL,
  harness,
  budgetOf,
  reportOnlyGuards,
} from './runner-harness';

describe('sub-agent runner budgets', { timeout: 20_000 }, () => {
  it('a quick child that never reports stops at its call budget, and the brief and trace name the same limit', async () => {
    const { run, traces, briefs, seen } = await harness(2_000);
    const result = await run({ thoroughness: 'quick' });
    const events = traces.get(result.subThreadId);
    const budget = budgetOf(events)!;
    const calls = THOROUGHNESS_TOOL_CALLS.quick;

    expect(budget).toMatchObject({
      profile: 'explore',
      thoroughness: 'quick',
      maxToolCalls: calls + 1,
    });
    expect(result.status).toBe('incomplete');
    expect(result.limitReason).toMatch(/^limit\.tools/);

    expect(result.toolCalls).toBe(budget.maxToolCalls - 1);
    expect(reportOnlyGuards(events).length).toBeGreaterThan(0);
    expect(briefs[0]).toContain(`up to ${calls} tool calls`);
    expect(briefs[0]).toContain('only `report` remains');

    const last = seen.at(-1)!;
    expect(last.toolCount).toBe(0);
    const instruction = String(last.messages.at(-1)?.content ?? '');
    expect(instruction).toContain(
      `under ${REPORT_MAX_CHARS.toLocaleString('en-US')} characters`,
    );
    expect(instruction).toMatch(/Open:/);

    expect(result.digest).toContain('Open: everything');
  });

  it('a cooperative child whose batch runs past the budget is refused down to `report`, and reports', async () => {
    const { run, traces } = await harness(2_000, {
      batch: 3,
      cooperative: true,
    });
    const result = await run({ thoroughness: 'quick' });
    const events = traces.get(result.subThreadId);
    const budget = budgetOf(events)!;

    expect(result.status).toBe('completed');
    expect(result.limitReason).toBeUndefined();
    expect(result.toolCalls).toBeLessThanOrEqual(budget.maxToolCalls);
    expect(result.digest).toContain('Status: partial');
    expect(result.digest).toContain('a.ts:1');
    expect(result.digest).toContain('where a is used');
    expect(result.digest).not.toContain('…(cut');
    expect(reportOnlyGuards(events)).toContain('report_only:glob');
    expect(events?.some((event) => event.type === 'limit')).toBe(false);
  });

  it('a cooperative child with an over-long report gets a bounded digest that loses nothing', async () => {
    const { run } = await harness(2_000, {
      batch: 3,
      cooperative: true,
      longReport: true,
    });
    const result = await run({ thoroughness: 'quick' });
    const body = result.digest.slice(
      UNTRUSTED_SUBAGENT_BEGIN.length + 1,
      -(UNTRUSTED_SUBAGENT_END.length + 1),
    );

    expect(result.status).toBe('completed');
    expect(body.length).toBeLessThanOrEqual(DIGEST_MAX_CHARS);
    expect(body).not.toContain('…(cut');
    expect(body).toContain('Status: partial');
    expect(body).toContain('a.ts:1');
    expect(body).toContain('where a is used');
    expect(body).toMatch(
      /\n\(\d+ more findings in the full report: recall sha256:b{64}\)\n/,
    );
  });

  it('a brief without an effort gets the profile default (explore: medium), not the 450-call ceiling', async () => {
    const { run, traces } = await harness();
    const result = await run({});
    const budget = budgetOf(traces.get(result.subThreadId))!;
    expect(getSubagentProfile('explore')?.defaultThoroughness).toBe('medium');
    expect(budget.thoroughness).toBe('medium');
    expect(budget.maxToolCalls).toBe(THOROUGHNESS_TOOL_CALLS.medium + 1);
    expect(result.toolCalls).toBeLessThanOrEqual(budget.maxToolCalls);
  });

  it('at a realistic prompt size the token budget can bind first; either way the child stops inside its allocation', async () => {
    const { run, traces } = await harness(PROMPT_PER_CALL);
    const result = await run({ thoroughness: 'quick' });
    const budget = budgetOf(traces.get(result.subThreadId))!;
    expect(result.limitReason).toMatch(/^limit\.(tools|tokens)/);
    expect(result.toolCalls).toBeLessThanOrEqual(budget.maxToolCalls);
    expect(result.usage.own.promptTokens).toBeLessThanOrEqual(
      budget.maxPromptTokens + 2 * PROMPT_PER_CALL,
    );
  });

  it('a child under a small parent budget stops at its token share, within one call', async () => {
    const { run, traces, charged } = await harness();
    const remaining = 400_000;
    const result = await run({ thoroughness: 'medium' }, remaining);
    const budget = budgetOf(traces.get(result.subThreadId))!;
    const expected = childAllocation({
      profile: getSubagentProfile('explore')!.limits,
      thoroughness: 'medium',
      parentRemaining: remaining,
    })!;
    expect(budget.maxPromptTokens).toBe(expected.maxPromptTokens);
    expect(budget.parentRemaining).toBe(remaining);
    expect(result.limitReason).toMatch(/^limit\.tokens/);

    expect(result.usage.own.promptTokens).toBeLessThanOrEqual(
      budget.maxPromptTokens + 2 * PROMPT_PER_CALL,
    );

    expect(charged.length).toBeGreaterThan(1);
    const total = charged.reduce(
      (sum, usage) =>
        sum + usage.own.promptTokens + usage.children.promptTokens,
      0,
    );
    expect(total).toBe(
      result.usage.own.promptTokens + result.usage.children.promptTokens,
    );

    const finish = traces
      .get(result.subThreadId)
      ?.find((event) => event.type === 'child_finish');
    expect(finish).toMatchObject({
      type: 'child_finish',
      status: 'incomplete',
      reportStatus: 'partial',
      promptTokens: total,
    });
  });

  it('caps a first-pass thorough brief to medium and says so in the parent trace', async () => {
    const { run, traces } = await harness(2_000);
    const parentEvents: TraceEvent[] = [];
    const result = await run(
      { thoroughness: 'thorough' },
      undefined,
      parentEvents,
    );
    expect(budgetOf(traces.get(result.subThreadId))).toMatchObject({
      thoroughness: 'medium',
    });
    expect(parentEvents).toContainEqual(
      expect.objectContaining({
        type: 'policy_decision',
        kind: 'delegation',
        ids: ['effort_capped:thorough'],
      }),
    );
  });

  it('refuses a brief whose paths overlap a running sub-agent, and lets a disjoint one start', async () => {
    const { run } = await harness(2_000);
    const parentEvents: TraceEvent[] = [];
    const first = run(
      { objective: 'dashboard facts', paths: ['src/Components/DashBoard'] },
      undefined,
      parentEvents,
    );
    const overlapping = await run(
      {
        objective: 'dashboard file only',
        paths: ['src/Components/DashBoard/DashBoard.tsx'],
      },
      undefined,
      parentEvents,
    );
    const disjoint = run(
      { objective: 'menu facts', paths: ['src/Components/DataViewer'] },
      undefined,
      parentEvents,
    );
    expect(overlapping.status).toBe('error');
    expect(overlapping.digest).toMatch(
      /Not started: src\/Components\/DashBoard\/DashBoard\.tsx is already covered by a running sub-agent \("dashboard facts"\)/,
    );
    expect(parentEvents).toContainEqual(
      expect.objectContaining({
        kind: 'delegation',
        ids: ['delegate_overlap:src/Components/DashBoard/DashBoard.tsx'],
      }),
    );
    expect((await disjoint).status).not.toBe('error');
    await first;

    expect(
      (
        await run({
          objective: 'dashboard again',
          paths: ['src/Components/DashBoard'],
        })
      ).status,
    ).not.toBe('error');
  });

  it('refuses a child when the parent has nothing left to share', async () => {
    const { run, traces } = await harness();
    const result = await run({ thoroughness: 'quick' }, 0);
    expect(result.status).toBe('error');
    expect(result.digest).toMatch(/No run budget left for a sub-agent/);
    expect(
      [...traces.values()]
        .flat()
        .some((event) => event.type === 'child_budget'),
    ).toBe(false);
  });
});
