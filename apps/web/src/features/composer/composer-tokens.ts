import {
  fileMentions,
  imageAttachments,
  isWorkspaceKind,
  threadMentions,
  uploads,
  type FileMentionAttachment,
  type SentAttachment,
  type Thread,
  type ThreadMentionAttachment,
  type WorkspaceFileEntry,
} from '@agent/agent-models';

import { fileToMention } from './file-mention';

type MentionTokenSpan = {
  start: number;
  end: number;
  raw: string;
  body: string;
};

const SKILL_TOKEN_RE = /(?:^|\s)\/([a-zA-Z0-9_-]+)/g;

type PromptTokenPart = { text: string; token: boolean };

function skillTokenSpans(
  value: string,
): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = [];
  for (const match of value.matchAll(SKILL_TOKEN_RE)) {
    const name = match[1];
    if (!name) continue;
    const raw = `/${name}`;
    const end = match.index + match[0].length;
    out.push({ start: end - raw.length, end });
  }
  return out;
}

export function skillQueryAtCaret(
  value: string,
  caret: number,
): { start: number; query: string } | null {
  const before = value.slice(0, caret);
  const match = /(?:^|\s)(\/[a-zA-Z0-9_-]*)$/.exec(before);
  if (!match) return null;
  const token = match[1];
  return { start: before.length - token.length, query: token.slice(1) };
}

/** All `/name` tokens in the text, deduped case-insensitively, in order. */
export function skillTokensInText(value: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const match of value.matchAll(SKILL_TOKEN_RE)) {
    const key = match[1].toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(match[1]);
  }
  return out;
}

/** Replace the `/query` span at the caret with `/name `; caret lands after the space. */
export function completeSkillToken(
  value: string,
  caret: number,
  name: string,
): { text: string; caret: number } {
  const found = skillQueryAtCaret(value, caret);
  if (!found) return { text: value, caret };
  const token = `/${name} `;
  return {
    text: `${value.slice(0, found.start)}${token}${value.slice(caret)}`,
    caret: found.start + token.length,
  };
}

export function promptTokenParts(value: string): PromptTokenPart[] {
  const marks = [
    ...skillTokenSpans(value),
    ...mentionTokenSpans(value).map((span) => ({
      start: span.start,
      end: span.end,
    })),
  ].sort((a, b) => a.start - b.start);
  const out: PromptTokenPart[] = [];
  let last = 0;
  for (const mark of marks) {
    if (mark.start < last) continue;
    if (mark.start > last) {
      out.push({ text: value.slice(last, mark.start), token: false });
    }
    out.push({ text: value.slice(mark.start, mark.end), token: true });
    last = mark.end;
  }
  if (last < value.length) {
    out.push({ text: value.slice(last), token: false });
  }
  return out;
}

/** `@path` or `@"path with spaces"` — quotes wrap any body that has whitespace. */
export function formatMentionToken(body: string): string {
  const trimmed = body.trim().replaceAll('"', '');
  if (!trimmed) return '@';
  if (/\s/.test(trimmed)) return `@"${trimmed}"`;
  return `@${trimmed}`;
}

export function mentionQueryAtCaret(
  value: string,
  caret: number,
): { start: number; query: string } | null {
  const before = value.slice(0, caret);
  const quoted = /(?:^|\s)@"([^"]*)$/.exec(before);
  if (quoted) {
    return { start: before.lastIndexOf('@'), query: quoted[1] };
  }
  const unquoted = /(?:^|\s)@([^\s"]*)$/.exec(before);
  if (!unquoted) return null;
  return { start: before.lastIndexOf('@'), query: unquoted[1] };
}

/**
 * Every completed `@token` in the text, including repeats. The leading
 * whitespace that anchors the token is not part of the span.
 */
function mentionTokenSpans(value: string): MentionTokenSpan[] {
  const out: MentionTokenSpan[] = [];
  const pattern = /(?:^|\s)(@(?:"([^"]+)"|([^\s@"]+)))/g;
  for (const match of value.matchAll(pattern)) {
    const raw = match[1];
    const body = match[2] ?? match[3] ?? '';
    if (!body) continue;
    const end = match.index + match[0].length;
    const start = end - raw.length;
    out.push({ start, end, raw, body });
  }
  return out;
}

export function mentionTokenBodies(value: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const span of mentionTokenSpans(value)) {
    if (seen.has(span.body)) continue;
    seen.add(span.body);
    out.push(span.body);
  }
  return out;
}

