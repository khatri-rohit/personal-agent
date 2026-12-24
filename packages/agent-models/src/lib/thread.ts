/**
 * Thread catalog shapes, workspace roots, and title normalization.
 */

import type { ContextWindowMode } from './context';
import type { ProviderId } from './provider';

export const CHAT_TITLE_MIN_WORDS = 5;
export const CHAT_TITLE_MAX_WORDS = 7;

export function clampChatTitle(title: string, fallback = 'New Chat'): string {
  const plain = title
    .replace(/^[\s#>*+-]+/, '')
    .replace(/\*\*|__|`/g, '');
  const words = plain.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return fallback;
  return words.slice(0, CHAT_TITLE_MAX_WORDS).join(' ');
}

export type ThreadKind = 'home' | 'workspace';

export function normalizeThreadKind(value: unknown): ThreadKind {
  if (value === 'workspace' || value === 'coding') return 'workspace';
  return 'home';
}

export function parseThreadKind(value: unknown): ThreadKind | undefined {
  if (
    value === 'home' ||
    value === 'workspace' ||
    value === 'research' ||
    value === 'coding'
  ) {
    return normalizeThreadKind(value);
  }
  return undefined;
}

export function isWorkspaceKind(kind: ThreadKind | undefined): boolean {
  return kind === 'workspace';
}

export function normalizeWorkspaceRoot(root: string): string {
  return root.trim().replace(/[\\/]+$/, '').replace(/\\/g, '/');
}

export function workspaceRootKey(root: string): string {
  return normalizeWorkspaceRoot(root).toLowerCase();
}

export function sameWorkspaceRoot(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  if (!left || !right) return false;
  return workspaceRootKey(left) === workspaceRootKey(right);
}

export interface Thread {
  id: string;
  title: string;
  model: string;
  /** Missing on a thread from before providers were saved. */
  provider?: ProviderId;
  createdAt: string;
  updatedAt: string;
  pinned?: boolean;
  kind?: ThreadKind;
  workspaceRoot?: string;
  parentThreadId?: string;
  parentRunId?: string;
  contextWindowMode?: ContextWindowMode;
}

export interface ThreadDetail extends Thread {
  subagentProfile?: string;
  running?: boolean;
}

export interface ThreadSpace {
  workspaceRoot: string;
  updatedAt: string;
  threadCount: number;
}

export interface ThreadListResponse {
  threads: Thread[];
  nextCursor?: string | null;
  hasMore?: boolean;
  spaces?: ThreadSpace[];
}
