/** Each account's limits in one shape, for the meter in the message box and for Settings. */
import { GO_METERS, type GoMeterName, type GoUsage, type OllamaBalance } from '@agent/agent-models';

export type AccountLimit = {
  name: string;
  usedPercent: number;
  resetsAt: string;
  /** Said instead of the percentage left. */
  left?: string;
};

const usd = (value: number) => `$${value.toFixed(2)}`;

/** Monthly credit, or session and week on older plans. Empty when Ollama reports neither. */
export function ollamaLimits(balance: OllamaBalance | null): AccountLimit[] {
  if (balance?.legacy) {
    const { session, weekly } = balance.legacy;
    return [
      { name: 'Session', usedPercent: 100 - session.remainingPercent, resetsAt: session.resetsAt },
      { name: 'Week', usedPercent: 100 - weekly.remainingPercent, resetsAt: weekly.resetsAt },
    ];
  }
  if (balance?.modern && balance.modern.allowanceUsd > 0) {
    const { balanceUsd, allowanceUsd, period } = balance.modern;
    return [
      {
        name: 'Monthly credit',
        usedPercent: Math.min(100, Math.max(0, 100 - (balanceUsd / allowanceUsd) * 100)),
        resetsAt: period.until,
        left: `${usd(balanceUsd)} of ${usd(allowanceUsd)} left`,
      },
    ];
  }
  return [];
}

const GO_METER_NAMES: Record<GoMeterName, string> = { rolling: '5 hours', weekly: 'Week', monthly: 'Month' };

export function goLimits(go: GoUsage): AccountLimit[] {
  return GO_METERS.map((meter) => ({ name: GO_METER_NAMES[meter], usedPercent: go[meter].usedPercent, resetsAt: go[meter].resetsAt }));
}

export function leftText({ left, usedPercent }: AccountLimit): string {
  return left ?? `${Math.round(100 - usedPercent)}% left`;
}

export function resetText({ resetsAt }: AccountLimit): string | null {
  const at = new Date(resetsAt);
  if (Number.isNaN(at.getTime())) return null;
  return `resets ${at.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`;
}
