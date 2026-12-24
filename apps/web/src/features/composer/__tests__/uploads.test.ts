/** Attached files stay with a draft and with an edited message. */
import type { SentAttachment } from '@agent/agent-models';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadComposerDraft, saveComposerDraft } from '../composer-draft';
import { mergeEditedAttachments } from '../composer-tokens';

const draft: SentAttachment = {
  type: 'upload',
  id: 'u1',
  name: 'a.csv',
  source: { kind: 'text' },
  text: 'a,b',
};
const stored: SentAttachment = {
  type: 'upload',
  id: 'u2',
  name: 'scan.pdf',
  source: { kind: 'pdf', pages: 2, ocrPages: [1] },
  sha256: 'a'.repeat(64),
  chars: 3,
  lines: 1,
};

describe('attached files', () => {
  beforeEach(() => {
    const items = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => items.get(key) ?? null,
      setItem: (key: string, value: string) => items.set(key, value),
      removeItem: (key: string) => items.delete(key),
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('stay in an unsent draft after a reload, also without any text', () => {
    saveComposerDraft('t1', { content: '', attachments: [draft] });
    expect(loadComposerDraft('t1')?.attachments).toEqual([draft]);
  });

  it('stay with a message that is edited or sent again', () => {
    expect(mergeEditedAttachments('new words', [stored])).toEqual([stored]);
  });
});
