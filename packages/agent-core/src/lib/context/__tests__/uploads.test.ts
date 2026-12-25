/** What is left of an attached file after compaction, and for another chat that reads this one. */
import type { LedgerEnvelope, UploadAttachment } from '@agent/agent-models';
import { describe, expect, it } from 'vitest';

import { threadMessages } from '../../tools/read-thread';
import { compactedTurns } from '../prefix-text';

const scan: UploadAttachment = {
  type: 'upload',
  id: 'u1',
  name: 'march.pdf',
  source: { kind: 'pdf', pages: 5, ocrPages: [2, 3, 5] },
  sha256: 'ab'.repeat(32),
  chars: 900,
  lines: 40,
};
const envelope: LedgerEnvelope = {
  v: 1,
  seq: 1,
  ts: '2026-12-24T00:00:00.000Z',
  threadId: 't1',
  runId: null,
  record: { role: 'user', content: 'Read this' },
  attachments: [scan],
};

describe('an attached file outside its own message', () => {
  it('stays listed, with its id and the scan warning, after its turn is compacted', () => {
    const text = compactedTurns(
      { v: 1, threadId: 't1', throughSeq: 1, summary: 'S', createdAt: '' } as never,
      [envelope],
    );
    expect(text).toContain(
      '"march.pdf" (PDF, 5 pages, 40 lines, 900 characters; file_id abababababab). Pages 2–3, 5 read from a scan by OCR: words and numbers there can be wrong',
    );
  });

  it('is named, not offered, when another chat reads the thread', () => {
    expect(threadMessages([envelope])).toEqual([
      'User\nRead this\n[file "march.pdf", not readable from here]',
    ]);
  });
});
