import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import { describe, expect, it } from 'vitest';

import { harnessMessage } from '../../context/message-origin';
import { Prompt } from '../prompt';

const user = (content: string): ChatCompletionMessageParam => ({ role: 'user', content });

describe('Prompt', () => {
  it('starts the run after the earlier turns, which count as already sent', () => {
    const earlier = [user('earlier turn')];
    const prompt = new Prompt(earlier);
    expect(prompt.runStart).toBe(1);
    expect(prompt.cachedThrough).toBe(1);
    expect(prompt.list).toBe(earlier);
  });

  it('keeps cachedThrough at what the last call sent until the next call is marked', () => {
    const prompt = new Prompt([user('earlier')]);
    prompt.append(user('go'));
    expect(prompt.cachedThrough).toBe(1);
    prompt.markCached();
    expect(prompt.cachedThrough).toBe(2);
    prompt.append(user('next'));
    expect(prompt.cachedThrough).toBe(2);
  });

  it('refuses to rewrite a message from an earlier turn, and allows this run’s messages', () => {
    const prompt = new Prompt([user('earlier')]);
    prompt.append(user('go'));
    expect(() => prompt.replaceAt(0, user('rewritten'))).toThrow(RangeError);
    expect(prompt.list[0]).toEqual(user('earlier'));
    prompt.replaceAt(1, user('replaced'));
    expect(prompt.list[1]).toEqual(user('replaced'));
  });

  it('accepts a reshape that keeps the earlier turns as they were and rejects one that changes them', () => {
    const earlier = user('earlier');
    const prompt = new Prompt([earlier]);
    prompt.append(user('a'));
    prompt.append(user('b'));
    prompt.replaceAll([earlier, user('folded')]);
    expect(prompt.list).toEqual([earlier, user('folded')]);
    expect(() => prompt.replaceAll([user('other')])).toThrow(RangeError);
    expect(prompt.list[0]).toBe(earlier);
  });

  it('finds and drops only this run’s task record message', () => {
    const earlierRecord = harnessMessage('record', 'earlier record');
    const prompt = new Prompt([user('earlier'), earlierRecord]);
    expect(prompt.recordIndex()).toBeNull();
    prompt.append(harnessMessage('record', 'first'));
    prompt.append(user('step'));
    prompt.append(harnessMessage('record', 'second'));
    expect(prompt.recordIndex()).toBe(2);
    prompt.removeRecords();
    expect(prompt.recordIndex()).toBeNull();
    expect(prompt.list).toEqual([user('earlier'), earlierRecord, user('step')]);
  });
});
