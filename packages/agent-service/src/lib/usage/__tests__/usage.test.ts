import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { RunUsage } from '@agent/agent-models';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ThreadStore } from '../../threads/thread-store';
import { listPriceUsd, type RunRow } from '../usage-files';
import { UsageReport } from '../usage-report';
import { summarizeUsage } from '../usage-summary';

const NOW = new Date(2026, 11, 24, 12);
const at = (month: number, day: number) => new Date(2026, month - 1, day, 9).toISOString();

const usage = (promptTokens: number, completionTokens: number, more: object = {}, children = 0): RunUsage => ({
  own: { promptTokens, completionTokens, calls: 1, estimatedCalls: 0, ...more },
  children: { promptTokens: children, completionTokens: 0, calls: children ? 1 : 0, estimatedCalls: 0 },
});
const run = (runId: string, row: Partial<RunRow>): RunRow => ({ ts: at(12, 24), runId, threadId: 't', model: 'glm-5.3', endpoint: 'cloud', ...row });
const summarize = (runs: RunRow[], period: '7' | '30' | 'all' = '30', filled = new Map<string, number | null>()) =>
  summarizeUsage({ runs, sideCalls: [], filled, period, now: NOW });

describe('the list price of a run', () => {
  const tokens = { promptTokens: 1_000_000, completionTokens: 100_000, cachedTokens: 900_000 };

  it("is Ollama's price for what its cloud ran, also through Ollama on this computer, and nothing for what ran here", () => {
    const price = 0.1 * 1.4 + 0.9 * 0.26 + 0.1 * 4.4;
    expect(listPriceUsd('cloud', 'glm-5.3', tokens)).toBeCloseTo(price, 9);
    expect(listPriceUsd('local', 'glm-5.3:cloud', tokens)).toBeCloseTo(price, 9);
    expect(listPriceUsd('local', 'gemma4', tokens)).toBe(0);
  });

  it('is what OpenCode says, never the Ollama price of the same name; unknown stays unknown', () => {
    expect(listPriceUsd('opencode', 'glm-5.3', { ...tokens, cost: { chargedUsd: 0, listUsd: 0.5 } })).toBe(0.5);
    expect(listPriceUsd('opencode', 'glm-5.3', tokens)).toBeNull();
    expect(listPriceUsd('opencode', 'glm-5.3', { promptTokens: 0, completionTokens: 0 })).toBe(0);
    expect(listPriceUsd('cloud', 'some-new-model', tokens)).toBeNull();
    expect(listPriceUsd('cloud', 'glm-5.3', { promptTokens: 1, completionTokens: 1 })).toBeNull();
  });
});

