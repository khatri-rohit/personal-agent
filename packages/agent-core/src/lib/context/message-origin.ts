/** Tag harness user-role messages so readers can separate them from the user. */
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import type { ChatContentPart } from '@agent/agent-models';

export type UserRoleOrigin =
  | 'user'
  | 'note'
  | 'record'
  | 'card'
  | 'image';

type HarnessKind = Exclude<UserRoleOrigin, 'user'>;

/** Header of a harness note (when `flags.harnessNotes` is on). */
export const HARNESS_NOTE_PREFIX = '[Harness note, not from the user]';
/** Header of the task record message. */
export const RECORD_MESSAGE_PREFIX =
  "[Task record: this run's findings so far, written by the harness at its last prompt boundary, not from the user]";
/** Header of the harness card. */
export const CARD_HEADER = "[Harness card: this run's state, rebuilt every step by the harness, not from the user]";
/** Header of a screenshot the harness showed. Survives a copy; not a user turn. */
export const IMAGE_HEADER =
  '[Screenshot of the page, from the harness, not from the user]';

const HEADERS: Array<[string, HarnessKind]> = [
  [CARD_HEADER, 'card'],
  [RECORD_MESSAGE_PREFIX, 'record'],
  [IMAGE_HEADER, 'image'],
  [HARNESS_NOTE_PREFIX, 'note'],
];

function headerText(
  content: ChatCompletionMessageParam['content'],
): string | null {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return null;
  for (const part of content) {
    if (part.type === 'text' && typeof part.text === 'string') return part.text;
  }
  return null;
}

const HARNESS_WRITTEN = new WeakMap<object, HarnessKind>();

/** A user-role message written by the harness, remembered as such. */
export function harnessMessage(
  kind: HarnessKind,
  content: string | ChatContentPart[],
): ChatCompletionMessageParam {
  const message: ChatCompletionMessageParam = { role: 'user', content };
  HARNESS_WRITTEN.set(message, kind);
  return message;
}

/** Who wrote this message, for a user-role message; null for any other role. */
export function originOf(message: ChatCompletionMessageParam | undefined): UserRoleOrigin | null {
  if (message?.role !== 'user') return null;
  const recorded = HARNESS_WRITTEN.get(message);
  if (recorded) return recorded;
  const text = headerText(message.content);
  if (text) {
    for (const [header, kind] of HEADERS) if (text.startsWith(header)) return kind;
  }
  return 'user';
}

export const HARNESS_CONTEXT_OPEN =
  '[Context from the harness for this message. The user did not write it.]';
export const HARNESS_CONTEXT_CLOSE =
  "[End of harness context. The user's message follows.]";

/**
 * The skills a user named and the threads and files they attached lead the
 * message's text between these lines, as references (names, ids, paths).
 * They are not the user's words.
 */
export const ATTACHMENTS_OPEN =
  "[The user attached these to this message. Load a skill with load_skill. Read a thread with read_thread. Read a file with read_file. Explore a folder with glob or grep. Not the user's own words.]";
export const ATTACHMENTS_CLOSE = "[End of attachments. The user's message follows.]";

function withoutBlock(text: string, open: string, close: string): string {
  if (!text.startsWith(open)) return text;
  const end = text.indexOf(close);
  return end < 0 ? text : text.slice(end + close.length).trimStart();
}

/** The user's own words of a text with the harness context header and/or attachments in front. */
export function withoutHarnessContext(text: string): string {
  return withoutBlock(
    withoutBlock(text, HARNESS_CONTEXT_OPEN, HARNESS_CONTEXT_CLOSE),
    ATTACHMENTS_OPEN,
    ATTACHMENTS_CLOSE,
  );
}

/**
 * What the user wrote in this message: its text without the harness context
 * header. Null for a message the user did not write (another role, or a
 * user-role message from the harness).
 */
export function userTextOf(message: ChatCompletionMessageParam | undefined): string | null {
  if (!message || originOf(message) !== 'user') return null;
  const text =
    typeof message.content === 'string'
      ? message.content
      : (message.content ?? [])
          .map((part) => (part.type === 'text' ? part.text : ''))
          .filter(Boolean)
          .join('\n\n');
  return withoutHarnessContext(text);
}

/**
 * What the user asked in the current turn: the newest message the user
 * wrote, in their own words. Harness-written user-role messages after it
 * (notes, the task record) are skipped.
 */
export function currentUserRequest(messages: ChatCompletionMessageParam[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const text = userTextOf(messages[i]);
    if (text !== null) return text;
  }
  return undefined;
}
