/** What the agent used: tokens, cost and limits, by the account that bills them. */
import { useEffect, useState } from 'react';
import {
  errorText,
  USAGE_PERIODS,
  type UsageAccount,
  type UsageAccountId,
  type UsageAmounts,
  type UsageBar,
  type UsageModel,
  type UsagePeriod,
  type UsageSummary,
} from '@agent/agent-models';

import { fetchUsageSummary } from '@/api/agent-client';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { LimitBars } from '@/features/usage/limit-bars';
import { useAccountLimits } from '@/features/usage/use-account-limits';
import { providerNeeds, useProviderStatus } from '@/features/models/providers';
import { openSettings } from './open-settings';
import { SELECT_CLASS, SettingNote } from './setting-parts';
import { barLabel, formatTokens, formatUsd } from './usage-format';

const PERIOD_NAMES: Record<UsagePeriod, string> = { '7': 'Last 7 days', '30': 'Last 30 days', all: 'All time' };
const ACCOUNT_NAMES: Record<UsageAccountId, string> = { ollama: 'Ollama account', opencode: 'OpenCode', computer: 'On this computer' };
/** While old runs are being read, look again this soon. */
const FILLING_RETRY_MS = 1_500;

function useUsage(period: UsagePeriod) {
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    fetchUsageSummary(period).then(
      (next) => {
        if (cancelled) return;
        setSummary(next);
        setError(null);
        if (next.filling) timer = window.setTimeout(() => setAttempt((count) => count + 1), FILLING_RETRY_MS);
      },
      (err: unknown) => {
        if (!cancelled) setError(errorText(err));
      },
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [period, attempt]);
  return { summary, error, retry: () => setAttempt((count) => count + 1) };
}

export function UsageSection() {
  const [period, setPeriod] = useState<UsagePeriod>('30');
  const { summary, error, retry } = useUsage(period);
  // The last period's numbers stay up while the new ones are added.
  const adding = !error && (summary?.period !== period || summary.filling);
  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center gap-3">
        <select
          aria-label="Period"
          className={SELECT_CLASS}
          value={period}
          onChange={(event) => setPeriod(event.target.value as UsagePeriod)}
        >
          {USAGE_PERIODS.map((each) => (
            <option key={each} value={each}>
              {PERIOD_NAMES[each]}
            </option>
          ))}
        </select>
        <span role="status" className="type-caption flex items-center gap-2 text-muted-foreground">
          {adding ? (
            <>
              <Spinner /> Adding it up…
            </>
          ) : null}
        </span>
      </div>
      {error ? (
        <div className="flex items-center gap-3">
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
          <Button type="button" size="sm" variant="outline" onClick={retry}>
            Try again
          </Button>
        </div>
      ) : null}
      {summary ? <Totals summary={summary} /> : null}
      {summary && summary.runs > 0 ? <Bars bars={summary.bars} barDays={summary.barDays} /> : null}
      {summary ? <Accounts accounts={summary.accounts} /> : null}
    </div>
  );
}

function cachedShare({ cachedTokens, cacheKnownTokens }: UsageAmounts): string | null {
  return cacheKnownTokens > 0 ? `${Math.round((cachedTokens / cacheKnownTokens) * 100)}%` : null;
}

function Totals({ summary: { totals, runs, filling } }: { summary: UsageSummary }) {
  if (runs === 0 && totals.promptTokens === 0) return <SettingNote>Nothing used in this time.</SettingNote>;
  const cached = cachedShare(totals);
  return (
    <div className="flex flex-col gap-2">
      <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-3">
        <Figure name="Tokens read" value={formatTokens(totals.promptTokens)} note={cached ? `${cached} from the cache` : null} />
        <Figure name="Tokens written" value={formatTokens(totals.completionTokens)} note={`in ${runs} ${runs === 1 ? 'run' : 'runs'}`} />
        <Figure
          name="At list price"
          value={formatUsd(totals.listUsd)}
          note={totals.chargedUsd !== undefined ? `OpenCode charged ${formatUsd(totals.chargedUsd)}` : 'an estimate, not a bill'}
        />
      </dl>
      <p className="type-caption text-muted-foreground">
        {filling ? 'Older chats are still being read, so the numbers change. ' : null}
        List price is what these tokens cost without a plan.
        {totals.unpricedRuns > 0
          ? ` It leaves out ${totals.unpricedRuns} ${totals.unpricedRuns === 1 ? 'run' : 'runs'} whose cost is not known.`
          : null}
      </p>
    </div>
  );
}

function Figure({ name, value, note }: { name: string; value: string; note: string | null }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="type-caption text-muted-foreground">{name}</dt>
      <dd className="text-2xl leading-tight font-medium tabular-nums text-foreground">{value}</dd>
      {note ? <dd className="type-caption text-muted-foreground">{note}</dd> : null}
    </div>
  );
}

