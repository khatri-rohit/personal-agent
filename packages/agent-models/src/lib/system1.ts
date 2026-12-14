/**
 * System 1 scorer shapes (optional local advisor; never writes content).
 */

export const SYSTEM1_AUTO_THINKING = 'auto';

export type System1Mode = 'off' | 'shadow' | 'enforce';

export type System1Site = 'effort';

export type System1Question = {
  type: 'noul';
  instructions: string;
  criteria: { true: string; false: string };
};

export type System1Scores = Record<string, number>;

export type System1FallbackKind =
  | 'unreachable'
  | 'timeout'
  | 'http_error'
  | 'bad_response'
  | 'inconsistent'
  | 'breaker_open'
  | 'busy'
  | 'budget_exhausted'
  | 'internal';

export type System1Fallback = {
  site: System1Site;
  kind: System1FallbackKind;
  count: number;
  firstIteration: number;
  detail: string;
};

export type System1RunReport = {
  mode: Exclude<System1Mode, 'off'>;
  calls: number;
  applied: number;
  fallbacks: System1Fallback[];
  latencyMs: { p50: number; p95: number } | null;
};

export type System1EffortTrace = {
  mode: Exclude<System1Mode, 'off'>;
  baseline?: string;
  chosen?: string;
  applied: boolean;
  reason: string;
  scores?: System1Scores;
  floor?: string;
  latencyMs?: number;
};
