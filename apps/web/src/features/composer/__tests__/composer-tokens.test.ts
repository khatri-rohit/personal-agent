import { describe, expect, it } from 'vitest';
import type { Thread, WorkspaceFileEntry } from '@agent/agent-models';

import {
  completeMentionToken,
  danglingMentions,
  dropMentionTokens,
  ensureMentionTokens,
  formatMentionToken,
  mentionQueryAtCaret,
  mentionTokenBodies,
  mergeEditedAttachments,
  promptTokenParts,
  resolveComposerMentions,
} from '../composer-tokens';

const files: WorkspaceFileEntry[] = [
  { path: 'apps/agent/src/main.ts', name: 'main.ts', kind: 'file' },
  { path: 'docs/my file.ts', name: 'my file.ts', kind: 'file' },
  { path: 'src', name: 'src', kind: 'folder' },
];

const chat: Thread = {
  id: 'thr-1',
  title: 'Fix login',
  model: 'm',
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  kind: 'home',
};

describe('promptTokenParts', () => {
  it('marks skills and @mentions so the prompt can highlight them', () => {
    expect(promptTokenParts('use /review on @src @"Fix login" please')).toEqual(
      [
        { text: 'use ', token: false },
        { text: '/review', token: true },
        { text: ' on ', token: false },
        { text: '@src', token: true },
        { text: ' ', token: false },
        { text: '@"Fix login"', token: true },
        { text: ' please', token: false },
      ],
    );
  });
});

describe('formatMentionToken', () => {
  it('quotes bodies that contain spaces', () => {
    expect(formatMentionToken('src/main.ts')).toBe('@src/main.ts');
    expect(formatMentionToken('docs/my file.ts')).toBe('@"docs/my file.ts"');
    expect(formatMentionToken('Fix login')).toBe('@"Fix login"');
  });
});

describe('mentionQueryAtCaret', () => {
  it('starts at @ after whitespace, not inside an email', () => {
    expect(mentionQueryAtCaret('@foo', 4)).toEqual({ start: 0, query: 'foo' });
    expect(mentionQueryAtCaret('see @fo', 7)).toEqual({
      start: 4,
      query: 'fo',
    });
    expect(mentionQueryAtCaret('user@host', 9)).toBeNull();
    expect(mentionQueryAtCaret('@"my fi', 7)).toEqual({
      start: 0,
      query: 'my fi',
    });
  });
});

describe('completeMentionToken', () => {
  it('replaces the live @query with a path token, like /skill', () => {
    const next = completeMentionToken('see @fo', 7, 'apps/agent/src/main.ts');
    expect(next.text).toBe('see @apps/agent/src/main.ts ');
    expect(next.caret).toBe(next.text.length);
  });

  it('quotes a thread title with spaces', () => {
    const next = completeMentionToken('@Fix', 4, 'Fix login');
    expect(next.text).toBe('@"Fix login" ');
  });
});

describe('mentionTokenBodies', () => {
  it('reads unquoted and quoted tokens, skipping emails', () => {
    expect(
      mentionTokenBodies(
        'Look at @src and @"docs/my file.ts" then user@host.com',
      ),
    ).toEqual(['src', 'docs/my file.ts']);
  });
});

describe('resolveComposerMentions', () => {
  it('maps path tokens to files and titles to threads', () => {
    const attachments = resolveComposerMentions(
      '@src @"Fix login" @apps/agent/src/main.ts',
      files,
      [chat],
      { allowFilePaths: true },
    );
    expect(attachments.map((item) => item.type)).toEqual([
      'folder',
      'thread',
      'file',
    ]);
  });

  it('does not treat unknown @tokens as files on Home', () => {
    expect(
      resolveComposerMentions('@src/secret.ts', files, [chat], {
        allowFilePaths: false,
      }),
    ).toEqual([]);
  });
});

describe('ensureMentionTokens / danglingMentions', () => {
  it('lifts chip-era attachments into @tokens and then treats them as in-text', () => {
    const attachments = [
      {
        type: 'file' as const,
        id: 'f1',
        path: 'src/loop.ts',
        name: 'loop.ts',
      },
      {
        type: 'thread' as const,
        id: 't1',
        threadId: 'thr-1',
        title: 'Fix login',
        kind: 'home' as const,
      },
    ];
    const content = ensureMentionTokens('please review', attachments);
    expect(content).toBe('@src/loop.ts @"Fix login" please review');
    expect(danglingMentions(content, attachments)).toEqual({
      files: [],
      threads: [],
    });
    expect(danglingMentions('please review', attachments).files).toHaveLength(
      1,
    );
  });
});

describe('dropMentionTokens', () => {
  it('removes file tokens and leaves thread titles', () => {
    expect(
      dropMentionTokens('@src @"Fix login" please', (body) => body === 'src'),
    ).toBe('@"Fix login" please');
  });
});

describe('mergeEditedAttachments', () => {
  it('keeps images and mentions still present as tokens', () => {
    const previous = [
      {
        type: 'file' as const,
        id: 'f1',
        path: 'src/loop.ts',
        name: 'loop.ts',
      },
      {
        id: 'i1',
        mimeType: 'image/png',
        dataUrl: 'data:image/png;base64,AA==',
      },
    ];
    const next = mergeEditedAttachments('@src/loop.ts changed', previous);
    expect(next).toHaveLength(2);
    expect(next?.some((item) => item.type === 'file')).toBe(true);
    expect(next?.some((item) => 'mimeType' in item)).toBe(true);
  });
});
