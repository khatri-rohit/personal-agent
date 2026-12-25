import { describe, expect, it } from 'vitest';
import type { Message, ToolArtifact } from '@agent/agent-models';

import { buildTurnTimeline } from './turn-timeline';

const SHOT: ToolArtifact = {
  name: `${'a'.repeat(64)}.png`,
  kind: 'image',
  mime: 'image/png',
  bytes: 70,
  width: 1,
  height: 1,
};

const user: Message = {
  id: 'u1',
  threadId: 't1',
  runId: null,
  role: 'user',
  content: 'look',
  status: 'complete',
  createdAt: '',
};

function askOf(id: string, callId: string, name: string): Message {
  return {
    id,
    threadId: 't1',
    runId: 'r1',
    role: 'assistant',
    content: '',
    toolCalls: [{ id: callId, type: 'function', function: { name, arguments: '{}' } }],
    status: 'complete',
    createdAt: '',
  };
}

function shotOf(callId: string): Message {
  return {
    id: `row-${callId}`,
    threadId: 't1',
    runId: 'r1',
    role: 'tool',
    content: 'browser_take_screenshot: done.',
    toolCallId: callId,
    status: 'complete',
    createdAt: '',
    artifacts: [SHOT],
  };
}

function shape(
  steps: ReturnType<typeof buildTurnTimeline>,
): string[] {
  return steps.map((step) =>
    step.type === 'tools' || step.type === 'picture'
      ? `${step.type}:${step.key}`
      : step.type,
  );
}

it('shows a call without a result as cut off, never as skipped or done', () => {
  const [group] = buildTurnTimeline({ replies: [user, askOf('a1', 'c1', 'edit_file')], liveActivity: [] });
  const row = group?.type === 'tools' ? group.rows[0] : undefined;
  expect(row?.status).toBe('cut_off');
  expect(row?.result).toMatch(/not known/);
});

describe('a screenshot in the turn', () => {
  const ledger = [user, askOf('a1', 'c1', 'browser_take_screenshot'), shotOf('c1')];

  it('follows the steps that led to it, and a later call starts a new group', () => {
    const steps = buildTurnTimeline({
      replies: [
        ...ledger,
        askOf('a2', 'c2', 'browser_click'),
        {
          id: 'row-c2',
          threadId: 't1',
          runId: 'r1',
          role: 'tool',
          content: 'browser_click: done.',
          toolCallId: 'c2',
          status: 'complete',
          createdAt: '',
        },
      ],
      liveActivity: [],
    });
    expect(shape(steps)).toEqual([
      'tools:tools-c1',
      'picture:picture-c1',
      'tools:tools-c2',
    ]);
  });

  it('has the same place and the same key while the run is live, so nothing moves when the run settles', () => {
    const live = buildTurnTimeline({
      replies: [user],
      liveActivity: [
        {
          toolCallId: 'c1',
          toolName: 'browser_take_screenshot',
          status: 'done',
          seq: 3,
          resultPreview: 'browser_take_screenshot: done.',
          artifacts: [SHOT],
        },
      ],
    });
    expect(shape(live)).toEqual(shape(buildTurnTimeline({ replies: ledger, liveActivity: [] })));
  });
});
