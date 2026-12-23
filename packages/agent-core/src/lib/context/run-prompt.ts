/** The live prompt of one run, as the passes that reshape it read it. */
import type {
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from 'openai/resources/chat/completions';

import type { ContextBudget } from '@agent/agent-models';

import type { TraitsOf } from '../tools/traits';

export type RunPrompt = {
  /** The message list; the passes rewrite it in place. */
  messages: ChatCompletionMessageParam[];
  /** Index of the run's first message: earlier turns stay as they are. */
  runStart: number;
  budget: ContextBudget;
  tools: ChatCompletionTool[];
  traitsOf: TraitsOf;
};

/** Stores a full text and returns its sha256, which `recall` reads back. */
export type PutBlob = (text: string) => Promise<string>;
