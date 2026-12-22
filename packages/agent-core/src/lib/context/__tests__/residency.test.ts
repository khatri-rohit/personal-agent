import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_CONTEXT_BUDGET,
  type ContextBudget,
} from '@agent/agent-models';

import { builtinToolTraits, type TraitsOf } from '../../tools/traits';
import '../../tools/registry';
import { CARD_PREFIX } from '../cards';
import { ReadDedupe, RereadBudget } from '../read-dedupe';
import {
  foldResidue,
  foldRunRange,
  renderRecap,
  replaceRunWithRecap,
  runCut,
  type Recap,
} from '../recap';
import type { RunPrompt } from '../run-prompt';
import { manageWorkingSet, type WorkingSetView } from '../working-set';

type Call = {
  id: string;
  name: string;
  args: Record<string, unknown>;
  result: string;
  iteration: number;
};

const body = (label: string, chars = 4_000) => `${label}\n${'x'.repeat(chars)}`;
const read = (from: number, to: number, of: number, chars = 4_000) =>
  `[lines ${from}–${to} of ${of}]\n${'r'.repeat(chars)}`;

function transcript(calls: Call[]): ChatCompletionMessageParam[] {
  const messages: ChatCompletionMessageParam[] = [
    { role: 'user', content: 'go' },
  ];
  for (const call of calls) {
    messages.push({
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.args) },
        },
      ],
    });
    messages.push({
      role: 'tool',
      tool_call_id: call.id,
      content: call.result,
    });
  }
  return messages;
}

function view(
  calls: Call[],
  iteration: number,
  unchecked: string[] = [],
): WorkingSetView {
  const touches = new Map<string, number>();
  for (const call of calls) {
    const path = typeof call.args.path === 'string' ? call.args.path : null;
    if (path)
      touches.set(path, Math.max(touches.get(path) ?? 0, call.iteration));
  }
  return {
    iteration,
    callIteration: (id) => calls.find((call) => call.id === id)?.iteration,
    lastTouch: (path) => touches.get(path),
    isUnchecked: (path) => unchecked.includes(path),
  };
}

const budget = (over: Partial<ContextBudget> = {}): ContextBudget => ({
  ...DEFAULT_CONTEXT_BUDGET,
  inRunKeepToolResults: 1,
  ...over,
});
const past = (
  high: number,
  low: number,
): { marks: { high: number; low: number } } => ({
  marks: { high, low },
});

const prompt = (
  messages: ChatCompletionMessageParam[],
  runStart: number,
  budgetOf: ContextBudget,
  traitsOf: TraitsOf = builtinToolTraits,
): RunPrompt => ({ messages, runStart, budget: budgetOf, tools: [], traitsOf });
const blob = async (text: string) => `sha-${text.length}`;
const contentOf = (messages: ChatCompletionMessageParam[], id: string) =>
  messages.find(
    (message) => message.role === 'tool' && message.tool_call_id === id,
  )?.content as string;

