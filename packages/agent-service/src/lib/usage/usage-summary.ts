/** The usage files added up for the Settings page. Pure: rows in, totals out. */

import {
  cloudModelId,
  totalRunUsage,
  USAGE_ACCOUNTS,
  usageAccount,
  type UsageAccountId,
  type UsageAmounts,
  type UsageBar,
  type UsageModel,
  type UsagePeriod,
  type UsageSummary,
} from '@agent/agent-models';

import { listPriceUsd, type RunRow, type SideCallRow } from './usage-files';

/** Past this many days a bar is a week, so that bars stay wide enough to read. */
const DAILY_BARS_MAX = 92;

const noAmounts = (): UsageAmounts => ({ promptTokens: 0, completionTokens: 0, cachedTokens: 0, cacheKnownTokens: 0, listUsd: 0 });

type Entry = {
  at: Date;
  run: boolean;
  provider: RunRow['endpoint'];
  model: string;
  promptTokens: number;
  completionTokens: number;
  cachedTokens?: number;
  listUsd: number | null;
  chargedUsd?: number;
};

function add(to: UsageAmounts, entry: Entry): void {
  to.promptTokens += entry.promptTokens;
  to.completionTokens += entry.completionTokens;
  if (entry.cachedTokens !== undefined) {
    to.cachedTokens += entry.cachedTokens;
    to.cacheKnownTokens += entry.promptTokens;
  }
  to.listUsd += entry.listUsd ?? 0;
  if (entry.chargedUsd !== undefined) to.chargedUsd = (to.chargedUsd ?? 0) + entry.chargedUsd;
}

/** `filled`: the cached tokens of runs whose own row does not say. */
function runEntry(row: RunRow, filled: ReadonlyMap<string, number | null>): Entry | null {
  if (!row.usage) return null;
  const { promptTokens, completionTokens, cachedTokens = filled.get(row.runId) ?? undefined, cost } = totalRunUsage(row.usage);
  const usage = { promptTokens, completionTokens, ...(cachedTokens !== undefined ? { cachedTokens } : {}), ...(cost ? { cost } : {}) };
  return {
    at: new Date(row.ts),
    run: true,
    provider: row.endpoint,
    model: row.model,
    ...usage,
    listUsd: row.listUsd === undefined ? listPriceUsd(row.endpoint, row.model, usage) : row.listUsd,
    ...(cost ? { chargedUsd: cost.chargedUsd } : {}),
  };
}

function sideEntry({ ts, endpoint, model, usage, listUsd }: SideCallRow): Entry {
  const { cost, ...tokens } = usage;
  return { at: new Date(ts), run: false, provider: endpoint, model, ...tokens, listUsd, ...(cost ? { chargedUsd: cost.chargedUsd } : {}) };
}

/** The day as this computer's calendar has it, `YYYY-MM-DD`. */
function dayOf(date: Date): string {
  const two = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

function daysAfter(date: Date, days: number): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/** A bar for every day or week from `first` to today, the empty ones too. */
function barsOf(entries: Entry[], first: Date, now: Date): Pick<UsageSummary, 'bars' | 'barDays'> {
  const days: string[] = [];
  for (let day = daysAfter(first, 0); day <= now; day = daysAfter(day, 1)) days.push(dayOf(day));
  const barDays = days.length > DAILY_BARS_MAX ? 7 : 1;
  const bars: UsageBar[] = [];
  const barOf = new Map<string, UsageBar>();
  days.forEach((day, index) => {
    if (index % barDays === 0) bars.push({ from: day, promptTokens: 0, completionTokens: 0 });
    barOf.set(day, bars.at(-1)!);
  });
  for (const entry of entries) {
    const bar = barOf.get(dayOf(entry.at));
    if (!bar) continue;
    bar.promptTokens += entry.promptTokens;
    bar.completionTokens += entry.completionTokens;
  }
  return { bars, barDays };
}

export function summarizeUsage(input: {
  runs: RunRow[];
  sideCalls: SideCallRow[];
  filled: ReadonlyMap<string, number | null>;
  period: UsagePeriod;
  now: Date;
}): Omit<UsageSummary, 'filling'> {
  const { period, now, filled } = input;
  const since = period === 'all' ? null : daysAfter(now, 1 - Number(period));
  const entries = [...input.runs.map((row) => runEntry(row, filled)), ...input.sideCalls.map(sideEntry)].filter(
    (entry): entry is Entry => entry !== null && !Number.isNaN(entry.at.getTime()) && (!since || entry.at >= since),
  );

  const totals = { ...noAmounts(), unpricedRuns: 0 };
  const accounts = new Map<UsageAccountId, { models: Map<string, UsageModel>; viaLocalRuns: number }>();
  let runs = 0;
  for (const entry of entries) {
    const account = usageAccount(entry.provider, entry.model);
    const group = accounts.get(account) ?? { models: new Map<string, UsageModel>(), viaLocalRuns: 0 };
    accounts.set(account, group);
    // One model under one name: `glm-5.4` and `glm-5.4:cloud` are the same to the account.
    const name = cloudModelId(entry.model);
    const model = group.models.get(name) ?? { model: name, runs: 0, unpricedRuns: 0, ...noAmounts() };
    group.models.set(name, model);
    add(model, entry);
    add(totals, entry);
    if (!entry.run) continue;
    runs += 1;
    model.runs += 1;
    if (entry.provider === 'local' && account === 'ollama') group.viaLocalRuns += 1;
    if (entry.listUsd !== null) continue;
    model.unpricedRuns += 1;
    totals.unpricedRuns += 1;
  }

  const first = since ?? entries.reduce((min, entry) => (entry.at < min ? entry.at : min), now);
  return {
    period,
    runs,
    totals,
    accounts: USAGE_ACCOUNTS.flatMap((account) => {
      const group = accounts.get(account);
      if (!group) return [];
      const models = [...group.models.values()].sort((a, b) => b.listUsd - a.listUsd || b.promptTokens - a.promptTokens);
      return [{ account, models, viaLocalRuns: group.viaLocalRuns }];
    }),
    ...barsOf(entries, first, now),
  };
}
