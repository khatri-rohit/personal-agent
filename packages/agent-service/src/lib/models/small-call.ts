/** One model call outside a run: no tools, no stream. Every one goes through here, so none is missing from the usage. */
import type { ChatCompletionCreateParamsNonStreaming } from 'openai/resources/chat/completions';

import { getClient, parseTokenUsage } from '@agent/agent-core';
import type { ProviderId } from '@agent/agent-models';

import { appendRow, listPriceUsd, type SideCallUse } from '../usage/usage-files';

/** The reply's text; throws when the call fails or takes too long. */
export async function smallCall(call: {
  home: string;
  use: SideCallUse;
  provider: ProviderId;
  threadId: string;
  /** `reasoning_effort` takes more values than the SDK knows. */
  params: Omit<ChatCompletionCreateParamsNonStreaming, 'reasoning_effort'> & { reasoning_effort?: string };
  timeoutMs: number;
}): Promise<string> {
  const { home, use, provider, threadId, params, timeoutMs } = call;
  const completion = await getClient(provider, threadId).chat.completions.create(
    params as ChatCompletionCreateParamsNonStreaming,
    { signal: AbortSignal.timeout(timeoutMs) },
  );
  const usage = parseTokenUsage(completion.usage);
  if (usage)
    void appendRow(home, 'side-calls.jsonl', {
      ts: new Date().toISOString(),
      threadId,
      use,
      model: params.model,
      endpoint: provider,
      usage,
      listUsd: listPriceUsd(provider, params.model, usage),
    });
  return completion.choices[0]?.message?.content ?? '';
}