describe('manageWorkingSet', () => {
  it('without a marks pass nothing leaves, however long a file sat untouched', async () => {
    const calls: Call[] = [
      {
        id: 'a',
        name: 'read_file',
        args: { path: 'a.ts' },
        result: read(1, 50, 50),
        iteration: 1,
      },
      {
        id: 'g',
        name: 'grep',
        args: { pattern: 'x' },
        result: body('grep'),
        iteration: 2,
      },
      {
        id: 'b',
        name: 'read_file',
        args: { path: 'b.ts' },
        result: read(1, 50, 50),
        iteration: 30,
      },
    ];
    const messages = transcript(calls);
    expect(
      await manageWorkingSet(
        prompt(messages, 1, budget()),
        view(calls, 31),
        blob,
      ),
    ).toBeNull();
    expect(contentOf(messages, 'a')).toMatch(/^\[lines/);
  });

  it('a ride-along (freeOnly) removes a superseded read under the mark, with a short card that keeps the sha', async () => {
    const calls: Call[] = [
      {
        id: 'a',
        name: 'read_file',
        args: { path: 'a.ts' },
        result: read(1, 100, 100),
        iteration: 1,
      },
      {
        id: 'b',
        name: 'read_file',
        args: { path: 'a.ts' },
        result: read(1, 100, 100, 4_100),
        iteration: 2,
      },
    ];
    const messages = transcript(calls);
    expect(
      await manageWorkingSet(
        prompt(structuredClone(messages), 1, budget()),
        view(calls, 2),
        blob,
      ),
    ).toBeNull();
    const result = await manageWorkingSet(
      prompt(messages, 1, budget()),
      view(calls, 2),
      blob,
      { freeOnly: true },
    );
    expect(result?.byReason).toEqual({ superseded: ['a'] });
    expect(contentOf(messages, 'a')).toBe(
      '(evicted) read_file {"path":"a.ts"} [1–100] · superseded · 4021 chars · sha256:sha-4021',
    );
    expect(contentOf(messages, 'b')).toMatch(/^\[lines 1–100 of 100\]/);
  });

  it('never removes a file edited since the last check, even past the mark', async () => {
    const calls: Call[] = [
      {
        id: 'a',
        name: 'read_file',
        args: { path: 'a.ts' },
        result: read(1, 50, 50, 8_000),
        iteration: 1,
      },
    ];
    const messages = transcript(calls);
    expect(
      await manageWorkingSet(
        prompt(messages, 1, budget()),
        view(calls, 20, ['a.ts']),
        blob,
        past(500, 0),
      ),
    ).toBeNull();
  });

  it('past the high mark, removes down to the low mark in one pass, least recently touched first, sparing this step', async () => {
    const calls: Call[] = [
      {
        id: 'a',
        name: 'read_file',
        args: { path: 'a.ts' },
        result: read(1, 50, 50, 8_000),
        iteration: 1,
      },
      {
        id: 'b',
        name: 'read_file',
        args: { path: 'b.ts' },
        result: read(1, 50, 50, 8_000),
        iteration: 2,
      },
      {
        id: 'c',
        name: 'read_file',
        args: { path: 'c.ts' },
        result: read(1, 50, 50, 8_000),
        iteration: 3,
      },
    ];
    const messages = transcript(calls);
    const result = await manageWorkingSet(
      prompt(messages, 1, budget()),
      view(calls, 3),
      blob,
      past(4_500, 3_150),
    );
    expect(result?.byReason).toEqual({ budget: ['b', 'a'] });
    expect(contentOf(messages, 'c')).toMatch(/^\[lines/);
  });

  it('keeps the newest steps whatever their rank: a recent command output outlasts an old file view', async () => {
    const calls: Call[] = [
      {
        id: 'a',
        name: 'read_file',
        args: { path: 'a.ts' },
        result: read(1, 50, 50, 8_000),
        iteration: 1,
      },
      {
        id: 't',
        name: 'run_terminal',
        args: { command: 'npm test' },
        result: `cwd: /w\nexit 1\n${'e'.repeat(8_000)}`,
        iteration: 9,
      },
      {
        id: 'c',
        name: 'read_file',
        args: { path: 'c.ts' },
        result: read(1, 50, 50, 2_000),
        iteration: 10,
      },
    ];
    const messages = transcript(calls);
    const keepTwo = budget({ inRunKeepToolResults: 2 });
    const result = await manageWorkingSet(
      prompt(messages, 1, keepTwo),
      view(calls, 10),
      blob,
      past(4_000, 3_600),
    );
    expect(result?.byReason).toEqual({ budget: ['a'] });
    expect(contentOf(messages, 't')).toMatch(/^cwd:/);
  });

  it('a later refused command does not supersede a real run; a real re-run does', async () => {
    const ran = `cwd: /w\nexit 1\n${'e'.repeat(3_000)}`;
    const calls: Call[] = [
      {
        id: 'a',
        name: 'run_terminal',
        args: { command: 'npm test' },
        result: ran,
        iteration: 1,
      },
      {
        id: 'b',
        name: 'run_terminal',
        args: { command: 'npm test' },
        result:
          'This exact tool call has already been attempted multiple times.',
        iteration: 2,
      },
    ];
    const messages = transcript(calls);
    expect(
      await manageWorkingSet(
        prompt(messages, 1, budget()),
        view(calls, 2),
        blob,
        { freeOnly: true },
      ),
    ).toBeNull();

    const rerun: Call[] = [
      ...calls.slice(0, 1),
      {
        id: 'c',
        name: 'run_terminal',
        args: { command: 'npm test' },
        result: ran,
        iteration: 3,
      },
    ];
    const again = transcript(rerun);
    const result = await manageWorkingSet(
      prompt(again, 1, budget()),
      view(rerun, 3),
      blob,
      { freeOnly: true },
    );
    expect(result?.byReason).toEqual({ superseded: ['a'] });
  });

  it('past the mark, other results (a search) leave before file views; earlier turns are only superseded', async () => {
    const calls: Call[] = [
      {
        id: 'g',
        name: 'grep',
        args: { pattern: 'x' },
        result: body('grep old'),
        iteration: 1,
      },
      {
        id: 'a',
        name: 'read_file',
        args: { path: 'a.ts' },
        result: read(1, 50, 50, 8_000),
        iteration: 2,
      },
      {
        id: 'c',
        name: 'read_file',
        args: { path: 'c.ts' },
        result: read(1, 50, 50, 2_000),
        iteration: 3,
      },
    ];
    const earlier = transcript(calls);
    expect(
      await manageWorkingSet(
        prompt(earlier, earlier.length, budget()),
        view(calls, 3),
        blob,
        past(500, 0),
      ),
    ).toBeNull();
    const messages = transcript(calls);
    const result = await manageWorkingSet(
      prompt(messages, 1, budget()),
      view(calls, 3),
      blob,
      past(3_000, 2_700),
    );
    expect(result?.byReason).toEqual({ budget: ['g'] });
    expect(contentOf(messages, 'a')).toMatch(/^\[lines/);
  });

  it('a file the model read back after a removal leaves last', async () => {
    const calls: Call[] = [
      {
        id: 'a',
        name: 'read_file',
        args: { path: 'a.ts' },
        result: read(1, 50, 50, 8_000),
        iteration: 1,
      },
      {
        id: 'b',
        name: 'read_file',
        args: { path: 'b.ts' },
        result: read(1, 50, 50, 8_000),
        iteration: 2,
      },
      {
        id: 'c',
        name: 'read_file',
        args: { path: 'c.ts' },
        result: read(1, 50, 50, 2_000),
        iteration: 3,
      },
    ];
    const messages = transcript(calls);
    const restored = {
      ...view(calls, 3),
      isRestored: (path: string) => path === 'a.ts',
    };
    const result = await manageWorkingSet(
      prompt(messages, 1, budget()),
      restored,
      blob,
      past(4_000, 3_600),
    );
    expect(result?.byReason).toEqual({ budget: ['b'] });
    expect(contentOf(messages, 'a')).toMatch(/^\[lines/);
  });

  it('never removes a sub-agent report or a recall of one, even past the mark', async () => {
    const sha = 'f'.repeat(64);
    const calls: Call[] = [
      {
        id: 'd',
        name: 'delegate',
        args: { profile: 'explore' },
        result: `subagent:profile=explore reportSha=${sha}\n${'r'.repeat(6_000)}`,
        iteration: 1,
      },
      {
        id: 'r',
        name: 'recall',
        args: { sha256: sha, offset: 6000 },
        result: body('rest of report', 6_000),
        iteration: 2,
      },
      {
        id: 'a',
        name: 'read_file',
        args: { path: 'a.ts' },
        result: read(1, 50, 50, 6_000),
        iteration: 3,
      },
      {
        id: 'b',
        name: 'read_file',
        args: { path: 'b.ts' },
        result: read(1, 50, 50, 6_000),
        iteration: 4,
      },
    ];
    const messages = transcript(calls);
    const result = await manageWorkingSet(
      prompt(messages, 1, budget()),
      view(calls, 5),
      blob,
      past(3_000, 0),
    );
    expect(result?.toolCallIds.sort()).toEqual(['a', 'b']);
    expect(contentOf(messages, 'd')).toMatch(/^subagent:/);
    expect(contentOf(messages, 'r')).toMatch(/^rest of report/);
  });

  it('a removed file a finding cites is traced cited; it does not jump the order', async () => {
    const calls: Call[] = [
      {
        id: 'a',
        name: 'read_file',
        args: { path: 'a.ts' },
        result: read(1, 50, 50, 8_000),
        iteration: 1,
      },
      {
        id: 'b',
        name: 'read_file',
        args: { path: 'b.ts' },
        result: read(1, 50, 50, 8_000),
        iteration: 2,
      },
      {
        id: 'c',
        name: 'read_file',
        args: { path: 'c.ts' },
        result: read(1, 50, 50, 8_000),
        iteration: 3,
      },
    ];
    const messages = transcript(calls);
    const cited = {
      ...view(calls, 3),
      isCited: (path: string) => path === 'b.ts',
    };
    const result = await manageWorkingSet(
      prompt(messages, 1, budget()),
      cited,
      blob,
      past(4_500, 0),
    );
    expect(result?.byReason).toEqual({ cited: ['b'], budget: ['a'] });
    expect(contentOf(messages, 'b')).toMatch(/ · cited · /);
    expect(contentOf(messages, 'c')).toMatch(/^\[lines/);
  });

  it('a re-read past the budget is carded at the next boundary, even under no mark', async () => {
    const calls: Call[] = [
      {
        id: 'a',
        name: 'read_file',
        args: { path: 'a.ts' },
        result: read(1, 50, 50, 8_000),
        iteration: 1,
      },
      {
        id: 'b',
        name: 'read_file',
        args: { path: 'b.ts' },
        result: read(1, 50, 50, 8_000),
        iteration: 2,
      },
    ];
    const messages = transcript(calls);
    const marked = {
      ...view(calls, 3),
      isEphemeralCall: (id: string) => id === 'a',
    };
    const result = await manageWorkingSet(
      prompt(messages, 1, budget()),
      marked,
      blob,
      { freeOnly: true },
    );
    expect(result?.byReason).toEqual({ ephemeral: ['a'] });
    expect(contentOf(messages, 'a')).toMatch(/ · ephemeral · /);
    expect(contentOf(messages, 'a')).toMatch(/sha256:sha-/);
    expect(contentOf(messages, 'b')).toMatch(/^\[lines/);
  });

  it('an ephemeral result of the current step stays until the model has seen it', async () => {
    const calls: Call[] = [
      {
        id: 'a',
        name: 'read_file',
        args: { path: 'a.ts' },
        result: read(1, 50, 50, 8_000),
        iteration: 3,
      },
    ];
    const messages = transcript(calls);
    const marked = {
      ...view(calls, 3),
      isEphemeralCall: (id: string) => id === 'a',
    };
    expect(
      await manageWorkingSet(prompt(messages, 1, budget()), marked, blob, {
        freeOnly: true,
      }),
    ).toBeNull();
    expect(contentOf(messages, 'a')).toMatch(/^\[lines/);
  });
});

const pairingValid = (messages: ChatCompletionMessageParam[]) => {
  const issued = new Set<string>();
  for (const message of messages) {
    if (message.role === 'assistant')
      for (const call of message.tool_calls ?? []) issued.add(call.id);
    if (message.role === 'tool' && !issued.has(message.tool_call_id))
      return false;
  }
  return true;
};

describe('foldResidue', () => {
  const card = (n: number) =>
    `${CARD_PREFIX} read_file {"path":"f${n}.ts"} [1–50] · budget · 9000 chars · sha256:${String(n).padStart(64, '0')}`;
  const steps = (
    count: number,
    resident: number[] = [],
  ): ChatCompletionMessageParam[] =>
    transcript(
      Array.from({ length: count }, (_, i) => ({
        id: `c${i}`,
        name: 'read_file',
        args: { path: `f${i}.ts`, padding: 'p'.repeat(400) },
        result: resident.includes(i) ? read(1, 50, 50, 2_000) : card(i),
        iteration: i + 1,
      })),
    );
  const small = budget({ inRunKeepToolResults: 2 });

  it('folds old steps that hold only cards, keeping the newest', async () => {
    const messages = steps(12);
    const before = messages.length;
    const result = await foldResidue(prompt(messages, 1, small), null);
    expect(result).not.toBeNull();
    expect(result?.toolCallIds).toHaveLength(10);
    expect(messages.length).toBe(before - 20 + 1);
    expect(String(messages[1]?.content)).toMatch(/^\(compacted progress\)/);
    expect(String(messages[1]?.content)).toContain(`sha256:${'0'.repeat(63)}1`);
  });

  it('keeps a step with resident content in place and folds card-only steps before and after it', async () => {
    const messages = steps(12, [3]);
    const result = await foldResidue(prompt(messages, 1, small), null);
    expect(result?.toolCallIds).toEqual([
      'c0',
      'c1',
      'c2',
      'c4',
      'c5',
      'c6',
      'c7',
      'c8',
      'c9',
    ]);
    expect(String(messages[1]?.content)).toMatch(/^\(compacted progress\)/);
    expect(
      messages[2]?.role === 'assistant' && messages[2].tool_calls?.[0]?.id,
    ).toBe('c3');
    expect(contentOf(messages, 'c3')).toMatch(/^\[lines/);
    expect(
      messages
        .filter((m) => m.role === 'tool')
        .map((m) => (m as { tool_call_id: string }).tool_call_id),
    ).toEqual(['c3', 'c10', 'c11']);
    expect(pairingValid(messages)).toBe(true);
  });

  it('a sub-agent report early in the run does not block folding later card-only steps', async () => {
    const report = `subagent:profile=explore reportSha=${'f'.repeat(64)}\n${'r'.repeat(3_000)}`;
    const messages = steps(12);
    messages[3] = {
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: 'd',
          type: 'function',
          function: { name: 'delegate', arguments: '{"profile":"explore"}' },
        },
      ],
    };
    messages[4] = { role: 'tool', tool_call_id: 'd', content: report };
    const result = await foldResidue(prompt(messages, 1, small), null);
    expect(result?.toolCallIds).toEqual([
      'c0',
      'c2',
      'c3',
      'c4',
      'c5',
      'c6',
      'c7',
      'c8',
      'c9',
    ]);
    expect(contentOf(messages, 'd')).toBe(report);
    expect(pairingValid(messages)).toBe(true);
  });

  it('leaves tool_call pairing valid after folding around several live steps', async () => {
    const messages = steps(14, [1, 5, 6, 10]);
    const result = await foldResidue(prompt(messages, 1, small), null);
    expect(result).not.toBeNull();
    expect(pairingValid(messages)).toBe(true);
    for (const id of ['c1', 'c5', 'c6', 'c10'])
      expect(contentOf(messages, id)).toMatch(/^\[lines/);
  });

  it('keeps prior recap lines and appends new ones in order', async () => {
    const messages = steps(12);
    const prior: Recap = {
      kind: 'condensed',
      body: '- earlier line one\n- earlier line two',
      skills: [],
      files: [],
    };
    messages.splice(1, 0, renderRecap(prior));
    const result = await foldResidue(prompt(messages, 1, small), prior);
    expect(result?.toolCallIds).toHaveLength(10);
    const recap = String(messages[1]?.content);
    expect(recap.match(/\(compacted progress\)/g)).toHaveLength(1);
    const one = recap.indexOf('earlier line one');
    const two = recap.indexOf('earlier line two');
    const c0 = recap.indexOf('f0.ts');
    const c9 = recap.indexOf('f9.ts');
    expect(one).toBeGreaterThan(-1);
    expect(one).toBeLessThan(two);
    expect(two).toBeLessThan(c0);
    expect(c0).toBeLessThan(c9);
    expect(pairingValid(messages)).toBe(true);
  });

  it('prefixes each recap line with its step, so steps kept in place stay in order', async () => {
    const messages = steps(12, [3]);
    await foldResidue(prompt(messages, 1, small), null, {
      stepOf: (id) => 10 + Number(id.slice(1)),
    });
    const recap = String(messages[1]?.content);
    expect(recap).toMatch(/^\[step 10\] read_file .*f0\.ts/m);
    expect(recap).toMatch(/^\[step 14\] read_file .*f4\.ts/m);
    expect(recap).not.toMatch(/\[step 13\]/);
    const plain = steps(12);
    await foldResidue(prompt(plain, 1, small), null);
    expect(String(plain[1]?.content)).toMatch(
      /^\[step 1\] read_file .*f0\.ts/m,
    );
  });

  it('keeps steps with record_finding calls when asked (no card: their arguments are the only copy)', async () => {
    const messages = steps(12);
    messages[5] = {
      role: 'assistant',
      content: null,
      tool_calls: [
        {
          id: 'f',
          type: 'function',
          function: {
            name: 'record_finding',
            arguments: '{"claim":"c","evidence":"a.ts:1"}',
          },
        },
      ],
    };
    messages[6] = {
      role: 'tool',
      tool_call_id: 'f',
      content: 'Recorded (verified) — evidence: a.ts:1',
    };
    const kept = await foldResidue(
      prompt(structuredClone(messages), 1, small),
      null,
      { keepFindingCalls: true },
    );
    expect(kept?.toolCallIds).not.toContain('f');
    const folded = await foldResidue(prompt(messages, 1, small), null);
    expect(folded?.toolCallIds).toContain('f');
  });

  it('never folds the newest keep-N steps', async () => {
    const messages = steps(12);
    const result = await foldResidue(
      prompt(messages, 1, { ...small, inRunKeepToolResults: 4 }),
      null,
    );
    expect(result?.toolCallIds).toEqual([
      'c0',
      'c1',
      'c2',
      'c3',
      'c4',
      'c5',
      'c6',
      'c7',
    ]);
    for (const id of ['c8', 'c9', 'c10', 'c11'])
      expect(contentOf(messages, id)).toBe(card(Number(id.slice(1))));
  });

  it('with requireSaving, skips a fold that frees less than the recap it writes', async () => {
    const tiny: ChatCompletionMessageParam[] = transcript(
      Array.from({ length: 4 }, (_, i) => ({
        id: `t${i}`,
        name: 'read_file',
        args: { path: `t${i}.ts` },
        result: '(evicted) x',
        iteration: i + 1,
      })),
    );
    expect(
      await foldResidue(prompt(tiny, 1, small), null, { requireSaving: true }),
    ).toBeNull();
    expect(
      await foldResidue(prompt(steps(12), 1, small), null, {
        requireSaving: true,
      }),
    ).not.toBeNull();
  });

  it('does nothing when every foldable step still holds resident content', async () => {
    expect(
      await foldResidue(prompt(steps(3, [0, 1, 2]), 1, small), null),
    ).toBeNull();
  });
});

describe('ReadDedupe', () => {
  it('answers an identical search with a pointer until an edit or command', () => {
    const dedupe = new ReadDedupe();
    const result = 'src/a.ts:3:hit';
    expect(
      dedupe.applySearch('grep', { pattern: 'hit' }, result, 1, 'g1'),
    ).toBe(result);
    expect(
      dedupe.applySearch('grep', { pattern: 'hit' }, result, 2, 'g2'),
    ).toMatch(/^\(unchanged since iteration 1\) grep/);
    dedupe.invalidatePath('src/other.ts');
    expect(
      dedupe.applySearch('grep', { pattern: 'hit' }, result, 3, 'g3'),
    ).toBe(result);
  });

  it('flags a re-read of text that was removed as a restore', () => {
    const dedupe = new ReadDedupe();
    const text = read(1, 50, 50);
    expect(dedupe.apply('a.ts', {}, text, 1, 'r1')).toEqual({
      text,
      restored: null,
      deduped: false,
    });
    dedupe.forget(['r1']);
    expect(dedupe.apply('a.ts', {}, text, 5, 'r2')).toEqual({
      text,
      restored: 'exact',
      deduped: false,
    });
    dedupe.forget(['r2']);
    dedupe.invalidatePath('a.ts');
    expect(dedupe.apply('a.ts', {}, text, 7, 'r3').restored).toBeNull();
  });

  it('flags a read that overlaps removed lines as an overlap restore, once per line', () => {
    const dedupe = new ReadDedupe();
    dedupe.apply('a.ts', {}, read(1, 100, 200), 1, 'r1');
    dedupe.forget(['r1']);
    expect(dedupe.apply('a.ts', {}, read(50, 120, 200), 2, 'r2').restored).toBe(
      'overlap',
    );
    expect(
      dedupe.apply('a.ts', {}, read(121, 150, 200), 3, 'r3').restored,
    ).toBeNull();
    expect(dedupe.apply('a.ts', {}, read(10, 20, 200), 4, 'r4').restored).toBe(
      'overlap',
    );
    dedupe.clear();
    expect(
      dedupe.apply('a.ts', {}, read(30, 40, 200), 5, 'r5').restored,
    ).toBeNull();
  });
});

describe('recap stays lossless', () => {
  const card = (n: number) =>
    `${CARD_PREFIX} read_file {"path":"f${n}.ts"} [1–50] · budget · 9000 chars · sha256:${String(n).padStart(64, '0')}`;
  const many = (count: number): ChatCompletionMessageParam[] =>
    transcript(
      Array.from({ length: count }, (_, i) => ({
        id: `c${i}`,
        name: 'read_file',
        args: { path: `f${i}.ts`, padding: 'p'.repeat(400) },
        result: card(i),
        iteration: i + 1,
      })),
    );

  it('stores a recap that outgrows its bound and points at it, instead of dropping its oldest lines', async () => {
    const stored: string[] = [];
    const putBlob = async (text: string) => {
      stored.push(text);
      return 'e'.repeat(64);
    };
    const messages = many(120);
    await foldResidue(
      prompt(messages, 1, budget({ inRunKeepToolResults: 2 })),
      null,
      { putBlob },
    );
    const recap = String(messages[1]?.content);
    expect(recap).toContain(
      `Older steps of this run, in full: recall sha256:${'e'.repeat(64)}`,
    );
    expect(stored.at(-1)).toContain(`sha256:${'0'.repeat(64)}`);
  });

  it('runCut keeps the newest keep-N steps and starts after the recap', () => {
    const keepTwo = budget({ inRunKeepToolResults: 2 });
    const messages = many(12);
    expect(runCut(prompt(messages, 1, keepTwo), null)).toEqual({
      start: 1,
      cutEnd: 21,
    });
    const prior: Recap = {
      kind: 'condensed',
      body: '- earlier line',
      skills: [],
      files: [],
    };
    const withRecap = many(12);
    withRecap.splice(1, 0, renderRecap(prior));
    expect(runCut(prompt(withRecap, 1, keepTwo), prior)).toEqual({
      start: 2,
      cutEnd: 22,
    });
  });

  it('replaceRunWithRecap swaps the cut range for one summary message, pairing valid', () => {
    const messages = many(12);
    const { toolCallIds: ids } = replaceRunWithRecap(
      prompt(messages, 1, budget()),
      { start: 1, cutEnd: 21 },
      '## Goal\n- done',
      null,
    );
    expect(ids).toHaveLength(10);
    expect(String(messages[1]?.content)).toMatch(/^\(compacted progress\)/);
    expect(String(messages[1]?.content)).toContain('## Goal');
    expect(pairingValid(messages)).toBe(true);
  });

  it('foldRunRange folds the cut range extractively when the summary call fails', async () => {
    const messages = many(12);
    const { toolCallIds: ids } = await foldRunRange(
      prompt(messages, 1, budget()),
      { start: 1, cutEnd: 21 },
      null,
      {
        putBlob: async (text) => `sha-${text.length}`,
        stepOf: (id) => Number(id.slice(1)) + 1,
      },
    );
    expect(ids).toHaveLength(10);
    expect(String(messages[1]?.content)).toMatch(/^\(compacted progress\)/);
    expect(pairingValid(messages)).toBe(true);
  });
});

describe('RereadBudget', () => {
  it('bounds distinct files and total chars, and a refused read does not charge', () => {
    const budget = new RereadBudget(32_000); // maxChars = 32000 × 0.1 × 4 = 12800
    for (const path of ['a.ts', 'b.ts', 'c.ts', 'd.ts', 'e.ts']) {
      expect(budget.spend(path, 100)).toBe(true);
    }
    expect(budget.spend('f.ts', 100)).toBe(false);
    expect(budget.spend('a.ts', 12_500)).toBe(false);
    expect(budget.spend('a.ts', 2_000)).toBe(true);
  });
});

describe('a recap folded into the next one', () => {
  const cards = (count: number): ChatCompletionMessageParam[] =>
    transcript(
      Array.from({ length: count }, (_, i) => ({
        id: `c${i}`,
        name: 'read_file',
        args: { path: `f${i}.ts`, padding: 'p'.repeat(400) },
        result: `${CARD_PREFIX} read_file {"path":"f${i}.ts"} · 9000 chars · sha256:${String(i).padStart(64, '0')}`,
        iteration: i + 1,
      })),
    );

  it('builds from the prior value, so the header appears once', () => {
    const messages: ChatCompletionMessageParam[] = [
      { role: 'user', content: 'task' },
      { role: 'assistant', content: 'step one' },
      { role: 'assistant', content: 'step two' },
    ];
    const first = replaceRunWithRecap(
      prompt(messages, 1, budget()),
      { start: 1, cutEnd: 3 },
      '## Goal\nship it',
      null,
    );
    expect(first.recap.body).toBe('## Goal\nship it');

    messages.push(
      { role: 'assistant', content: 'step three' },
      { role: 'assistant', content: 'step four' },
    );
    replaceRunWithRecap(
      prompt(messages, 1, budget()),
      { start: 2, cutEnd: messages.length },
      '## Goal\nship it\n## Done\n- more',
      first.recap,
    );
    const again = String(messages[1]?.content);
    expect(again.match(/Earlier steps of this run/g)).toHaveLength(1);
    expect(again).toContain('## Goal\nship it');
  });

  it('a residue fold keeps restored files and skills beside the body, each once, files last', async () => {
    const prior: Recap = {
      kind: 'summarized',
      body: '## Goal\nship it',
      skills: ['deploy'],
      files: [{ path: 'a.ts', content: 'export const a = 1;' }],
    };
    const messages = cards(12);
    messages.splice(1, 0, renderRecap(prior));
    const result = await foldResidue(
      prompt(messages, 1, budget({ inRunKeepToolResults: 2 })),
      prior,
    );
    const recap = result?.recap;
    expect(recap?.body.startsWith('## Goal\nship it')).toBe(true);
    expect(recap?.body).not.toContain('# Files at compaction');
    expect(recap?.body).not.toContain('Skills loaded');
    expect(recap?.skills).toEqual(['deploy']);
    expect(recap?.files).toEqual(prior.files);
    const text = String(messages[1]?.content);
    expect(text.match(/# Files at compaction/g)).toHaveLength(1);
    expect(text.match(/Skills loaded in these steps/g)).toHaveLength(1);
    expect(text.match(/Earlier steps of this run/g)).toHaveLength(1);
    expect(text.indexOf('# Files at compaction')).toBeGreaterThan(
      text.indexOf('f9.ts'),
    );
    expect(pairingValid(messages)).toBe(true);
  });
});
