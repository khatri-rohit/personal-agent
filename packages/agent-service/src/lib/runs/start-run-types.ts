import type {
  LedgerEnvelope,
  OllamaEndpoint,
  ResolvedModelSettings,
  RevertResult,
  RunPosture,
  StartRunRequest,
  Thread,
} from '@agent/agent-models';
import type { SkillRoot } from '@agent/agent-core';

import type { ThreadStore } from '../threads/thread-store';

export type StartRunResult =
  /** `restore`: the files put back before a rewind (`restoreFiles`). */
  | { ok: true; runId: string; restore?: RevertResult }
  | {
      ok: false;
      /** invalid request · unknown thread · thread already running · account usage limit reached · server stopping */
      reason: StartRunRejection;
      error: string;
      /** The active run, when reason is busy. */
      runId?: string;
    };

export type StartRunRejection =
  'invalid' | 'not_found' | 'busy' | 'paused' | 'closing';

export type StartRunRejected = Extract<StartRunResult, { ok: false }>;

/**
 * Tape and picks after admission. Claim/closing stay in startThreadRun.
 * Later phases read this; they do not re-admit.
 */
export type HydratedRun = {
  runId: string;
  threadId: string;
  thread: Thread;
  store: ThreadStore;
  posture: RunPosture;
  restore?: RevertResult;
  skillRoots: SkillRoot[];
  skillNames: string[];
  useModel: string;
  endpoint: OllamaEndpoint;
  modelSettings: ResolvedModelSettings;
  compactRoot: string | undefined;
  checkpointRoot: string | null;
  envelopes: LedgerEnvelope[];
  isFirstUserTurn: boolean;
  message: StartRunRequest['message'];
  webSearch: StartRunRequest['webSearch'];
  browser: StartRunRequest['browser'];
  thinking: StartRunRequest['thinking'];
  accountKey: string | undefined;
};

export function reject(
  reason: StartRunRejection,
  error: string,
  runId?: string,
): StartRunRejected {
  return {
    ok: false,
    reason,
    error,
    ...(runId !== undefined ? { runId } : {}),
  };
}