/** Replace the `@query` span at the caret with `@body `; caret lands after the space. */
export function completeMentionToken(
  value: string,
  caret: number,
  body: string,
): { text: string; caret: number } {
  const found = mentionQueryAtCaret(value, caret);
  if (!found) return { text: value, caret };
  const token = `${formatMentionToken(body)} `;
  return {
    text: `${value.slice(0, found.start)}${token}${value.slice(caret)}`,
    caret: found.start + token.length,
  };
}

export function dropMentionTokens(
  value: string,
  drop: (body: string) => boolean,
): string {
  const spans = mentionTokenSpans(value);
  let text = value;
  for (let i = spans.length - 1; i >= 0; i -= 1) {
    const span = spans[i];
    if (!span || !drop(span.body)) continue;
    const before = text.slice(0, span.start);
    const after = text.slice(span.end);
    text = `${before}${after.replace(/^\s/, '')}`;
  }
  return text.replace(/[^\S\n]+/g, ' ').replace(/^\s+/, '');
}

function fileMentionFromPath(path: string): FileMentionAttachment {
  const name = path.includes('/') ? path.slice(path.lastIndexOf('/') + 1) : path;
  return {
    type: 'file',
    id: crypto.randomUUID(),
    path,
    name,
  };
}

function toThreadMention(thread: Thread): ThreadMentionAttachment {
  return {
    type: 'thread',
    id: crypto.randomUUID(),
    threadId: thread.id,
    title: thread.title,
    kind: isWorkspaceKind(thread.kind) ? 'workspace' : 'home',
    ...(thread.workspaceRoot ? { workspaceRoot: thread.workspaceRoot } : {}),
  };
}

export function resolveComposerMentions(
  text: string,
  files: WorkspaceFileEntry[],
  threads: Thread[],
  options: {
    allowFilePaths: boolean;
    pickedThreads?: ReadonlyMap<string, Thread>;
  },
): SentAttachment[] {
  const fileByPath = new Map(files.map((entry) => [entry.path, entry]));
  const out: SentAttachment[] = [];
  for (const body of mentionTokenBodies(text)) {
    const listed = fileByPath.get(body);
    if (listed) {
      out.push(fileToMention(listed));
      continue;
    }
    const thread =
      options.pickedThreads?.get(body) ??
      threads.find((item) => item.title === body);
    if (thread) {
      out.push(toThreadMention(thread));
      continue;
    }
    if (!options.allowFilePaths) continue;
    out.push(fileMentionFromPath(body));
  }
  return out;
}

/** What was attached as a file (images and uploads), not written in the text as an `@` token. */
export function withoutMentions(
  attachments: SentAttachment[] | undefined,
): SentAttachment[] {
  return [...uploads(attachments), ...imageAttachments(attachments)];
}

/** Images and files from the previous send, plus mentions still present as `@` tokens. */
export function mergeEditedAttachments(
  content: string,
  previous: SentAttachment[] | undefined,
): SentAttachment[] | undefined {
  const files = fileMentions(previous);
  const threads = threadMentions(previous);
  const next: SentAttachment[] = withoutMentions(previous);
  for (const body of mentionTokenBodies(content)) {
    const file = files.find((item) => item.path === body);
    if (file) {
      next.push(file);
      continue;
    }
    const thread = threads.find((item) => item.title === body);
    if (thread) {
      next.push(thread);
      continue;
    }
    next.push(fileMentionFromPath(body));
  }
  return next.length > 0 ? next : undefined;
}

export function danglingMentions(
  content: string,
  attachments: SentAttachment[] | undefined,
): {
  files: FileMentionAttachment[];
  threads: ThreadMentionAttachment[];
} {
  const bodies = new Set(mentionTokenBodies(content));
  return {
    files: fileMentions(attachments).filter((item) => !bodies.has(item.path)),
    threads: threadMentions(attachments).filter(
      (item) => !bodies.has(item.title),
    ),
  };
}

export function ensureMentionTokens(
  content: string,
  attachments: SentAttachment[] | undefined,
): string {
  const existing = new Set(mentionTokenBodies(content));
  const prefix: string[] = [];
  for (const file of fileMentions(attachments)) {
    if (existing.has(file.path)) continue;
    prefix.push(formatMentionToken(file.path));
    existing.add(file.path);
  }
  for (const thread of threadMentions(attachments)) {
    if (existing.has(thread.title)) continue;
    prefix.push(formatMentionToken(thread.title));
    existing.add(thread.title);
  }
  if (prefix.length === 0) return content;
  const trimmed = content.trim();
  return trimmed ? `${prefix.join(' ')} ${trimmed}` : prefix.join(' ');
}
