import type { Snapshot } from './context.js';
import type { ThreadPlan } from './plan.js';
import type { QueuedMessage } from './queue.js';
import type { ActiveRun, ChatMessage, ChatContentPart } from './run.js';
import type { ThreadLastRun } from './thread-last-run.js';
import type {
  Message,
  MessageAttachment,
  PendingToolCall,
} from './message.js';
import { isImageAttachment } from './message.js';
import { legacyToolOutcome, type ToolOutcome } from './tool-outcome.js';
import type { ToolArtifact } from './artifact.js';

/**
 * One durable turn for the thread ledger.
 *
 * Folding a sequence of LedgerRecords (in order) must deep-equal the loop's
 * `messages` array before any compaction. Host appends only; memory/context
 * layers are read-only consumers.
 */
export type LedgerRecord =
  | LedgerSystemRecord
  | LedgerUserRecord
  | LedgerAssistantRecord
  | LedgerToolRecord;

/**
 * Web sources a tool call made fetchable: URLs the user or a search supplied,
 * and pages stored on the run. Only web tools write it; it is how trust
 * outlives the run and compaction (the text of a row never grants trust).
 */
export type WebTrust = {
  urls: string[];
  sources: { sha256: string; url: string; title: string }[];
};

/** Host-assigned metadata passed alongside a ledger record on append. */
export type LedgerAppendMeta = {
  /** Assistant response wall-clock duration (model-call + stream time). */
  durationMs?: number;
  /** On a run's final answer: wall clock from run start (tools, sub-agents and every model call). */
  runDurationMs?: number;
  /** On tool rows: what happened to the call. */
  toolOutcome?: ToolOutcome;
  /** On web tool rows: what the call made fetchable. */
  webTrust?: WebTrust;
  /** On tool rows: files the call stored for the user (a screenshot). */
  artifacts?: ToolArtifact[];
  /**
   * Assistant rows only: the loop's messageId for this reply (the id the
   * SSE stream used). Lets clients key the streamed and committed renderings
   * of one reply identically, so the settle swap does not remount the DOM.
   */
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
  /** Present when the assistant requested tools; required for wire-accurate replay. */
  tool_calls?: PendingToolCall[];
};

export type LedgerToolRecord = {
  role: 'tool';
  tool_call_id: string;
  content: string;
};

/**
 * Host tape line. `record` is the loop message; seq/ts/ids are assigned by
 * the sole writer in apps/api. Folding `record`s in seq order must match
 * the loop's messages (minus the live system prompt).
 */
export type LedgerEnvelope = {
  v: 1;
  seq: number;
  ts: string;
  threadId: string;
  runId: string | null;
  record: LedgerRecord;
  /** sha256 hex when tool/user payload was offloaded to blobs/. */
  contentBlob?: string;
  /** User image attachments (not part of the Chat Completions record). */
  attachments?: MessageAttachment[];
  /** Assistant response wall-clock duration (model-call + stream); host-assigned like seq/ts. */
  durationMs?: number;
  /** Final answer only: wall clock of the whole run that produced it. */
  runDurationMs?: number;
  /**
   * Skills the user named in this message (`/` picks). A reference: the
   * model loads each one with `load_skill`.
   */
  skills?: { selected: string[] };
  /** Tool rows only; absent on rows written before outcomes were stored. */
  toolOutcome?: ToolOutcome;
  /** Assistant rows only: the loop's messageId for this reply (the id the SSE stream used). */
  messageId?: string;
  /** Web tool rows only (see WebTrust). */
  webTrust?: WebTrust;
  /** Tool rows only: files the call stored for the user (a screenshot). */
  artifacts?: ToolArtifact[];
};

/** Skip system rows; they are rebuilt by the host each run. */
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

/** `GET /threads/:id/ledger`: everything a client needs to rebuild a thread. */
export type LedgerResponse = {
  messages: Message[];
  lastSeq: number;
  lastUserSeq?: number;
  snapshot: Snapshot | null;
  plan: ThreadPlan | null;
  /** The last settled run; absent while a run is in progress or after a rewind cut it. */
  lastRun?: ThreadLastRun;
  /** The run in progress, if any (reattach, pending choices). */
  activeRun?: ActiveRun;
  /** The message waiting for the run to end. */
  queued?: QueuedMessage;
  /** The host is starting the queued message right now: read again shortly to see its run. */
  queueStarting?: true;
};
