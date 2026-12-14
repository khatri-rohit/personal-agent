// @agent/agent-core — host-agnostic agent runtime.
// Pure library: no HTTP, no DOM, no database.
// Domain types and modes live in @agent/agent-models — import them from there.
// This file is the whole public surface: hosts (apps/api, apps/cli) use what
// is listed here, and everything else stays internal to the package.

// Skills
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
} from './lib/tools/skills/catalog';
export type { SkillCatalogEntry, SkillRoot } from './lib/tools/skills/catalog';

// The host's own secrets, off limits to every tool
export {
  configureProtectedFiles,
  resolveWorkspacePath,
} from './lib/tools/workspace/path';
// The shell run_terminal uses on this machine
export { shellName, type TerminalShell } from './lib/tools/workspace/shell';
export { TERMINAL_SHELL } from './lib/tools/workspace/run_terminal';
export { commandEnv, droppedEnvReason } from './lib/tools/workspace/command-env';

// Model layer
export {
  configureOllama,
  DEFAULT_CLOUD_BASE_URL,
  DEFAULT_LOCAL_BASE_URL,
  getClient,
  nativeOllamaBaseUrl,
  type OllamaAccess,
} from './lib/model/client';
export {
  configureWebFallbacks,
  type WebFallbacks,
} from './lib/tools/web/providers';
export { streamModelTurn } from './lib/model/stream';
export type { OnTextDelta, ModelCallOptions } from './lib/model/types';
export {
  getOllamaModelConfig,
  getServedContextLength,
  listOllamaModels,
  peekOllamaModelConfig,
  resolveReasoningEffort,
  sideCallReasoningEffort,
} from './lib/model/ollama-model-config';

// Loop
export { runLoop } from './lib/loop/loop';
export type {
  CapacityGate,
  ModelCallFn,
  ModelCallOverrides,
  RunLoopConfig,
  RunLoopResult,
  RunLoopStatus,
} from './lib/loop/types';
export type { AgentLimits } from './lib/loop/limits';
export { createStreamModelCall } from './lib/loop/model-call';

// System 1 (optional local scorer for harness decisions)
export { callSystem1, type System1ClientConfig } from './lib/system1/client';
export { System1Health } from './lib/system1/health';
export { createSystem1Port, type System1Port } from './lib/system1/port';
export {
  buildEffortLadder,
  buildEffortPolicy,
  modelOwnsAuto,
  resolveProfileThinking,
  type EffortPolicy,
  type ProfileThinking,
} from './lib/system1/effort';

// Tools
export { createRunToolset, listTools } from './lib/tools/registry';
export type { Tool, ToolGuidance, ToolRegistry } from './lib/tools/types';
export { createMemoryTool } from './lib/tools/memory';
export type { MemoryToolStore } from './lib/tools/memory';
export { createInMemoryPlanStore, createPlanTools } from './lib/tools/plan';
export type { PlanStore } from './lib/tools/plan';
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
  type ReadThreadSource,
  type ThreadReadSource,
} from './lib/tools/read-thread';

// Context
export { assembleContext } from './lib/context/assemble-context';
export {
  prepareCarriedRecord,
  taskRecordFromRun,
} from './lib/context/carried-record';
export type {
  AssembleContextInput,
  AssembleContextResult,
} from './lib/context/assemble-context';
export { loadWorkspaceRules } from './lib/context/load-workspace-rules';
export type { WorkspaceRuleFiles } from './lib/context/load-workspace-rules';
export {
  discoverProofCommands,
  parseProofCatalog,
  EMPTY_PROOF,
} from './lib/context/discover-proof-commands';
export type { ProofCatalog } from './lib/context/discover-proof-commands';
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

// Sub-agents
export {
  configureSubagentRoot,
  subagentProfileWarnings,
} from './lib/subagent/profiles';
export type { SubagentProfile } from './lib/subagent/types';
export { createSubagentRunner } from './lib/subagent/runner';
export type { SubagentHost } from './lib/subagent/runner';

// Events / trace
export {
  consoleTrace,
  teeTrace,
  traceCompactionEvent,
} from './lib/events/trace';
export type { TraceEvent } from '@agent/agent-models';

// Run manager
export { RunManager } from './lib/run/run-manager';
export { webTrustFromLedger } from './lib/loop/web-sources';
export type { RunClaim, RunEnd } from './lib/run/types';
