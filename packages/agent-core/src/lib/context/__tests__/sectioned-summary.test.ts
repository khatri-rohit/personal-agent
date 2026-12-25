import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import type { LedgerEnvelope, ToolOutcome } from '@agent/agent-models';
import { describe, expect, it } from 'vitest';

import '../../tools/registry';
import { buildExtractiveSnapshot } from '../compact-snapshot';
import {
  acceptRunSummary,
  acceptSectionedSummary,
  buildRunSummaryMessages,
  buildSummaryMessages,
  changedFilesFrom,
  changedFilesThrough,
  SUMMARY_SECTIONS,
} from '../sectioned-summary';

const envelope = (
  seq: number,
  record: Record<string, unknown>,
  toolOutcome?: ToolOutcome,
): LedgerEnvelope =>
  ({
    v: 1,
    seq,
    ts: '2026-12-02T00:00:00.000Z',
    threadId: 't',
    runId: 'r',
    record,
    ...(toolOutcome ? { toolOutcome } : {}),
  }) as unknown as LedgerEnvelope;

const editCall = (id: string, path: string) => ({
  role: 'assistant',
  content: '',
  tool_calls: [
    {
      id,
      type: 'function',
      function: { name: 'edit_file', arguments: JSON.stringify({ path }) },
    },
  ],
});

const sure = (...paths: string[]) => paths.map((path) => ({ path, certain: true }));

const reply = SUMMARY_SECTIONS.map((name) => `## ${name}\nnone`).join('\n\n');

describe('changed files in the summary header', () => {
  const ledger = [
    envelope(1, { role: 'user', content: 'fix it' }),
    envelope(2, editCall('c1', 'src/a.ts')),
    envelope(3, {
      role: 'tool',
      tool_call_id: 'c1',
      content: 'Patched src/a.ts\nuniqueness: ok (1 match)',
    }),
    envelope(4, editCall('c2', 'src/b.ts')),
    envelope(
      5,
      {
        role: 'tool',
        tool_call_id: 'c2',
        content: 'Not edited: src/b.ts is not UTF-8 text',
      },
      'error',
    ),
    envelope(6, editCall('c3', 'src/c.ts')),
    envelope(7, {
      role: 'tool',
      tool_call_id: 'c3',
      content: 'Created src/c.ts\nuniqueness: n/a (created)',
    }),
  ];

  it('lists only edits that landed (stored outcome ok), within the compacted span', () => {
    expect(changedFilesThrough(ledger, 7)).toEqual(sure('src/a.ts', 'src/c.ts'));
    expect(changedFilesThrough(ledger, 5)).toEqual(sure('src/a.ts'));
  });

  it("mid-run, reads each call's outcome from the run's record, not the receipt text", () => {
    const messages = [
      { role: 'user', content: 'go' },
      editCall('m1', 'pkg/x.ts'),
      { role: 'tool', tool_call_id: 'm1', content: 'Patched pkg/x.ts' },
      editCall('m2', 'pkg/y.ts'),
      { role: 'tool', tool_call_id: 'm2', content: 'Patched pkg/y.ts' },
    ] as ChatCompletionMessageParam[];
    const stored: Record<string, ToolOutcome> = { m1: 'ok', m2: 'error' };
    expect(
      changedFilesFrom(messages, 1, undefined, (id) => stored[id]),
    ).toEqual(sure('pkg/x.ts'));
  });

  it('says which files only may have changed, and drops the doubt once an edit is seen to land', () => {
    const cut = (id: string) => ({ role: 'tool', tool_call_id: id, content: 'No result: the run stopped.' });
    const rows = [
      envelope(1, { role: 'user', content: 'fix it' }),
      envelope(2, editCall('c1', 'src/a.ts')),
      envelope(3, cut('c1'), 'unknown'),
    ];
    const doubtful = changedFilesThrough(rows, 9);
    expect(doubtful).toEqual([{ path: 'src/a.ts', certain: false }]);
    expect(acceptSectionedSummary(reply, 9, doubtful)).toContain('src/a.ts (not certain');
    const { brief } = buildExtractiveSnapshot({ threadId: 't', model: 'm', envelopes: rows, throughSeq: 9 });
    expect(brief).toContain('src/a.ts (not certain');
    expect(brief).not.toContain('Files read');

    const landed = envelope(5, { role: 'tool', tool_call_id: 'c2', content: 'Patched src/a.ts' }, 'ok');
    const later = [envelope(6, editCall('c3', 'src/a.ts')), envelope(7, cut('c3'), 'unknown')];
    expect(changedFilesThrough([...rows, envelope(4, editCall('c2', 'src/a.ts')), landed, ...later], 9)).toEqual(sure('src/a.ts'));
  });

  it('names every changed file ahead of the clip, whatever the model wrote', () => {
    const long = `${reply}\n${'filler '.repeat(5_000)}`;
    const summary = acceptSectionedSummary(long, 7, sure('src/a.ts', 'src/c.ts'));
    expect(summary).not.toBeNull();
    expect(summary!.split('\n\n')[0]).toContain('src/a.ts, src/c.ts');
  });

  it('the mid-run summary gets the evidence log and the same header line', () => {
    const messages = [
      { role: 'user', content: 'refactor' },
      editCall('m1', 'pkg/x.ts'),
      {
        role: 'tool',
        tool_call_id: 'm1',
        content: 'Patched pkg/x.ts\nuniqueness: ok (1 match)',
      },
    ] as ChatCompletionMessageParam[];
    const prompt = buildRunSummaryMessages({ messages, start: 1 });
    expect(String(prompt[1]?.content)).toContain('# Evidence log');
    expect(String(prompt[1]?.content)).toContain('step 1: edit_file pkg/x.ts');
    const kept = [
      ...messages,
      editCall('m2', 'pkg/kept.ts'),
      { role: 'tool', tool_call_id: 'm2', content: 'Patched pkg/kept.ts' },
    ] as ChatCompletionMessageParam[];
    const cutOnly = String(
      buildRunSummaryMessages({
        messages: kept,
        start: 1,
        end: messages.length,
      })[1]?.content,
    );
    expect(cutOnly).toContain('pkg/x.ts');
    expect(cutOnly).not.toContain('pkg/kept.ts');
    const changed = changedFilesFrom(messages, 1);
    expect(changed).toEqual(sure('pkg/x.ts'));
    expect(acceptRunSummary(reply, changed)).toContain(
      'Files changed in these turns',
    );
  });
});

describe('summary transcript', () => {
  it('keeps the middle turns as short lines instead of dropping them', () => {
    const ledger = Array.from({ length: 100 }, (_, i) =>
      envelope(i + 1, {
        role: 'user',
        content: `turn-${i} ${'x'.repeat(1_200)}`,
      }),
    );
    const text = String(
      buildSummaryMessages({
        envelopes: ledger,
        throughSeq: 100,
        previous: null,
      })[1]?.content,
    );
    expect(text).toContain('turn-0 ');
    expect(text).toContain('turn-99 ');
    expect(text).toContain('turn-60 ');
    expect(text.length).toBeLessThan(45_000);
  });

  it('sends a short span whole', () => {
    const ledger = [
      envelope(1, { role: 'user', content: 'a' }),
      envelope(2, { role: 'assistant', content: 'b' }),
    ];
    const text = String(
      buildSummaryMessages({
        envelopes: ledger,
        throughSeq: 2,
        previous: null,
      })[1]?.content,
    );
    expect(text).toContain('User: a\n\nAssistant: b');
    expect(text).not.toContain('omitted');
  });
});