describe('the summary', () => {
  it('groups by who bills, and gives one model one row', () => {
    const { accounts, runs, totals } = summarize([
      run('a', { usage: usage(100, 10, { cachedTokens: 80 }), listUsd: 1 }),
      run('b', { endpoint: 'local', model: 'glm-5.3:cloud', usage: usage(200, 20, { cachedTokens: 100 }), listUsd: 2 }),
      run('c', { endpoint: 'local', model: 'gemma4', usage: usage(50, 5), listUsd: 0 }),
      run('d', { endpoint: 'opencode-go', usage: usage(10, 1, { cachedTokens: 0, cost: { chargedUsd: 0, listUsd: 0.25 } }), listUsd: 0.25 }),
    ]);
    expect(runs).toBe(4);
    expect(accounts.map(({ account, viaLocalRuns }) => [account, viaLocalRuns])).toEqual([['ollama', 1], ['opencode', 0], ['computer', 0]]);
    expect(accounts[0]!.models).toEqual([
      { model: 'glm-5.3', runs: 2, unpricedRuns: 0, promptTokens: 300, completionTokens: 30, cachedTokens: 180, cacheKnownTokens: 300, listUsd: 3 },
    ]);
    expect(accounts[1]!.models[0]).toMatchObject({ listUsd: 0.25, chargedUsd: 0 });
    expect(totals).toMatchObject({ promptTokens: 360, listUsd: 3.25, chargedUsd: 0, unpricedRuns: 0 });
  });

  it('counts the tokens of a run without a known price, and says that its cost is missing', () => {
    const { totals } = summarize([run('a', { usage: usage(100, 10), listUsd: null }), run('b', { usage: usage(100, 10, { cachedTokens: 50 }), listUsd: 1 })]);
    expect(totals).toMatchObject({ promptTokens: 200, listUsd: 1, unpricedRuns: 1, cachedTokens: 50, cacheKnownTokens: 100 });
  });

  it('adds side calls to the tokens and the cost, not to the runs', () => {
    const { runs, totals } = summarizeUsage({
      runs: [run('a', { usage: usage(100, 10), listUsd: 1 })],
      sideCalls: [{ ts: at(12, 24), threadId: 't', use: 'title', model: 'glm-5.3', endpoint: 'cloud', usage: { promptTokens: 7, completionTokens: 3 }, listUsd: 0.1 }],
      filled: new Map(),
      period: '30',
      now: NOW,
    });
    expect(runs).toBe(1);
    expect(totals).toMatchObject({ promptTokens: 107, completionTokens: 13 });
    expect(totals.listUsd).toBeCloseTo(1.1, 9);
  });

  it('has a bar for each day of the period with today last, and a week per bar over a long time', () => {
    const rows = [run('old', { ts: at(6, 1), usage: usage(5, 0) }), run('first', { ts: at(12, 18), usage: usage(10, 0) }), run('out', { ts: at(12, 17), usage: usage(99, 0) })];
    const week = summarize(rows, '7');
    expect(week.bars.map((bar) => [bar.from, bar.promptTokens])).toEqual([
      ['2026-12-18', 10], ['2026-12-19', 0], ['2026-12-20', 0], ['2026-12-21', 0], ['2026-12-22', 0], ['2026-12-23', 0], ['2026-12-24', 0],
    ]);
    const all = summarize(rows, 'all');
    expect(all.barDays).toBe(7);
    expect(all.bars[0]).toMatchObject({ from: '2026-06-01', promptTokens: 5 });
    expect(all.bars.reduce((sum, bar) => sum + bar.promptTokens, 0)).toBe(114);
    expect(summarize([], 'all')).toMatchObject({ runs: 0, accounts: [], bars: [{ from: '2026-12-24' }] });
  });
});

describe('runs from before cached tokens were recorded', () => {
  let home: string;
  beforeEach(async () => {
    home = await mkdtemp(path.join(os.tmpdir(), 'usage-'));
  });
  afterEach(() => rm(home, { recursive: true, force: true }));

  const trace = async (threadId: string, runId: string, parentRunId: string | null, calls: [number, number][]) => {
    const dir = path.join(home, 'sessions', threadId, 'traces');
    await mkdir(dir, { recursive: true });
    const rows = [
      { type: 'run_start', runId, ...(parentRunId ? { parentRunId } : {}) },
      ...calls.map(([promptTokens, cachedTokens]) => ({ type: 'llm_response', runId, usage: { promptTokens, completionTokens: 1, cachedTokens } })),
    ];
    await writeFile(path.join(dir, `${runId}.jsonl`), rows.map((row) => JSON.stringify(row)).join('\n'));
  };

  it('are filled once from their traces, sub-agents included; one without traces stays unknown', async () => {
    await trace('t', 'a', null, [[600, 0], [400, 300]]);
    await trace('child', 'a1', 'a', [[500, 200]]);
    await trace('child', 'b1', 'b', [[9, 9]]);
    await mkdir(path.join(home, 'usage'));
    const rows = [run('a', { usage: usage(1_000, 2, {}, 500) }), run('gone', { threadId: 'deleted', usage: usage(70, 1) })];
    await writeFile(path.join(home, 'usage', 'usage.jsonl'), `${rows.map((row) => JSON.stringify(row)).join('\n')}\n{"cut off`);
    const report = new UsageReport(home, async () => ({ childThreadIds: (id: string) => (id === 't' ? ['child'] : []) }) as unknown as ThreadStore);

    expect(await report.summary('30', NOW)).toMatchObject({ filling: true, runs: 2, totals: { unpricedRuns: 2, promptTokens: 1_570 } });
    await report.settled();
    const done = await report.summary('30', NOW);
    expect(done).toMatchObject({ filling: false, totals: { unpricedRuns: 1, cachedTokens: 500, cacheKnownTokens: 1_500 } });
    expect(done.totals.listUsd).toBeCloseTo((1_000 * 1.4 + 500 * 0.26 + 2 * 4.4) / 1e6, 12);
    const filled = await readFile(path.join(home, 'usage', 'filled.jsonl'), 'utf8');
    expect(filled.trim().split('\n')).toHaveLength(2);
  });
});
