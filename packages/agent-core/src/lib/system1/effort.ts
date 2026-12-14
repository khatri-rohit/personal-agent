/**
 * Effort ladder and policy helpers wired from System 1 scores.
 */

import {
  SYSTEM1_AUTO_THINKING,
  type OllamaModelConfig,
  type System1EffortTrace,
  type System1Question,
  type System1Scores,
  type ThinkingValue,
} from '@agent/agent-models';

import { resolveReasoningEffort } from '../model/ollama-model-config';
import { effortFloor, isSteadyFloor, type EffortSignals } from '../policy';
import type { System1Port } from './port';

export type EffortRung = {
  key: string;
  value: ThinkingValue;
  wire: string;
};

export type EffortPolicy =
  | { kind: 'fixed'; wire?: string; ladder?: EffortRung[]; baselineIndex?: number }
  | { kind: 'auto'; ladder: EffortRung[]; baselineIndex: number };

const LEVEL_RANK = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];


export function buildEffortLadder(config: OllamaModelConfig): EffortRung[] | null {
  const { thinking } = config;
  if (!thinking.supported) return null;

  const candidates: Array<{ key: string; value: ThinkingValue; rank: number }> = [];
  for (const value of thinking.values) {
    if (value === false) candidates.push({ key: 'off', value, rank: -1 });
    else if (value === true) {
      
      if (thinking.mode === 'boolean') candidates.push({ key: 'on', value, rank: 0 });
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
    if (wire === undefined || ladder.some((rung) => rung.wire === wire)) continue;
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
  const wantsAuto = requested === SYSTEM1_AUTO_THINKING && !modelOwnsAuto(config);
  const pick = wantsAuto ? undefined : requested;
  const wire = resolveReasoningEffort(config, pick);
  const ladder = buildEffortLadder(config);
  const baselineIndex = ladder?.findIndex((rung) => rung.wire === wire) ?? -1;

  if (!ladder || baselineIndex < 0) return { kind: 'fixed', ...(wire !== undefined ? { wire } : {}) };
  if (wantsAuto && autoEnabled) return { kind: 'auto', ladder, baselineIndex };
  
  return { kind: 'fixed', ...(wire !== undefined ? { wire } : {}), ladder, baselineIndex };
}


export function baselineWire(policy: EffortPolicy | undefined): string | undefined {
  if (!policy) return undefined;
  return policy.kind === 'auto' ? policy.ladder[policy.baselineIndex]!.wire : policy.wire;
}

export type ProfileThinking = 'off' | 'default' | 'high' | 'max';


export function resolveProfileThinking(
  config: OllamaModelConfig | null,
  preference: ProfileThinking,
): ThinkingValue | undefined {
  if (!config?.thinking.supported || preference === 'default') return undefined;
  if (preference === 'off') return config.thinking.values.includes(false) ? false : undefined;
  const ladder = buildEffortLadder(config);
  if (!ladder) return undefined;
  if (preference === 'max') return ladder[ladder.length - 1]!.value;
  const thinking = ladder.filter((rung) => rung.key !== 'off');
  const cap = LEVEL_RANK.indexOf('high');
  const atMostHigh = thinking.filter((rung) => rung.key === 'on' || LEVEL_RANK.indexOf(rung.key) <= cap);
  return (atMostHigh[atMostHigh.length - 1] ?? thinking[0])?.value;
}

export type EffortThresholds = {
  raise: number;
  lower: number;
  keep: number;
  monotoneTolerance: number;
};

export const DEFAULT_EFFORT_THRESHOLDS: EffortThresholds = {
  raise: 0.6,
  lower: 0.1,
  keep: 0.5,
  monotoneTolerance: 0.1,
};

function questionKey(rung: EffortRung): string {
  return `needs_at_least_${rung.key}`;
}


export function buildEffortQuestions(ladder: EffortRung[]): Record<string, System1Question> {
  const lowest = ladder[0]!.key;
  const highest = ladder[ladder.length - 1]!.key;
  const questions: Record<string, System1Question> = {};
  ladder.slice(1).forEach((rung, offset) => {
    const below = ladder[offset]!.key;
    questions[questionKey(rung)] = {
      type: 'noul',
      instructions: `A coding agent is about to take its next step. Its reasoning effort options run from "${lowest}" (lowest) to "${highest}" (highest). Does the next step need at least "${rung.key}"?`,
      criteria: {
        true: `The next step is hard enough that "${below}" risks a wrong plan, a wrong edit, or a missed detail: it involves design choices, unclear errors, several files, or a final answer.`,
        false: `"${below}" is enough: the next step is routine, such as reading the results it just asked for or making an obvious follow-up call.`,
      },
    };
  });
  return questions;
}

export type RungChoice = {
  index: number;
  reason: string;
  lowerEligible: boolean;
};


export function chooseRung(
  ladder: EffortRung[],
  baselineIndex: number,
  floorIndex: number,
  scores: System1Scores,
  previousLowerEligible: boolean,
  thresholds: EffortThresholds = DEFAULT_EFFORT_THRESHOLDS,
): RungChoice | { inconsistent: string } {
  
  const p = ladder.map((rung, index) => (index === 0 ? 1 : scores[questionKey(rung)]));
  for (let i = 1; i < p.length; i++) {
    if (p[i] === undefined) return { inconsistent: `no score for ${ladder[i]!.key}` };
    if (p[i]! > p[i - 1]! + thresholds.monotoneTolerance) {
      return { inconsistent: `P(≥${ladder[i]!.key})=${p[i]!.toFixed(2)} above P(≥${ladder[i - 1]!.key})=${p[i - 1]!.toFixed(2)}` };
    }
  }

  for (let i = ladder.length - 1; i > baselineIndex; i--) {
    if (p[i]! >= thresholds.raise) return { index: i, reason: 'raise', lowerEligible: false };
  }

  if (baselineIndex > floorIndex && p[baselineIndex]! <= thresholds.lower) {
    let target = floorIndex;
    for (let i = baselineIndex - 1; i > floorIndex; i--) {
      if (p[i]! >= thresholds.keep) {
        target = i;
        break;
      }
    }
    if (!previousLowerEligible) return { index: baselineIndex, reason: 'lower_pending', lowerEligible: true };
    return { index: target, reason: 'lower', lowerEligible: true };
  }

  return { index: baselineIndex, reason: 'keep', lowerEligible: false };
}

/** Quiet iterations between System 1 asks while nothing changes (enforce). */
export const EFFORT_ASK_EVERY = 3;

export type EffortDecision = {
  wire?: string;
  applied: boolean;
  trace?: System1EffortTrace;
};

export type { EffortSignals };

export type EffortRouterInput = {
  policy: EffortPolicy | undefined;
  system1: System1Port | undefined;
  signals: EffortSignals;
  state: () => string;
  signal?: AbortSignal;
  onTrace: (trace: System1EffortTrace) => void;
};


export function createEffortRouter() {
  let lowerEligible = false;
  let shadowLowerEligible = false;
  
  let lastScoredIndex: number | null = null;
  
  let lastAsk: { iteration: number; quiet: boolean; reason: string } | null = null;

  async function decide(input: EffortRouterInput): Promise<EffortDecision> {
    const { policy, system1, signals } = input;
    const baseline = baselineWire(policy);
    const keepBaseline = (): EffortDecision => ({
      ...(baseline !== undefined ? { wire: baseline } : {}),
      applied: false,
    });
    if (!policy) return keepBaseline();

    try {
      if (!system1 || !policy.ladder || policy.baselineIndex === undefined) return keepBaseline();
      const ladder = policy.ladder;
      const baselineIndex = policy.baselineIndex;
      
      const enforce = policy.kind === 'auto' && system1.mode === 'enforce';
      if (!enforce && system1.mode !== 'shadow') return keepBaseline();

      const floor = effortFloor(signals, baselineIndex);
      
      if (baselineIndex === ladder.length - 1 && floor.index >= baselineIndex) return keepBaseline();

      const run = async (previousLowerEligible: boolean) => {
        const started = Date.now();
        const scores = await system1.ask('effort', input.state(), buildEffortQuestions(ladder), {
          iteration: signals.iteration,
          ...(input.signal ? { signal: input.signal } : {}),
        });
        const latencyMs = Date.now() - started;
        const base: System1EffortTrace = {
          mode: system1.mode,
          baseline: ladder[baselineIndex]!.wire,
          applied: false,
          reason: 'fallback',
          floor: ladder[floor.index]!.key,
          latencyMs,
        };
        if (!scores) return { trace: { ...base, chosen: base.baseline }, index: baselineIndex, lowerEligible: false };
        const choice = chooseRung(ladder, baselineIndex, floor.index, scores, previousLowerEligible);
        if ('inconsistent' in choice) {
          system1.note('effort', 'inconsistent', signals.iteration, choice.inconsistent);
          return { trace: { ...base, chosen: base.baseline, reason: 'inconsistent', scores }, index: baselineIndex, lowerEligible: false };
        }
        const chosen = ladder[choice.index]!.wire;
        return {
          trace: { ...base, chosen, reason: choice.reason, scores },
          index: choice.index,
          lowerEligible: choice.lowerEligible,
        };
      };

      if (!enforce) {
        
        system1.track(
          run(shadowLowerEligible).then(
            (result) => {
              shadowLowerEligible = result.lowerEligible;
              input.onTrace(result.trace);
            },
            (error: unknown) =>
              system1.note('effort', 'internal', signals.iteration, error instanceof Error ? error.message : String(error)),
          ),
        );
        return keepBaseline();
      }

      
      
      
      
      
      const quiet = isSteadyFloor(floor.reason);
      if (
        lastScoredIndex !== null &&
        lastAsk !== null &&
        quiet &&
        lastAsk.quiet &&
        lastAsk.reason !== 'lower_pending' &&
        signals.iteration - lastAsk.iteration < EFFORT_ASK_EVERY
      ) {
        const heldIndex = Math.max(lastScoredIndex, floor.index);
        const wire = ladder[heldIndex]!.wire;
        const applied = wire !== baseline;
        if (applied) system1.markApplied();
        return {
          wire,
          applied,
          trace: {
            mode: system1.mode,
            baseline: ladder[baselineIndex]!.wire,
            chosen: wire,
            applied,
            reason: 'cadence_hold',
            floor: ladder[floor.index]!.key,
          },
        };
      }

      const result = await run(lowerEligible);
      lastAsk = { iteration: signals.iteration, quiet, reason: result.trace.reason };
      let index = result.index;
      let trace = result.trace;
      if (result.trace.reason === 'fallback') {
        
        
        
        
        
        if (lastScoredIndex !== null) {
          index = Math.max(lastScoredIndex, floor.index);
          trace = { ...trace, chosen: ladder[index]!.wire, reason: 'held' };
        }
      } else {
        lowerEligible = result.lowerEligible;
        if (result.trace.reason !== 'inconsistent') lastScoredIndex = result.index;
      }
      const wire = ladder[index]!.wire;
      const applied = wire !== baseline;
      if (applied) system1.markApplied();
      return { wire, applied, trace: { ...trace, applied } };
    } catch (error) {
      system1?.note('effort', 'internal', signals.iteration, error instanceof Error ? error.message : String(error));
      return keepBaseline();
    }
  }

  return { decide };
}
