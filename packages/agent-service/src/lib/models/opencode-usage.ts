/** OpenCode's limits: how much of a Go plan is used, and which refusals mean "out of allowance" rather than "failed". */

import { openCodeRoot, type CapacityGate, type ProviderAccess } from '@agent/agent-core';

export const GO_METERS = ['rolling', 'weekly', 'monthly'] as const;
type GoMeterName = (typeof GO_METERS)[number];

export type GoMeter = { usedPercent: number; resetsAt: string; reached: boolean };
export type GoUsage = Record<GoMeterName, GoMeter>;

const METER_NAMES: Record<GoMeterName, string> = { rolling: '5-hour', weekly: 'weekly', monthly: 'monthly' };

type RawMeter = { status?: unknown; percent?: unknown; resetsAt?: unknown } | undefined;

function parseMeter(raw: RawMeter): GoMeter | null {
  if (typeof raw?.percent !== 'number' || !Number.isFinite(raw.percent)) return null;
  return {
    usedPercent: Math.min(100, Math.max(0, raw.percent)),
    resetsAt: typeof raw.resetsAt === 'string' ? raw.resetsAt : '',
    reached: raw.status === 'rate-limited',
  };
}

/** `GET /go/v1/usage`. 'none': the key is good, without a Go plan. Throws when OpenCode does not answer as documented. */
export async function fetchGoUsage({ url, apiKey, userAgent }: ProviderAccess): Promise<GoUsage | 'none'> {
  if (!apiKey) throw new Error('OpenCode is not connected.');
  const response = await fetch(`${openCodeRoot(url)}/v1/usage`, {
    headers: { Authorization: `Bearer ${apiKey}`, ...(userAgent ? { 'User-Agent': userAgent } : {}) },
    signal: AbortSignal.timeout(10_000),
  });
  if (response.status === 403) return 'none';
  if (!response.ok) throw new Error(`OpenCode did not say how much of the Go plan is used (${response.status}).`);
  const raw = ((await response.json()) as { usage?: Partial<Record<GoMeterName, RawMeter>> } | null)?.usage;
  const [rolling, weekly, monthly] = GO_METERS.map((name) => parseMeter(raw?.[name]));
  if (!rolling || !weekly || !monthly) throw new Error('OpenCode sent the Go plan usage in a form this version does not know.');
  return { rolling, weekly, monthly };
}

type Refusal = {
  status?: unknown;
  type?: unknown;
  code?: unknown;
  message?: unknown;
  error?: { metadata?: { limitName?: unknown } } | null;
};

/**
 * What ran out, when a refusal means that; else null. By status and error
 * type, the way OpenCode's own client judges them: a 429 is more often a busy
 * model, which is worth another try.
 */
export function openCodeLimit(error: unknown): 'credit' | 'budget' | 'go' | null {
  const { status, type, code, message } = (error ?? {}) as Refusal;
  const kind = `${String(type ?? '')} ${String(code ?? '')}`.toLowerCase();
  if (status === 402) return 'credit';
  if (status !== 429 && status !== undefined) return null;
  if (kind.includes('gousagelimiterror')) return 'go';
  if (kind.includes('budgetlimiterror')) return 'budget';
  return status === 429 && /budget exceeded/i.test(String(message ?? '')) ? 'budget' : null;
}

/** OpenCode's name for the limit that refused a request (`5 hour`, `weekly`, `monthly`), as one of the meters. */
function refusingMeter(error: unknown): GoMeterName | undefined {
  const name = String((error as Refusal).error?.metadata?.limitName ?? '').toLowerCase();
  if (/hour|rolling/.test(name)) return 'rolling';
  return GO_METERS.find((each) => name.includes(each));
}

function goLimitText(name: GoMeterName | undefined, usage: GoUsage | null): string {
  const resets = name && usage ? Date.parse(usage[name].resetsAt) : NaN;
  const when = Number.isFinite(resets)
    ? ` (resets ${new Date(resets).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })})`
    : '';
  return `OpenCode Go ${name ? `${METER_NAMES[name]} ` : ''}usage limit reached${when}. To go on now, turn on "Use balance" at opencode.ai/console, or pick another provider`;
}

/**
 * The loop's view of the OpenCode account. It never stops a run beforehand:
 * with "Use balance" on, requests go on past a full meter. Only a refused
 * request pauses it. `readUsage` is asked once, now, for the reset times; the
 * run does not wait for it.
 */
export function createOpenCodeGate(readUsage?: () => Promise<GoUsage | 'none'>): CapacityGate {
  let usage: GoUsage | null = null;
  void readUsage?.().then(
    (now) => {
      usage = now === 'none' ? null : now;
    },
    () => undefined,
  );
  return {
    pauseReason: () => null,
    conserve: () => false,
    limitReasonFor(error) {
      switch (openCodeLimit(error)) {
        case 'credit':
          return 'OpenCode has no credit left. Add credit at opencode.ai/console, or pick another provider';
        case 'budget':
          return 'A spending budget of your OpenCode workspace is used up. Raise it at opencode.ai/console, or pick another provider';
        case 'go':
          return goLimitText(refusingMeter(error), usage);
        case null:
          return null;
      }
    },
  };
}
