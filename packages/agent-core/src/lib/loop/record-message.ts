/** Harness-only task record messages in the live prompt (not ledger-durable). */
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';

import { CHARS_PER_TOKEN, type TaskFinding } from '@agent/agent-models';

import {
  harnessMessage,
  originOf,
  RECORD_MESSAGE_PREFIX,
} from '../context/message-origin';
import { recordSection } from '../state/record-view';

export function isRecordMessage(
  message: ChatCompletionMessageParam | undefined,
): boolean {
  return originOf(message) === 'record';
}

/** Drop the run's record message(s) from the live prompt; returns how many. */
export function removeRecordMessages(
  messages: ChatCompletionMessageParam[],
  runStart: number,
): number {
  let removed = 0;
  for (let i = messages.length - 1; i >= runStart; i--) {
    if (isRecordMessage(messages[i])) {
      messages.splice(i, 1);
      removed += 1;
    }
  }
  return removed;
}

function recordHeader(count: number): string {
  return `${count} finding(s); answer from these and cite their evidence. Findings recorded after this point are on the harness card.`;
}

/** The record message for these findings, within `tokens` (the full record behind `blobSha` when it does not fit). */
export function recordMessage(
  findings: TaskFinding[],
  tokens: number,
  blobSha?: string,
): ChatCompletionMessageParam {
  return harnessMessage(
    'record',
    [
      RECORD_MESSAGE_PREFIX,
      ...recordSection(findings, tokens, blobSha, recordHeader),
    ].join('\n'),
  );
}

/** Tokens the card spends on findings recorded after the record message. */
export function recordDeltaTokens(
  findings: TaskFinding[],
  recordedThrough: number,
): number {
  let chars = 0;
  for (const finding of findings.slice(recordedThrough)) {
    chars +=
      finding.claim.length +
      finding.evidence.length +
      (finding.topic?.length ?? 0) +
      8;
  }
  return chars / CHARS_PER_TOKEN;
}
