/** Puts the text of attached files into the thread, so its ledger holds only references. */
import {
  MAX_UPLOADS_TEXT_BYTES,
  textLines,
  utf8Bytes,
  type MessageAttachment,
  type SentAttachment,
} from '@agent/agent-models';

import type { ThreadStore } from '../threads/thread-store';

/**
 * A new file becomes a blob named by its content, so storing it twice changes
 * nothing. A file sent again by an edit or a retry must already be in this
 * thread. A string is the refusal.
 */
export async function storeUploads(
  store: ThreadStore,
  threadId: string,
  sent: SentAttachment[],
): Promise<MessageAttachment[] | string> {
  const out: MessageAttachment[] = [];
  let bytes = 0;
  for (const attachment of sent) {
    if (attachment.type !== 'upload') {
      out.push(attachment);
      continue;
    }
    const { id, name, source } = attachment;
    let text: string;
    let sha256: string;
    if ('text' in attachment) {
      text = attachment.text;
      bytes += utf8Bytes(text);
      if (bytes > MAX_UPLOADS_TEXT_BYTES)
        return 'The attached files have more than 2 MB of text together. Send them in more than one message.';
      sha256 = await store.putBlob(threadId, text);
    } else {
      sha256 = attachment.sha256;
      try {
        text = await store.readBlobText(threadId, sha256);
      } catch {
        return `"${name}" is not in this chat. Attach it again.`;
      }
    }
    out.push({
      type: 'upload',
      id,
      name,
      source,
      sha256,
      chars: text.length,
      lines: textLines(text),
    });
  }
  return out;
}
