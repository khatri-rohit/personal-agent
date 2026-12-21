/**
 * Read-only access to agent home data (catalog, ledgers, traces),
 * plus metrics, trial runner, and gate.
 */

export { readCatalog } from './read/catalog.js';
export { readLedger } from './read/ledger.js';
export { readRunTrace, type TraceLine } from './read/trace.js';
export { readUsage } from './read/usage.js';
export { listRuns, readRun, stopLabel, type RunSummary } from './read/runs.js';
export { iterationsOf, type Iteration, type IterationTool } from './read/iterations.js';
export { readCall, readToolResult, type CallDetail, type MessageKind } from './read/calls.js';

export { type RunMetrics } from './metrics/run-metrics.js';
export { capacityRates } from './metrics/thread-metrics.js';
export { flattenRuns, loadRunMetrics } from './metrics/load.js';
export { areaRows, signalsOf } from './metrics/areas.js';
export {
  analyzeThread,
  buildReviewInput,
  reviewFingerprint,
  reviewOwnerThread,
  type ReviewModelInput,
} from './analyze/review.js';

export { type TrialResult } from './runner/runner.js';

export {
  listSuiteRuns,
  passPow,
  PASS_POW_K,
  readSuiteRun,
  wilsonInterval,
} from './gate/summary.js';
