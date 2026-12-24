/**
 * Chat messages, attachments, and HTTP parsing for user sends.
 */

import type { ToolArtifact } from './artifact';
import type { ThreadKind } from './thread';
import type { ToolOutcome } from './tool-outcome';
import {
  MAX_UPLOADS,
  parseUpload,
  type UploadAttachment,
  type UploadDraft,
} from './upload';

export type MessageRole = 'user' | 'assistant' | 'tool';

export type MessageStatus = 'complete' | 'interrupted';

export type ImageAttachment = {
  type?: 'image';
  id: string;
  mimeType: string;
  dataUrl: string;
  name?: string;
};

export type ThreadMentionAttachment = {
  type: 'thread';
  id: string;
  threadId: string;
  title: string;
  kind: ThreadKind;
  workspaceRoot?: string;
};

/** Workspace-relative POSIX path. Resolved by read_file / glob / grep, never inlined. */
export type FileMentionAttachment = {
  type: 'file' | 'folder';
  id: string;
  path: string;
  name: string;
};

export type MessageAttachment =
  | ImageAttachment
  | ThreadMentionAttachment
  | FileMentionAttachment
  | UploadAttachment;

/** What a request may carry: also files whose text is not stored yet. */
export type SentAttachment = MessageAttachment | UploadDraft;

export const MAX_THREAD_MENTIONS = 6;

export const MAX_FILE_MENTIONS = 6;

export const MAX_IMAGE_ATTACHMENTS = 20;

export const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

export const IMAGE_MIME_TYPES: readonly string[] = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
];

export function approximateDataUrlBytes(dataUrl: string): number {
  const comma = dataUrl.indexOf(',');
  const base64 = comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
  return Math.ceil((base64.length * 3) / 4);
}

const THREAD_KINDS: readonly string[] = ['home', 'workspace'];

/** POSIX path relative to the workspace root: no `..`, no leading slash, no backslash. */
export function parseWorkspaceRelPath(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.startsWith('/') || trimmed.includes('\\') || trimmed.includes('\0')) {
    return null;
  }
  const parts = trimmed.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return null;
  return trimmed;
}

export function parseMessageAttachments(
  raw: unknown,
): SentAttachment[] | string {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) return 'attachments must be an array';
  const out: SentAttachment[] = [];
  let uploaded = 0;
  let images = 0;
  let mentions = 0;
  let files = 0;
  for (const item of raw) {
    if (!item || typeof item !== 'object') return 'invalid attachment';
    const a = item as Record<string, unknown>;
    if (a.type === 'thread') {
      if (
        typeof a.id !== 'string' ||
        typeof a.threadId !== 'string' ||
        typeof a.title !== 'string' ||
        typeof a.kind !== 'string' ||
        !THREAD_KINDS.includes(a.kind) ||
        (a.workspaceRoot !== undefined && typeof a.workspaceRoot !== 'string')
      ) {
        return 'invalid thread mention';
      }
      if (++mentions > MAX_THREAD_MENTIONS) {
        return `at most ${MAX_THREAD_MENTIONS} thread mentions per message`;
      }
      out.push({
        type: 'thread',
        id: a.id,
        threadId: a.threadId,
        title: a.title,
        kind: a.kind as ThreadKind,
        ...(typeof a.workspaceRoot === 'string' ? { workspaceRoot: a.workspaceRoot } : {}),
      });
      continue;
    }
    if (a.type === 'file' || a.type === 'folder') {
      const path = parseWorkspaceRelPath(a.path);
      if (
        typeof a.id !== 'string' ||
        !path ||
        typeof a.name !== 'string' ||
        a.name.trim() === ''
      ) {
        return 'invalid file mention';
      }
      if (++files > MAX_FILE_MENTIONS) {
        return `at most ${MAX_FILE_MENTIONS} file mentions per message`;
      }
      out.push({
        type: a.type,
        id: a.id,
        path,
        name: a.name,
      });
      continue;
    }
    if (a.type === 'upload') {
      const upload = parseUpload(a);
      if (typeof upload === 'string') return upload;
      if (++uploaded > MAX_UPLOADS) {
        return `at most ${MAX_UPLOADS} files per message`;
      }
      out.push(upload);
      continue;
    }
    if (a.type !== undefined && a.type !== 'image') return 'invalid attachment';
    if (
      typeof a.id !== 'string' ||
      typeof a.mimeType !== 'string' ||
      typeof a.dataUrl !== 'string' ||
      (a.name !== undefined && typeof a.name !== 'string')
    ) {
      return 'invalid image attachment';
    }
    if (!IMAGE_MIME_TYPES.includes(a.mimeType)) {
      return 'Only PNG, JPEG, WebP, and GIF images are supported.';
    }
    if (!a.dataUrl.startsWith(`data:${a.mimeType};base64,`)) {
      return 'image dataUrl does not match its mimeType';
    }
    if (approximateDataUrlBytes(a.dataUrl) > MAX_IMAGE_BYTES) {
      return 'Image is too large (max 4 MB).';
    }
    if (++images > MAX_IMAGE_ATTACHMENTS) {
      return `at most ${MAX_IMAGE_ATTACHMENTS} images per message`;
    }
    out.push(a as ImageAttachment);
  }
  return out;
}

export function isThreadMention(
  attachment: SentAttachment,
): attachment is ThreadMentionAttachment {
  return attachment.type === 'thread';
}

export function isFileMention(
  attachment: SentAttachment,
): attachment is FileMentionAttachment {
  return attachment.type === 'file' || attachment.type === 'folder';
}

export function isImageAttachment(
  attachment: SentAttachment,
): attachment is ImageAttachment {
  return attachment.type === 'image' || attachment.type === undefined;
}

export function isUpload<T extends SentAttachment>(
  attachment: T,
): attachment is Extract<T, { type: 'upload' }> {
  return attachment.type === 'upload';
}

export function uploads<T extends SentAttachment>(
  list: T[] | undefined,
): Extract<T, { type: 'upload' }>[] {
  return (list ?? []).filter(isUpload<T>);
}

export function imageAttachments(
  list: SentAttachment[] | undefined,
): ImageAttachment[] {
  return (list ?? []).filter(isImageAttachment);
}

export function threadMentions(
  list: SentAttachment[] | undefined,
): ThreadMentionAttachment[] {
  return (list ?? []).filter(isThreadMention);
}

export function fileMentions(
  list: SentAttachment[] | undefined,
): FileMentionAttachment[] {
  return (list ?? []).filter(isFileMention);
}

export interface Message {
  id: string;
  threadId: string;
  runId: string | null;
  role: MessageRole;
  content: string;
  /** A message just sent by this page can still hold its files' text. */
  attachments?: SentAttachment[];
  toolCalls?: PendingToolCall[];
  toolCallId?: string;
  toolOutcome?: ToolOutcome;
  artifacts?: ToolArtifact[];
  status: MessageStatus;
  createdAt: string;
  durationMs?: number;
  runDurationMs?: number;
}

export interface PendingToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}
