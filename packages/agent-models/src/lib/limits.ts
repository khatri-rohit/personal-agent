/**
 * Stable `limit.*` codes for tool refusals and run stops (`${code}: ${detail}`).
 */

const LIMIT_CODES = {
  'limit.repeat': {},
  'limit.tools': { resumable: true },
  'limit.read_storm': {},
  'limit.terminal': {},
  'limit.unknown': {},
  'limit.outcome': {},
  'limit.iterations': { resumable: true },
  'limit.plan': {},
  'limit.finish': {},
  'limit.tokens': { resumable: true },
  'limit.wall': { resumable: true },
  'limit.research': { resumable: true },
  'limit.capacity': { resumable: true, pause: true },
  'limit.context': { resumable: true },
} satisfies Record<string, { resumable?: true; pause?: true }>;

export type LimitCode = keyof typeof LIMIT_CODES;

export const RUN_PAUSED_PREFIX = 'Paused:';

export const RUN_CANCELLED_REASON = 'Run cancelled';

export const RUN_INTERRUPTED_REASON =
  'Run interrupted: the server stopped before it finished. Files may be half-edited.';

export function limitMessage(code: LimitCode, detail: string): string {
  return `${code}: ${detail}`;
}

export function limitCodeOf(text: string): LimitCode | null {
  const colon = text.indexOf(':');
  if (colon < 0) return null;
  const code = text.slice(0, colon);
  return Object.hasOwn(LIMIT_CODES, code) ? (code as LimitCode) : null;
}

export function isResumableStop(reason: string): boolean {
  const code = limitCodeOf(reason);
  return code !== null && 'resumable' in LIMIT_CODES[code];
}

export function isPauseStop(reason: string): boolean {
  const code = limitCodeOf(reason);
  return code !== null && 'pause' in LIMIT_CODES[code];
}