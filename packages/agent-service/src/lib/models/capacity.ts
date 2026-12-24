/**
 * Ollama cloud usage limits and pacing hints for run budgets.
 */

import {
  errorText,
  type OllamaBalance,
  type OllamaBalanceLegacy,
  type OllamaBalanceModern,
  type ProviderId,
  type RunUsage,
  totalRunUsage,
} from '@agent/agent-models';
import { nativeOllamaBaseUrl, type CapacityGate } from '@agent/agent-core';

import { appendRow, listPriceUsd } from '../usage/usage-files';

type AccountKey = string | undefined;

const BALANCE_TTL_MS = 60_000;
const BALANCE_MIN_REFRESH_MS = 10_000;
const WEEK_MS = 7 * 24 * 60 * 60_000;
const PACE_RESERVE_PERCENT = 5;
const PACE_BEHIND_POINTS = 10;
const LOW_PERCENT = 15;
const PAUSE_PERCENT = 1;

type RawBalanceIncluded = {
  balance_usd?: number;
  allowance_usd?: number;
  period?: { from?: string; until?: string };
  session?: { remaining_percent?: number; resets_at?: string };
  weekly?: { remaining_percent?: number; resets_at?: string };
};

type RawBalanceResponse = {
  included?: RawBalanceIncluded;
  purchased?: { balance_usd?: number };
};

function parseBalance(raw: RawBalanceResponse): OllamaBalance {
  const included = raw.included ?? {};
  const result: OllamaBalance = {};

  if (included.session && included.weekly) {
    const legacy: OllamaBalanceLegacy = {
      session: {
        remainingPercent: included.session.remaining_percent ?? 0,
        resetsAt: included.session.resets_at ?? '',
      },
      weekly: {
        remainingPercent: included.weekly.remaining_percent ?? 0,
        resetsAt: included.weekly.resets_at ?? '',
      },
    };
    result.legacy = legacy;
  } else if (
    typeof included.balance_usd === 'number' &&
    typeof included.allowance_usd === 'number'
  ) {
    const modern: OllamaBalanceModern = {
      balanceUsd: included.balance_usd,
      allowanceUsd: included.allowance_usd,
      period: {
        from: included.period?.from ?? '',
        until: included.period?.until ?? '',
      },
    };
    result.modern = modern;
  }

  if (typeof raw.purchased?.balance_usd === 'number') {
    result.purchasedUsd = raw.purchased.balance_usd;
  }

  return result;
}

export class BalanceError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'BalanceError';
  }
}

let cache: { data: OllamaBalance; fetchedAt: number } | null = null;
let inflight: Promise<OllamaBalance> | null = null;
let lastAttemptAt = 0;

let accountKey: AccountKey;
function forAccount(key: AccountKey): void {
  if (key === accountKey) return;
  accountKey = key;
  cache = null;
  inflight = null;
  lastAttemptAt = 0;
}

export function capacityEnabled(key: AccountKey): boolean {
  return Boolean(key);
}

