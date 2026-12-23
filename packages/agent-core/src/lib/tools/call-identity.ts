/** Stable keys for repeated calls, repeated outcomes, and tool paths. */
import path from 'node:path';

import { sha256Text } from '../shared/sha256';
import { canonicalizeWebFetchUrl } from './web/url';

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys
    .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`)
    .join(',')}}`;
}

export function toolCallKey(toolName: string, args: unknown): string {
  if (
    toolName === 'web_fetch' &&
    args !== null &&
    typeof args === 'object' &&
    !Array.isArray(args)
  ) {
    const record = args as Record<string, unknown>;
    if (typeof record.sha256 === 'string' && record.sha256.trim()) {
      return `${toolName}:${canonicalJson({
        sha256: record.sha256.trim().toLowerCase(),
        offset: record.offset ?? 0,
        limit: record.limit ?? 0,
        query:
          typeof record.query === 'string'
            ? record.query.trim().toLowerCase()
            : '',
      })}`;
    }
    if (typeof record.url === 'string') {
      return `${toolName}:${canonicalJson({
        url: canonicalizeWebFetchUrl(record.url),
      })}`;
    }
  }
  return `${toolName}:${canonicalJson(args)}`;
}

function canonicalizeToolPath(raw: string): string {
  let normalized = raw.trim().replaceAll('\\', '/');
  while (normalized.startsWith('./')) {
    normalized = normalized.slice(2);
  }
  return path
    .normalize(normalized || '.')
    .split(path.sep)
    .join('/');
}

export function pathFromToolArgs(args: unknown): string | null {
  if (args === null || typeof args !== 'object' || Array.isArray(args)) {
    return null;
  }
  const raw = (args as Record<string, unknown>).path;
  return typeof raw === 'string' && raw.trim()
    ? canonicalizeToolPath(raw)
    : null;
}

/**
 * Outcome key for mutate/exec stuck detection. edit_file keys on path+result
 * so varied failing spans on the same file accumulate; run_terminal keys on
 * the exit-code prefix (cwd + exit/signal line) so two builds with the same
 * first error but different file counts don't falsely match; other tools keep
 * call+result (repeat guard already covers identical args).
 */
export function outcomeKey(
  toolName: string,
  args: unknown,
  result: string,
  about: { effect?: string; file?: string | null } = {},
): string {
  if (about.effect === 'change') {
    const filePath = about.file ?? toolCallKey(toolName, args);
    return `${toolName}:${filePath}#${sha256Text(result.slice(0, 2000))}`;
  }
  if (about.effect === 'command') {
    const newlineIdx = result.indexOf('\n');
    const prefix =
      newlineIdx === -1
        ? result
        : result.slice(0, result.indexOf('\n', newlineIdx + 1));
    return `${toolCallKey(toolName, args)}#${sha256Text(prefix)}`;
  }
  return `${toolCallKey(toolName, args)}#${sha256Text(result.slice(0, 2000))}`;
}
