/**
 * The live prompt of one run: the message list, the index where this run's
 * messages start (earlier turns stay frozen), and the length the last model
 * call sent (the prefix a provider cache can reuse).
 */
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';

import type { ContextBudget, HarnessFlags } from '@agent/agent-models';

import { stubLiveToolResults } from '../context/assemble-context';
import { isRecordMessage, removeRecordMessages } from './record-message';

export class Prompt {
  /** Index of this run's first message; nothing before it is rewritten by the run. */
  readonly runStart: number;
  private readonly items: ChatCompletionMessageParam[];
  private sent: number;

  constructor(messages: ChatCompletionMessageParam[]) {
    this.items = messages;
    this.runStart = messages.length;
    this.sent = messages.length;
  }

  /** The messages, for the context helpers that read or reshape the list. */
  get list(): ChatCompletionMessageParam[] {
    return this.items;
  }

  /** The live prompt's length at the last model call: the cached prefix ends here. */
  get cachedThrough(): number {
    return this.sent;
  }

  append(message: ChatCompletionMessageParam): void {
    this.items.push(message);
  }

  /** Replace a message of this run; a message from an earlier turn is never rewritten. */
  replaceAt(index: number, message: ChatCompletionMessageParam): void {
    if (index < this.runStart)
      throw new RangeError(
        `prompt index ${index} is before the run start ${this.runStart}`,
      );
    this.items[index] = message;
  }

  /** Swap in a reshaped copy of the list; the turn prefix must be the same messages. */
  replaceAll(after: ChatCompletionMessageParam[]): void {
    for (let i = 0; i < this.runStart; i++) {
      if (this.items[i] !== after[i])
        throw new RangeError(
          `prompt reshape rewrote message ${i} of an earlier turn`,
        );
    }
    this.items.splice(0, this.items.length, ...after);
  }

  /** Stub oversized tool results in place (earlier turns too, as assembleContext does). */
  stub(
    budget: ContextBudget,
    flags: HarnessFlags,
    onStubbed?: (toolCallId: string) => void,
  ): number {
    return stubLiveToolResults(
      this.items,
      budget,
      this.runStart,
      flags,
      onStubbed,
    );
  }

  /** Drop this run's task record message(s); the next one replaces them. */
  removeRecords(): void {
    removeRecordMessages(this.items, this.runStart);
  }

  /** Index of this run's task record message, when one is in the list. */
  recordIndex(): number | null {
    for (let i = this.runStart; i < this.items.length; i++) {
      if (isRecordMessage(this.items[i])) return i;
    }
    return null;
  }

  /** A model call is about to send the list as it stands (the card never joins it). */
  markCached(): void {
    this.sent = this.items.length;
  }
}
