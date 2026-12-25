/**
 * Thread ledger tape: durable records, envelope metadata, and UI/chat projections.
 * Folding records in seq order must match the loop messages before compaction.
 */

import type { Snapshot } from './context';
import type { ThreadPlan } from './plan';
import type { QueuedMessage } from './queue';
import type { ActiveRun, ChatMessage, ChatContentPart } from './run';
import type { ThreadLastRun } from './thread-last-run';
import {
  isImageAttachment,
  type Message,
  type MessageAttachment,
  type PendingToolCall,
} from './message';
import { legacyToolOutcome, type ToolOutcome } from './tool-outcome';
import type { ToolArtifact } from './artifact';

export type LedgerRecord =
  | LedgerSystemRecord
  | LedgerUserRecord
  | LedgerAssistantRecord
  | LedgerToolRecord;

export type WebTrust = {
  urls: string[];
  sources: { sha256: string; url: string; title: string }[];
};

export type LedgerAppendMeta = {
  durationMs?: number;
  runDurationMs?: number;
  toolOutcome?: ToolOutcome;
  webTrust?: WebTrust;
  artifacts?: ToolArtifact[];
  messageId?: string;
};

export type LedgerSystemRecord = {
  role: 'system';
  content: string;
};

export type LedgerUserRecord = {
  role: 'user';
  content: string;
};

export type LedgerAssistantRecord = {
  role: 'assistant';
  content: string | null;
  tool_calls?: PendingToolCall[];
};

export type LedgerToolRecord = {
  role: 'tool';
  tool_call_id: string;
  content: string;
};

export type LedgerEnvelope = {
  v: 1;
  seq: number;
  ts: string;
  threadId: string;
  runId: string | null;
  record: LedgerRecord;
  contentBlob?: string;
  attachments?: MessageAttachment[];
  durationMs?: number;
  runDurationMs?: number;
  skills?: { selected: string[] };
  toolOutcome?: ToolOutcome;
  messageId?: string;
  webTrust?: WebTrust;
  artifacts?: ToolArtifact[];
};

const LEDGER_ROLES: ReadonlySet<unknown> = new Set<LedgerRecord['role']>([
  'system',
  'user',
  'assistant',
  'tool',
]);

/** One line of `ledger.jsonl` as a row; null when it is not one (cut short, or damaged). */
export function parseLedgerLine(line: string): LedgerEnvelope | null {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return null;
  }
  if (!raw || typeof raw !== 'object') return null;
  const { seq, record } = raw as { seq?: unknown; record?: unknown };
  if (!Number.isInteger(seq) || !record || typeof record !== 'object')
    return null;
  const { role, tool_call_id: callId } = record as {
    role?: unknown;
    tool_call_id?: unknown;
  };
  if (!LEDGER_ROLES.has(role)) return null;
  if (role === 'tool' && typeof callId !== 'string') return null;
  return raw as LedgerEnvelope;
}

export function envelopeToChatMessage(
  envelope: LedgerEnvelope,
  toolContent = envelope.record.role === 'tool' ? envelope.record.content : '',
): ChatMessage | null {
  const { record, attachments } = envelope;
  if (record.role === 'system') return null;
  if (record.role === 'user') {
    if (attachments && attachments.length > 0) {
      const parts: ChatContentPart[] = [];
      const trimmed = record.content.trim();
      if (trimmed) parts.push({ type: 'text', text: trimmed });
      for (const attachment of attachments) {
        if (!isImageAttachment(attachment)) continue;
        parts.push({
          type: 'image_url',
          image_url: { url: attachment.dataUrl },
        });
      }
      if (parts.some((part) => part.type === 'image_url')) {
        return { role: 'user', content: parts };
      }
    }
    return { role: 'user', content: record.content };
  }
  if (record.role === 'assistant') {
    return {
      role: 'assistant',
      content: record.content,
      ...(record.tool_calls && record.tool_calls.length > 0
        ? { tool_calls: record.tool_calls }
        : {}),
    };
  }
  return {
    role: 'tool',
    tool_call_id: record.tool_call_id,
    content: toolContent,
  };
}

export function envelopeToUiMessage(
  envelope: LedgerEnvelope,
  toolContent = envelope.record.role === 'tool' ? envelope.record.content : '',
): Message | null {
  const chat = envelopeToChatMessage(envelope, toolContent);
  if (!chat || chat.role === 'system') return null;

  const id = `msg_${envelope.threadId}_${envelope.seq}`;
  if (chat.role === 'user') {
    const text =
      typeof chat.content === 'string'
        ? chat.content
        : chat.content
            .filter((part): part is { type: 'text'; text: string } => part.type === 'text')
            .map((part) => part.text)
            .join('\n');
    return {
      id,
      threadId: envelope.threadId,
      runId: envelope.runId,
      role: 'user',
      content: text,
      ...(envelope.attachments?.length
        ? { attachments: envelope.attachments }
        : {}),
      status: 'complete',
      createdAt: envelope.ts,
    };
  }
  if (chat.role === 'assistant') {
    return {
      id: envelope.messageId ?? id,
      threadId: envelope.threadId,
      runId: envelope.runId,
      role: 'assistant',
      content: chat.content ?? '',
      ...(chat.tool_calls?.length ? { toolCalls: chat.tool_calls } : {}),
      status: 'complete',
      createdAt: envelope.ts,
      ...(envelope.durationMs != null
        ? { durationMs: envelope.durationMs }
        : {}),
      ...(envelope.runDurationMs != null
        ? { runDurationMs: envelope.runDurationMs }
        : {}),
    };
  }
  return {
    id,
    threadId: envelope.threadId,
    runId: envelope.runId,
    role: 'tool',
    content: chat.content,
    toolCallId: chat.tool_call_id,
    toolOutcome: envelope.toolOutcome ?? legacyToolOutcome(chat.content),
    ...(envelope.artifacts?.length ? { artifacts: envelope.artifacts } : {}),
    status: 'complete',
    createdAt: envelope.ts,
  };
}

export type LedgerResponse = {
  messages: Message[];
  lastSeq: number;
  lastUserSeq?: number;
  snapshot: Snapshot | null;
  plan: ThreadPlan | null;
  lastRun?: ThreadLastRun;
  activeRun?: ActiveRun;
  queued?: QueuedMessage;
  queueStarting?: true;
};
