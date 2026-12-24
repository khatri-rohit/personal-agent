/** The reasoning efforts one model offers, in order, and which one a run asks for. */
import {
  resolveReasoningEffort,
  SYSTEM1_AUTO_THINKING,
  type ModelConfig,
  type SideCallThinking,
  type ThinkingValue,
} from '@agent/agent-models';

export type EffortRung = {
  key: string;
  value: ThinkingValue;
  wire: string;
};

export type EffortPolicy =
  | {
      kind: 'fixed';
      wire?: string;
      ladder?: EffortRung[];
      baselineIndex?: number;
    }
  | { kind: 'auto'; ladder: EffortRung[]; baselineIndex: number };

const LEVEL_RANK = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/**
 * The effort of a side call (a title, a summary). A model that cannot stop
 * thinking gets the nearest level at or below the wanted one, else its lowest:
 * at its own default it could spend the whole reply on thinking.
 */
export function sideCallReasoningEffort(config: ModelConfig, thinking: SideCallThinking): string | undefined {
  if (config.alwaysThinks) {
    const wanted = thinking === 'off' ? -1 : LEVEL_RANK.indexOf(thinking);
    const levels = config.thinking.values
      .filter((value): value is string => typeof value === 'string' && LEVEL_RANK.includes(value))
      .sort((a, b) => LEVEL_RANK.indexOf(a) - LEVEL_RANK.indexOf(b));
    return levels.filter((level) => LEVEL_RANK.indexOf(level) <= wanted).at(-1) ?? levels[0];
  }
  if (thinking === 'off') return config.thinking.values.includes(false) ? resolveReasoningEffort(config, false) : undefined;
  return resolveReasoningEffort(config, thinking);
}

export function buildEffortLadder(
  config: ModelConfig,
): EffortRung[] | null {
  const { thinking } = config;
  if (!thinking.supported) return null;

  const candidates: Array<{ key: string; value: ThinkingValue; rank: number }> =
    [];
  for (const value of thinking.values) {
    if (value === false) candidates.push({ key: 'off', value, rank: -1 });
    else if (value === true) {
      if (thinking.mode === 'boolean')
        candidates.push({ key: 'on', value, rank: 0 });
    } else {
      const rank = LEVEL_RANK.indexOf(value);
      if (rank < 0) return null;
      candidates.push({ key: value, value, rank });
    }
  }
  candidates.sort((a, b) => a.rank - b.rank);

  const ladder: EffortRung[] = [];
  for (const candidate of candidates) {
    const wire = resolveReasoningEffort(config, candidate.value);
    if (wire === undefined || ladder.some((rung) => rung.wire === wire))
      continue;
    ladder.push({ key: candidate.key, value: candidate.value, wire });
  }
  return ladder.length >= 2 ? ladder : null;
}

export function modelOwnsAuto(config: ModelConfig): boolean {
  return config.thinking.values.includes(SYSTEM1_AUTO_THINKING);
}

export function buildEffortPolicy(
  config: ModelConfig | null,
  requested: ThinkingValue | undefined,
  autoEnabled: boolean,
): EffortPolicy {
  if (!config) return { kind: 'fixed' };
  const wantsAuto =
    requested === SYSTEM1_AUTO_THINKING && !modelOwnsAuto(config);
  const pick = wantsAuto ? undefined : requested;
  const wire = resolveReasoningEffort(config, pick);
  const ladder = buildEffortLadder(config);
  const baselineIndex = ladder?.findIndex((rung) => rung.wire === wire) ?? -1;

  if (!ladder || baselineIndex < 0)
    return { kind: 'fixed', ...(wire !== undefined ? { wire } : {}) };
  if (wantsAuto && autoEnabled) return { kind: 'auto', ladder, baselineIndex };

  return {
    kind: 'fixed',
    ...(wire !== undefined ? { wire } : {}),
    ladder,
    baselineIndex,
  };
}

export function baselineWire(
  policy: EffortPolicy | undefined,
): string | undefined {
  if (!policy) return undefined;
  return policy.kind === 'auto'
    ? policy.ladder[policy.baselineIndex]!.wire
    : policy.wire;
}

export type ProfileThinking = 'off' | 'default' | 'high' | 'max';

export function resolveProfileThinking(
  config: ModelConfig | null,
  preference: ProfileThinking,
): ThinkingValue | undefined {
  if (!config?.thinking.supported || preference === 'default') return undefined;
  if (preference === 'off')
    return config.thinking.values.includes(false) ? false : undefined;
  const ladder = buildEffortLadder(config);
  if (!ladder) return undefined;
  if (preference === 'max') return ladder[ladder.length - 1]!.value;
  const thinking = ladder.filter((rung) => rung.key !== 'off');
  const cap = LEVEL_RANK.indexOf('high');
  const atMostHigh = thinking.filter(
    (rung) => rung.key === 'on' || LEVEL_RANK.indexOf(rung.key) <= cap,
  );
  return (atMostHigh[atMostHigh.length - 1] ?? thinking[0])?.value;
}
