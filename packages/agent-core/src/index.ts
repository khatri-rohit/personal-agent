// @agent/agent-core — host-agnostic agent runtime.
// Domain types and modes live in @agent/agent-models — import them from there.

export {
  configureSkillRoots,
  extraSkillRoots,
  isSpecSkillName,
  runWithSkillRoots,
  getSkill,
  invalidateSkillCatalog,
  listSkillCatalogs,
  parseSkillMarkdown,
  readSkillFile,
  SKILL_DESCRIPTION_MAX,
  standardUserSkillRoots,
} from './lib/skills/catalog';
export type { SkillCatalogEntry, SkillRoot } from './lib/skills/catalog';

export {
  configureProtectedFiles,
  resolveWorkspacePath,
} from './lib/tools/workspace/path';
export { shellName } from './lib/tools/workspace/shell';
export { TERMINAL_SHELL } from './lib/tools/workspace/run_terminal';
export { commandEnv } from './lib/tools/workspace/command-env';

export {
  configureProviders,
  DEFAULT_CLOUD_BASE_URL,
  DEFAULT_LOCAL_BASE_URL,
  getClient,
  nativeOllamaBaseUrl,
  notConnected,
  type ProviderAccess,
} from './lib/model/client';
export { configureWebFallbacks } from './lib/tools/web/providers';
export { streamModelTurn } from './lib/model/stream';
export { parseTokenUsage } from './lib/model/parse-usage';
export type { ModelCallOptions } from './lib/model/call-options';
export { getServedContextLength } from './lib/model/ollama-model-config';
export { getModelConfig, listModels, peekModelConfig } from './lib/model/model-config';
export { openCodeRoot } from './lib/model/opencode-models';

export type {
  CapacityGate,
  ModelCallFn,
  RunLoopResult,
} from './lib/loop/types';
export type { AgentLimits } from './lib/loop/limits';
export { createStreamModelCall } from './lib/loop/model-call';

export { callSystem1, type System1ClientConfig } from './lib/system1/client';
export { System1Health } from './lib/system1/health';
export { createSystem1Port, type System1Port } from './lib/system1/port';
export {
  buildEffortLadder,
  buildEffortPolicy,
  modelOwnsAuto,
  sideCallReasoningEffort,
  resolveProfileThinking,
} from './lib/model/effort-ladder';

export { createRunToolset, listTools } from './lib/tools/registry';
export type { Tool, ToolRegistry } from './lib/tools/types';
export { createMemoryTool } from './lib/tools/memory';
export { createInMemoryPlanStore, createPlanTools } from './lib/tools/plan';
export {
  gateMemoryOps,
  applyMemoryText,
  looksLikeSecret,
} from './lib/memory/gate';
export {
  buildReviewMessages,
  newUserTurns,
  parseReviewProposals,
} from './lib/memory/review';
export {
  createSessionSearchTool,
  type SessionSearchHit,
} from './lib/tools/session-search';
export {
  createReadThreadTool,
  type ThreadReadSource,
} from './lib/tools/read-thread';
export { createReadAttachmentTool } from './lib/tools/read-attachment';

export { assembleContext } from './lib/context/assemble-context';
export {
  prepareCarriedRecord,
  taskRecordFromRun,
} from './lib/context/carried-record';
export { carriedCheck } from './lib/context/carried-check';
export { loadWorkspaceRules } from './lib/context/load-workspace-rules';
export { discoverProofCommands } from './lib/state/discover-proof-commands';
export type { ProofCatalog } from './lib/state/discover-proof-commands';
export {
  planCompaction,
  buildExtractiveSnapshot,
  foldedTranscript,
} from './lib/context/compact-snapshot';
export {
  acceptSectionedSummary,
  buildSummaryMessages,
  changedFilesThrough,
} from './lib/context/sectioned-summary';
export { readRestoredFiles } from './lib/context/restore-files';
export type { ChangedFile } from './lib/context/situation';

export {
  configureSubagentRoot,
  subagentProfileWarnings,
} from './lib/agents/profiles';
export { createSubagentRunner } from './lib/subagent/runner';
export type { SubagentHost } from './lib/subagent/runner';

export {
  consoleTrace,
  teeTrace,
  traceCompactionEvent,
} from './lib/events/trace';
export type { TraceEvent } from '@agent/agent-models';

export { RunManager } from './lib/run/run-manager';
export { webTrustFromLedger } from './lib/loop/web-sources';
export type { RunClaim, RunEnd } from './lib/run/types';
export { gitListedFiles } from './lib/tools/workspace/fs';
