/** Repeated reads of one run: answered with a pointer while the first is in view, budgeted once it left. */
import { CHARS_PER_TOKEN } from '@agent/agent-models';

import { sha256Text } from '../shared/sha256';
import { fileLineRange, IMAGE_READ_PREFIX } from '../tools/traits';
import { UNCHANGED_PREFIX } from './cards';

/**
 * Note appended to a re-read past the run's re-read budget. The content is
 * served once; the next free working-set pass cards it (with its sha).
 */
export const EPHEMERAL_NOTE =
  "(ephemeral re-read) This re-read is past the run's budget. It leaves the prompt after this turn. Record what you need now. The card that replaces this result keeps a sha256; recall it for the full text.";

const SEARCH_KEY = 'search|';

type LineRange = { from: number; to: number };

function canonicalArgs(args: Record<string, unknown>): string {
  return JSON.stringify(
    Object.keys(args)
      .sort()
      .map((key) => [key, args[key]]),
  );
}

/**
 * Answers a read_file or search (grep, glob) that returns exactly what an
 * earlier identical call returned, while that earlier result is still in
 * the prompt in full: the model gets a pointer instead of the same text
 * twice. Eviction and compaction call `forget`; a re-read of text that was
 * removed is then a restore (the caller traces it as `context_restored`):
 * `exact` for the same lines and text, `overlap` for lines that overlap
 * removed ones. An edit to the path invalidates its reads and every search;
 * any terminal command (formatters, codegen) invalidates everything, so a
 * removed range still listed here holds the text the file has now.
 */
export class ReadDedupe {
  private seen = new Map<
    string,
    {
      sha: string;
      iteration: number;
      toolCallId: string;
      range: LineRange | null;
    }
  >();
  private removed = new Map<string, string>();
  private removedRanges = new Map<string, LineRange[]>();

  apply(
    path: string,
    args: Record<string, unknown>,
    result: string,
    iteration: number,
    toolCallId: string,
  ): { text: string; restored: 'exact' | 'overlap' | null; deduped: boolean } {
    if (
      !path ||
      result.startsWith('Error') ||
      result.startsWith(IMAGE_READ_PREFIX)
    )
      return { text: result, restored: null, deduped: false };
    const range = fileLineRange(result);
    const key = range
      ? `${path}|${range.from}-${range.to}`
      : `${path}|${String(args.offset ?? '')}|${String(args.limit ?? '')}`;
    const sha = sha256Text(result);
    const prior = this.seen.get(key);
    if (prior && prior.sha === sha) {
      return {
        text: `${UNCHANGED_PREFIX} since iteration ${prior.iteration}) ${path}: identical to the earlier read_file result above.`,
        restored: null,
        deduped: true,
      };
    }
    const exact = this.removed.get(key) === sha;
    this.removed.delete(key);
    const overlap = range !== null && this.takeRemoved(path, range);
    this.seen.set(key, { sha, iteration, toolCallId, range });
    return {
      text: result,
      restored: exact ? 'exact' : overlap ? 'overlap' : null,
      deduped: false,
    };
  }

  private takeRemoved(path: string, range: LineRange): boolean {
    const ranges = this.removedRanges.get(path);
    if (!ranges) return false;
    const kept: LineRange[] = [];
    let hit = false;
    for (const gone of ranges) {
      if (gone.to < range.from || gone.from > range.to) {
        kept.push(gone);
        continue;
      }
      hit = true;
      if (gone.from < range.from)
        kept.push({ from: gone.from, to: range.from - 1 });
      if (gone.to > range.to) kept.push({ from: range.to + 1, to: gone.to });
    }
    if (kept.length > 0) this.removedRanges.set(path, kept);
    else this.removedRanges.delete(path);
    return hit;
  }

  applySearch(
    toolName: string,
    args: Record<string, unknown>,
    result: string,
    iteration: number,
    toolCallId: string,
  ): string {
    if (result.startsWith('Error') || result.startsWith('Invalid'))
      return result;
    const key = `${SEARCH_KEY}${toolName}|${canonicalArgs(args)}`;
    const sha = sha256Text(result);
    const prior = this.seen.get(key);
    if (prior && prior.sha === sha) {
      return `${UNCHANGED_PREFIX} since iteration ${prior.iteration}) ${toolName}: identical to the earlier result above.`;
    }
    this.seen.set(key, { sha, iteration, toolCallId, range: null });
    return result;
  }

  forget(toolCallIds: Iterable<string>): void {
    const gone = new Set(toolCallIds);
    if (gone.size === 0) return;
    for (const [key, entry] of this.seen) {
      if (!gone.has(entry.toolCallId)) continue;
      this.seen.delete(key);
      if (key.startsWith(SEARCH_KEY)) continue;
      this.removed.set(key, entry.sha);
      if (entry.range) {
        const path = key.slice(0, key.lastIndexOf('|'));
        this.removedRanges.set(path, [
          ...(this.removedRanges.get(path) ?? []),
          entry.range,
        ]);
      }
    }
  }

  invalidatePath(path: string): void {
    const prefix = `${path.trim()}|`;
    for (const key of [...this.seen.keys()]) {
      if (key.startsWith(prefix) || key.startsWith(SEARCH_KEY))
        this.seen.delete(key);
    }
    for (const key of [...this.removed.keys()]) {
      if (key.startsWith(prefix)) this.removed.delete(key);
    }
    this.removedRanges.delete(path.trim());
  }

  clear(): void {
    this.seen.clear();
    this.removed.clear();
    this.removedRanges.clear();
  }
}

/** Re-reads of removed text are bounded per run: at most this many distinct files. */
const REREAD_MAX_FILES = 5;
/** …and at most this share of the window, chars at `CHARS_PER_TOKEN`. */
const REREAD_WINDOW_SHARE = 0.1;

/**
 * The run's re-read budget. A re-read of removed text (`ReadDedupe` restore:
 * the one definition) refills the window the evictions emptied, so it is
 * bounded: `REREAD_MAX_FILES` distinct files and `REREAD_WINDOW_SHARE` of the
 * window per run. Within the budget the re-read is a normal resident result;
 * past it the result is served once with the ephemeral note, and the next
 * free working-set pass cards it (reason `ephemeral`, sha recallable).
 * A restore by stored sha does not charge: it is the cheap restore path,
 * and the note names it.
 */
export class RereadBudget {
  private readonly maxChars: number;
  private readonly files = new Set<string>();
  private chars = 0;

  constructor(windowTokens: number) {
    this.maxChars = Math.floor(
      windowTokens * REREAD_WINDOW_SHARE * CHARS_PER_TOKEN,
    );
  }

  spend(path: string, chars: number): boolean {
    const withinFiles =
      this.files.has(path) || this.files.size < REREAD_MAX_FILES;
    if (!withinFiles || this.chars + chars > this.maxChars) return false;
    this.files.add(path);
    this.chars += chars;
    return true;
  }
}