async function fetchBalance(key: AccountKey): Promise<OllamaBalance> {
  const base = nativeOllamaBaseUrl('cloud');
  const response = await fetch(`${base}/api/balance`, {
    headers: { Authorization: `Bearer ${key}` },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) {
    throw new BalanceError(
      response.status,
      `Ollama balance API returned ${response.status}`,
    );
  }
  const raw = (await response.json().catch(() => ({}))) as RawBalanceResponse;
  const data = parseBalance(raw);
  cache = { data, fetchedAt: Date.now() };
  return data;
}

/**
 * Cached balance. `maxAgeMs` below the TTL forces a refresh, but never more
 * often than BALANCE_MIN_REFRESH_MS. Concurrent callers share one request.
 */
export async function getOllamaBalance(
  key: AccountKey,
  maxAgeMs = BALANCE_TTL_MS,
): Promise<OllamaBalance> {
  forAccount(key);
  const now = Date.now();
  const age = cache ? now - cache.fetchedAt : Infinity;
  if (cache && (age < maxAgeMs || age < BALANCE_MIN_REFRESH_MS)) return cache.data;
  if (!inflight && cache && now - lastAttemptAt < BALANCE_MIN_REFRESH_MS) {
    return cache.data;
  }
  if (!inflight) {
    lastAttemptAt = now;
    inflight = fetchBalance(key).finally(() => {
      inflight = null;
    });
  }
  return inflight;
}

function cachedBalance(key: AccountKey): OllamaBalance | null {
  forAccount(key);
  const now = Date.now();
  if (
    capacityEnabled(key) &&
    !inflight &&
    (!cache || now - cache.fetchedAt >= BALANCE_TTL_MS) &&
    now - lastAttemptAt >= BALANCE_TTL_MS
  ) {
    void getOllamaBalance(key).catch(() => undefined);
  }
  return cache?.data ?? null;
}

type CapacityState = 'open' | 'conserve' | 'pause';

type CapacityAdvice = {
  state: CapacityState;
  reason?: string;
};

function formatReset(iso: string): string {
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return '';
  return ` (resets ${new Date(at).toLocaleString(undefined, {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })})`;
}

function current(limit: { remainingPercent: number; resetsAt: string }, now: number) {
  const reset = Date.parse(limit.resetsAt);
  return Number.isFinite(reset) && reset <= now ? null : limit;
}

function pointsBehind(
  remainingPercent: number,
  periodEnd: number,
  periodMs: number,
  now: number,
): number {
  if (!Number.isFinite(periodEnd) || periodMs <= 0) return 0;
  const left = Math.min(1, Math.max(0, (periodEnd - now) / periodMs));
  const expected = PACE_RESERVE_PERCENT + (100 - PACE_RESERVE_PERCENT) * left;
  return expected - remainingPercent;
}

/** Pure: what the governor says for a balance at a moment. */
function capacityAdvice(
  balance: OllamaBalance | null,
  now = Date.now(),
): CapacityAdvice {
  if (!balance) return { state: 'open' };

  if (balance.legacy) {
    const session = current(balance.legacy.session, now);
    const weekly = current(balance.legacy.weekly, now);
    if (session && session.remainingPercent <= PAUSE_PERCENT) {
      return {
        state: 'pause',
        reason: `Ollama session usage limit reached${formatReset(session.resetsAt)}`,
      };
    }
    if (weekly && weekly.remainingPercent <= PAUSE_PERCENT) {
      return {
        state: 'pause',
        reason: `Ollama weekly usage limit reached${formatReset(weekly.resetsAt)}`,
      };
    }
    const behind = weekly
      ? pointsBehind(weekly.remainingPercent, Date.parse(weekly.resetsAt), WEEK_MS, now)
      : 0;
    if (weekly && (weekly.remainingPercent <= LOW_PERCENT || behind > PACE_BEHIND_POINTS)) {
      return {
        state: 'conserve',
        reason: `weekly ${Math.round(weekly.remainingPercent)}% left, ${Math.round(behind)} points behind even pace`,
      };
    }
    if (session && session.remainingPercent <= LOW_PERCENT) {
      return {
        state: 'conserve',
        reason: `session ${Math.round(session.remainingPercent)}% left`,
      };
    }
    return { state: 'open' };
  }

  if (balance.modern && balance.modern.allowanceUsd > 0) {
    const { balanceUsd, allowanceUsd, period } = balance.modern;
    const purchased = balance.purchasedUsd ?? 0;
    if (balanceUsd <= 0 && purchased <= 0) {
      return {
        state: 'pause',
        reason: `Ollama included usage spent${formatReset(period.until)}`,
      };
    }
    if (purchased > 0) return { state: 'open' };
    const remainingPercent = (balanceUsd / allowanceUsd) * 100;
    const end = Date.parse(period.until);
    const start = Date.parse(period.from);
    const behind = pointsBehind(remainingPercent, end, end - start, now);
    if (remainingPercent <= LOW_PERCENT || behind > PACE_BEHIND_POINTS) {
      return {
        state: 'conserve',
        reason: `$${balanceUsd.toFixed(2)} of $${allowanceUsd.toFixed(2)} left, ${Math.round(behind)} points behind even pace`,
      };
    }
  }
  return { state: 'open' };
}

function usageLimitKind(error: unknown): string | null {
  const message = errorText(error);
  if (!/usage limit/i.test(message)) return null;
  if (/weekly/i.test(message)) return 'weekly';
  if (/session/i.test(message)) return 'session';
  return 'account';
}

/**
 * The loop's view of capacity. Reads only the cache (refreshes in the
 * background), so a run never waits on the balance API.
 */
export function createCapacityGate(key: AccountKey): CapacityGate {
  return {
    pauseReason() {
      const advice = capacityAdvice(cachedBalance(key));
      return advice.state === 'pause' ? (advice.reason ?? 'usage limit reached') : null;
    },
    conserve() {
      return capacityAdvice(cachedBalance(key)).state === 'conserve';
    },
    limitReasonFor(error) {
      const kind = usageLimitKind(error);
      if (!kind) return null;
      void getOllamaBalance(key, 0).catch(() => undefined);
      const balance = cache?.data.legacy;
      const reset =
        kind === 'weekly'
          ? balance?.weekly.resetsAt
          : kind === 'session'
            ? balance?.session.resetsAt
            : undefined;
      return `Ollama ${kind} usage limit reached${reset ? formatReset(reset) : ''}`;
    },
  };
}

/**
 * Why the account is paused (usage limit reached, with its reset time), or
 * null when it is not paused or capacity is off. Reads the cache only.
 */
export function capacityPauseReason(key: AccountKey): string | null {
  if (!capacityEnabled(key)) return null;
  const advice = capacityAdvice(cachedBalance(key));
  return advice.state === 'pause' ? (advice.reason ?? 'usage limit reached') : null;
}

function balancePoint(balance: OllamaBalance | null) {
  if (balance?.legacy) {
    return {
      sessionRemainingPercent: balance.legacy.session.remainingPercent,
      weeklyRemainingPercent: balance.legacy.weekly.remainingPercent,
    };
  }
  if (balance?.modern) {
    return {
      balanceUsd: balance.modern.balanceUsd,
      allowanceUsd: balance.modern.allowanceUsd,
      ...(balance.purchasedUsd !== undefined ? { purchasedUsd: balance.purchasedUsd } : {}),
    };
  }
  return null;
}

/** Balance at run start, for the usage log (no network). */
export function capacitySnapshot(key: AccountKey) {
  return balancePoint(cachedBalance(key));
}

/**
 * One line per finished run in `$AGENT_HOME/usage/usage.jsonl`: tokens (own +
 * sub-agents) and their list price, next to the balance before and after. Balance percentages are
 * whole numbers and shared with other clients, so a single row is noisy;
 * the rate comes from many rows. Best-effort: never fails a run.
 */
export async function appendUsageLog(
  key: AccountKey,
  home: string,
  entry: {
    runId: string;
    threadId: string;
    model: string;
    endpoint: ProviderId;
    status: string;
    limitReason?: string;
    usage?: RunUsage;
    balanceBefore: ReturnType<typeof balancePoint>;
  },
): Promise<void> {
  let after: OllamaBalance | null = null;
  if (entry.endpoint === 'cloud' && capacityEnabled(key)) {
    after = await getOllamaBalance(key, 0).catch(() => cache?.data ?? null);
  }
  const row = {
    ts: new Date().toISOString(),
    ...entry,
    ...(entry.usage ? { listUsd: listPriceUsd(entry.endpoint, entry.model, totalRunUsage(entry.usage)) } : {}),
    balanceAfter: balancePoint(after),
    capacity: capacityAdvice(after).state,
  };
  await appendRow(home, 'usage.jsonl', row);
}

/**
 * For a cloud model reached through Ollama on this computer. It uses the
 * account that Ollama is signed in to, whose balance we cannot see: a run
 * pauses when a request is refused, never before.
 */
export const unseenAccountGate: CapacityGate = {
  pauseReason: () => null,
  conserve: () => false,
  limitReasonFor(error) {
    const kind = usageLimitKind(error);
    return kind ? `Ollama ${kind} usage limit reached` : null;
  },
};
