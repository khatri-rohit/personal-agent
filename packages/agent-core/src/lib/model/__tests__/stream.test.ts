import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { configureProviders } from '../client';
import { streamModelTurn } from '../stream';

let sent: { headers: Headers; body: Record<string, unknown> }[] = [];

beforeEach(() => {
  sent = [];
  configureProviders((provider) => ({ url: `http://${provider}/v1`, apiKey: 'k', ...(provider === 'opencode' ? { userAgent: 'pa-ai/1.0.0' } : {}) }));
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    sent.push({ headers: new Headers(init.headers), body: JSON.parse(String(init.body)) as Record<string, unknown> });
    const chunk = { choices: [{ index: 0, delta: { content: 'Hi', reasoning_content: 'hmm' }, finish_reason: 'stop' }] };
    return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
  });
});
afterEach(() => vi.unstubAllGlobals());

const messages = [
  { role: 'user' as const, content: 'q' },
  { role: 'assistant' as const, content: null, tool_calls: [{ id: '1', type: 'function' as const, function: { name: 'f', arguments: '{}' } }] },
  { role: 'tool' as const, tool_call_id: '1', content: 'r' },
];
const params = { model: 'm', stream: true, stream_options: { include_usage: true }, temperature: 0.2 };

describe('a request', () => {
  it('to Ollama is exactly what it was before OpenCode', async () => {
    const turn = await streamModelTurn('m', messages, { definitions: [] }, undefined, { provider: 'cloud', conversationId: 'thread', temperature: 0.2 });
    expect(sent[0]!.body).toEqual({ ...params, messages, tools: [] });
    expect(sent[0]!.headers.has('x-opencode-session')).toBe(false);
    expect(sent[0]!.headers.get('user-agent')).toMatch(/^OpenAI/);
    expect(turn).toEqual({ content: 'Hi', toolCalls: [], finishReason: 'stop' });
  });

  it('to OpenCode has no empty tool list, no null text, and every reasoning field', async () => {
    const turn = await streamModelTurn('m', messages, { definitions: [] }, undefined, {
      provider: 'opencode',
      conversationId: 'thread',
      temperature: 0.2,
      reasoningField: 'reasoning_content',
    });
    expect(sent[0]!.body).toEqual({ ...params, messages: [messages[0], { ...messages[1], content: '', reasoning_content: '' }, messages[2]] });
    expect(sent[0]!.headers.get('x-opencode-session')).toBe('thread');
    expect(sent[0]!.headers.get('user-agent')).toBe('pa-ai/1.0.0');
    expect(turn.reasoning).toBe('hmm');
  });
});
