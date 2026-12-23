/** The reasoning efforts one model offers, in order, and which one a run asks for. */
import {
  SYSTEM1_AUTO_THINKING,
  type OllamaModelConfig,
  type ThinkingValue,
} from '@agent/agent-models';

import { resolveReasoningEffort } from './ollama-model-config';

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

export function buildEffortLadder(
  config: OllamaModelConfig,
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

export function modelOwnsAuto(config: OllamaModelConfig): boolean {
  return config.thinking.values.includes(SYSTEM1_AUTO_THINKING);
}

export function buildEffortPolicy(
  config: OllamaModelConfig | null,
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
  config: OllamaModelConfig | null,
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