function Bars({ bars, barDays }: Pick<UsageSummary, 'bars' | 'barDays'>) {
  const [pointed, setPointed] = useState<UsageBar | null>(null);
  const highest = bars.reduce((max, bar) => (bar.promptTokens > max.promptTokens ? bar : max), bars[0]!);
  const said = pointed ?? highest;
  return (
    <figure className="flex flex-col gap-1.5">
      <figcaption className="type-caption flex justify-between gap-3 text-muted-foreground">
        <span>Tokens read per {barDays === 1 ? 'day' : 'week'}</span>
        <span className="tabular-nums">
          {pointed ? '' : 'Most: '}
          {formatTokens(said.promptTokens)}, {barLabel(said.from, barDays)}
        </span>
      </figcaption>
      <div
        role="img"
        aria-label={`Tokens read per ${barDays === 1 ? 'day' : 'week'}, from ${barLabel(bars[0]!.from, 1)} to today. Most: ${formatTokens(highest.promptTokens)}, ${barLabel(highest.from, barDays)}.`}
        className="flex h-24 items-end border-b border-border"
        onPointerLeave={() => setPointed(null)}
      >
        {bars.map((bar) => (
          <span key={bar.from} className="group flex h-full flex-1 items-end px-px" onPointerEnter={() => setPointed(bar)}>
            <span
              className="w-full rounded-t-[3px] bg-foreground/45 group-hover:bg-foreground/80"
              style={{ height: bar.promptTokens > 0 ? `max(2px, ${(bar.promptTokens / highest.promptTokens) * 100}%)` : 0 }}
            />
          </span>
        ))}
      </div>
    </figure>
  );
}

/** The accounts with limits are shown also without runs: how much is left matters before the first one. */
function Accounts({ accounts }: { accounts: UsageAccount[] }) {
  const of = (id: UsageAccountId) => accounts.find(({ account }) => account === id);
  const computer = of('computer');
  return (
    <>
      <AccountUsage id="ollama" provider="cloud" usage={of('ollama')} />
      <AccountUsage id="opencode" provider="opencode-go" usage={of('opencode')} />
      {computer ? <AccountUsage id="computer" provider="local" usage={computer} /> : null}
    </>
  );
}

function AccountUsage({ id, provider, usage }: { id: UsageAccountId; provider: 'cloud' | 'opencode-go' | 'local'; usage: UsageAccount | undefined }) {
  const limits = useAccountLimits(provider);
  // Asked with pay as you go: a key without a Go plan is connected too.
  const needsKey = providerNeeds(useProviderStatus(), id === 'opencode' ? 'opencode' : provider) !== null;
  return (
    <section className="flex flex-col gap-3 border-t border-border pt-4">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="type-ui font-medium text-foreground">{ACCOUNT_NAMES[id]}</h3>
        {usage && usage.viaLocalRuns > 0 ? (
          <span className="type-caption text-muted-foreground">
            {usage.viaLocalRuns} {usage.viaLocalRuns === 1 ? 'run' : 'runs'} through Ollama on this computer
          </span>
        ) : null}
        {id === 'opencode' && limits.length > 0 ? <span className="type-caption text-muted-foreground">Limits of your Go plan</span> : null}
        {!usage && needsKey ? (
          <Button type="button" size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => openSettings('models')}>
            Set up
          </Button>
        ) : null}
      </div>
      {limits.length > 0 ? <LimitBars limits={limits} /> : null}
      {usage ? <ModelTable models={usage.models} priced={id !== 'computer'} /> : <p className="type-caption text-muted-foreground">Not used in this time.</p>}
    </section>
  );
}

function ModelTable({ models, priced }: { models: UsageModel[]; priced: boolean }) {
  const charged = models.some((model) => model.chargedUsd !== undefined);
  const columns = ['Model', 'Runs', 'Read', 'Cached', 'Written', ...(priced ? ['List price'] : []), ...(charged ? ['Charged'] : [])];
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs tabular-nums">
        <thead>
          <tr className="text-muted-foreground">
            {columns.map((column) => (
              <th key={column} scope="col" className="py-1.5 pl-3 text-right font-normal first:pl-0 first:text-left">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {models.map((model) => {
            const cells = [
              String(model.runs),
              formatTokens(model.promptTokens),
              cachedShare(model) ?? '–',
              formatTokens(model.completionTokens),
              ...(priced ? [priceText(model)] : []),
              ...(charged ? [model.chargedUsd === undefined ? '–' : formatUsd(model.chargedUsd)] : []),
            ];
            return (
              <tr key={model.model} className="border-t border-border/60">
                <th scope="row" className="py-1.5 text-left font-normal break-all text-foreground">
                  {model.model}
                </th>
                {cells.map((cell, index) => (
                  <td key={columns[index + 1]} className="py-1.5 pl-3 text-right whitespace-nowrap">
                    {cell}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function priceText({ listUsd, runs, unpricedRuns }: UsageModel): string {
  if (unpricedRuns === 0) return formatUsd(listUsd);
  return unpricedRuns >= runs && listUsd === 0 ? 'not known' : `${formatUsd(listUsd)} +`;
}
