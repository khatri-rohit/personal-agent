import { describe, expect, it } from 'vitest';
import { emptyThreadPlan, type AgentEvent } from '@agent/agent-models';
import { applyChatEvent, initialChatState } from './chat-store';

const runStarted: AgentEvent = {
  seq: 1,
  type: 'run.started',
  runId: 'parent-run',
  threadId: 'parent-thread',
  mode: 'workspace',
  model: 'parent-model',
  posture: 'agent',
};

describe('a screenshot in the live view', () => {
  it('keeps the file reference of a finished call, and no image bytes', () => {
    const artifact = { name: `${'a'.repeat(64)}.png`, kind: 'image' as const, mime: 'image/png', bytes: 68 };
    let state = applyChatEvent(initialChatState(), runStarted);
    state = applyChatEvent(state, {
      seq: 2,
      type: 'tool.started',
      runId: 'parent-run',
      toolCallId: 'shot',
      toolName: 'browser_take_screenshot',
      argsPreview: {},
    });
    state = applyChatEvent(state, {
      seq: 3,
      type: 'tool.completed',
      runId: 'parent-run',
      toolCallId: 'shot',
      toolName: 'browser_take_screenshot',
      durationMs: 5,
      resultPreview: 'browser_take_screenshot: done.',
      outcome: 'ok',
      artifacts: [artifact],
    });
    expect(state.activeRun?.toolActivity[0]?.artifacts).toEqual([artifact]);
    expect(JSON.stringify(state)).not.toContain('base64');
  });
});

describe('sub-agent activity', () => {
  it('keeps the resolved child model from subrun.started', () => {
    const running = applyChatEvent(initialChatState(), runStarted);
    const state = applyChatEvent(running, {
      seq: 2,
      type: 'subrun.started',
      runId: 'parent-run',
      subRunId: 'child-run',
      parentRunId: 'parent-run',
      subThreadId: 'child-thread',
      profile: 'explore',
      model: 'child-model',
      task: 'Find the model wiring',
    });

    expect(state.activeRun?.subagentActivity[0]).toMatchObject({
      subRunId: 'child-run',
      model: 'child-model',
      status: 'running',
    });
  });
});

describe('the plan during a run', () => {
  const update = (seq: number, status: 'in_progress' | 'completed') =>
    ({
      seq,
      type: 'plan.updated',
      runId: 'parent-run',
      threadId: 'parent-thread',
      plan: {
        ...emptyThreadPlan('parent-thread'),
        todos: [{ id: 'a', content: 'Read the code', status }],
      },
    }) satisfies AgentEvent;

  it('takes each update live, and keeps the last one when the run is stopped', () => {
    let state = applyChatEvent(initialChatState(), runStarted);
    state = applyChatEvent(state, update(2, 'in_progress'));
    expect(state.plan?.todos[0].status).toBe('in_progress');
    state = applyChatEvent(state, update(3, 'completed'));
    expect(state.plan?.todos[0].status).toBe('completed');
    state = applyChatEvent(state, {
      seq: 4,
      type: 'run.error',
      runId: 'parent-run',
      error: 'cancelled',
      cancelled: true,
    });
    expect(state.plan?.todos[0].status).toBe('completed');
  });
});
