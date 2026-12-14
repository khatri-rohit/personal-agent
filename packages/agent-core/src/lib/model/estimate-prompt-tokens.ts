import {
  CHARS_PER_TOKEN,
  ESTIMATED_TOKENS_PER_IMAGE,
  imageSize,
} from '@agent/agent-models';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import type { ChatCompletionTool } from 'openai/resources/chat/completions';

const ROLE_OVERHEAD = 4;
const TOOLS_BLOCK_OVERHEAD = 4;
const IMAGE_TILE_PX = 512;
const IMAGE_TILE_TOKENS = 170;
const IMAGE_BASE_TOKENS = 85;
/** When dimensions are unknown, charge this many payload bytes as one token. Over-counts. */
const BYTES_PER_UNKNOWN_IMAGE_TOKEN = 100;

function tokensFromBytes(bytes: number): number {
  if (bytes <= 0) return ESTIMATED_TOKENS_PER_IMAGE;
  return Math.max(
    ESTIMATED_TOKENS_PER_IMAGE,
    Math.ceil(bytes / BYTES_PER_UNKNOWN_IMAGE_TOKEN),
  );
}

function imageUrlTokens(url: string): number {
  const comma = url.indexOf(',');
  if (comma < 0) return ESTIMATED_TOKENS_PER_IMAGE;
  let bytes: Uint8Array;
  try {
    bytes = Buffer.from(url.slice(comma + 1), 'base64');
  } catch {
    return ESTIMATED_TOKENS_PER_IMAGE;
  }
  const size = imageSize(bytes);
  if (!size || size.width <= 0 || size.height <= 0) {
    return tokensFromBytes(bytes.byteLength);
  }
  const tiles =
    Math.ceil(size.width / IMAGE_TILE_PX) *
    Math.ceil(size.height / IMAGE_TILE_PX);
  return Math.max(
    ESTIMATED_TOKENS_PER_IMAGE,
    IMAGE_BASE_TOKENS + IMAGE_TILE_TOKENS * Math.max(1, tiles),
  );
}

function charsToTokens(length: number): number {
  if (length <= 0) return 0;
  return Math.ceil(length / CHARS_PER_TOKEN);
}

function estimateContent(
  content: ChatCompletionMessageParam['content'],
): number {
  if (content == null) return 0;
  if (typeof content === 'string') {
    return charsToTokens(content.length);
  }
  if (!Array.isArray(content)) {
    return charsToTokens(JSON.stringify(content).length);
  }

  let tokens = 0;
  for (const part of content) {
    if (!part || typeof part !== 'object') continue;
    if ('type' in part && part.type === 'text' && 'text' in part) {
      tokens += charsToTokens(String(part.text ?? '').length);
      continue;
    }
    if ('type' in part && part.type === 'image_url') {
      const url =
        'image_url' in part &&
        part.image_url &&
        typeof part.image_url.url === 'string'
          ? part.image_url.url
          : '';
      tokens += imageUrlTokens(url);
      continue;
    }
    tokens += charsToTokens(JSON.stringify(part).length);
  }
  return tokens;
}

/**
 * Heuristic size of a chat-completions request envelope:
 * system + history + tool schemas. Not a real tokenizer.
 */
export function estimatePromptTokens(
  messages: ChatCompletionMessageParam[],
  tools: ChatCompletionTool[] = [],
): number {
  let tokens = 0;

  for (const message of messages) {
    tokens += ROLE_OVERHEAD;
    tokens += estimateContent(message.content);

    if ('tool_calls' in message && message.tool_calls) {
      tokens += charsToTokens(JSON.stringify(message.tool_calls).length);
    }
    if ('tool_call_id' in message && message.tool_call_id) {
      tokens += charsToTokens(String(message.tool_call_id).length);
    }
  }

  if (tools.length > 0) {
    tokens += TOOLS_BLOCK_OVERHEAD;
    tokens += charsToTokens(JSON.stringify(tools).length);
  }

  return tokens;
}
