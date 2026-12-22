// @agent/agent-models — agent domain types.
// Pure types + mode config constants. Zero runtime deps.
// Consumed by @agent/agent-core, apps/api, apps/web.

export type {
  AgentEvent,
  AgentEventType,
  AgentEventWithoutSeq,
  RunStarted,
  TurnStarted,
  AssistantStarted,
  AssistantDelta,
  AssistantCompleted,
  ToolStarted,
  ToolCompleted,
  ToolFailed,
  ChoiceRequested,
  ChoiceResolved,
  ApprovalRequested,
  ApprovalResolved,
  MemoryUpdated,
  PlanUpdated,
  ContextCompacting,
  ContextCompacted,
  TurnCompleted,
  RunCompleted,
  RunSettled,
  RunError,
  LimitHit,
  SubrunStarted,
  SubrunProgress,
  SubrunSettled,
  System1Report,
} from './lib/event.js';

export { parseRunTaskRecords, TASK_STATE_COMMANDS_MAX } from './lib/task-state.js';
export type {
  RunTaskRecord,
  TaskClass,
  TaskCommand,
  TaskFinding,
  TaskShape,
  TaskEvidence,
  TaskPhase,
  TaskStateSnapshot,
  WorkingSetEntry,
} from './lib/task-state.js';

export { SYSTEM1_AUTO_THINKING } from './lib/system1.js';
export type {
  System1EffortTrace,
  System1Fallback,
  System1FallbackKind,
  System1Mode,
  System1Question,
  System1RunReport,
  System1Scores,
  System1Site,
} from './lib/system1.js';

export type {
  Thread,
  ThreadDetail,
  ThreadKind,
  ThreadSpace,
  ThreadListResponse,
} from './lib/thread.js';
export {
  CHAT_TITLE_MIN_WORDS,
  CHAT_TITLE_MAX_WORDS,
  clampChatTitle,
  normalizeThreadKind,
  parseThreadKind,
  isWorkspaceKind,
  normalizeWorkspaceRoot,
  workspaceRootKey,
  sameWorkspaceRoot,
} from './lib/thread.js';

export type {
  Message,
  MessageRole,
  MessageStatus,
  MessageAttachment,
  ImageAttachment,
  ThreadMentionAttachment,
  FileMentionAttachment,
  PendingToolCall,
} from './lib/message.js';
export {
  MAX_THREAD_MENTIONS,
  MAX_FILE_MENTIONS,
  MAX_IMAGE_ATTACHMENTS,
  MAX_IMAGE_BYTES,
  IMAGE_MIME_TYPES,
  approximateDataUrlBytes,
  parseWorkspaceRelPath,
  parseMessageAttachments,
  isThreadMention,
  isFileMention,
  isImageAttachment,
  imageAttachments,
  threadMentions,
  fileMentions,
} from './lib/message.js';

export type {
  ActiveRun,
  Run,
  RunStatus,
  ModelTurn,
  TokenUsage,
  RunUsage,
  UsageTotals,
  ChatMessage,
  ChatContentPart,
  StartRunRequest,
  RunDraft,
  RunPosture,
} from './lib/run.js';
export {
  emptyRunUsage,
  totalRunUsage,
  ASK_STRIPPED_TOOLS,
  normalizeRunPosture,
  parseRunDraft,
  parseStartRunRequest,
  applyPostureToTools,
  isAskStrippedTool,
  isReadOnlyPosture,
} from './lib/run.js';

export {
  CHARS_PER_TOKEN,
  ESTIMATED_TOKENS_PER_IMAGE,
  occupiedFromUsage,
} from './lib/token-estimate.js';

export type {
  ModeName,
  ModeConfig,
  ModeLimits,
  ModelRole,
  ModelRoles,
} from './lib/mode.js';
export {
  HOME_BROWSER_LIMITS,
  HOME_MODE,
  WORKSPACE_MODE,
  modeForKind,
  resolveModelRoles,
} from './lib/mode.js';

export type {
  OllamaEndpoint,
  OllamaListedModel,
  OllamaStatus,
  ThinkingValue,
  ThinkingMode,
  OllamaThinkingConfig,
  OllamaModelConfig,
  OllamaBalanceLimit,
  OllamaBalanceLegacy,
  OllamaBalanceModern,
  OllamaBalance,
} from './lib/ollama-model.js';
export { classifyThinking, cloudModelId, middleThinking, resolveReasoningEffort } from './lib/ollama-model.js';
export {
  DEFAULT_CLOUD_BASE_URL,
  fetchOllamaModelConfig,
  fetchOllamaModelIds,
  nativeOllamaBaseUrl,
  openAiBaseUrl,
  type OllamaHttp,
} from './lib/ollama-client.js';

export type {
  LedgerRecord,
  LedgerSystemRecord,
  LedgerUserRecord,
  LedgerAssistantRecord,
  LedgerToolRecord,
  LedgerEnvelope,
  LedgerAppendMeta,
  LedgerResponse,
  WebTrust,
} from './lib/ledger.js';
export { envelopeToChatMessage, envelopeToUiMessage } from './lib/ledger.js';
export {
  ARTIFACT_NAME,
  artifactExtension,
  artifactMime,
  dataUrlMime,
  imageSize,
  isArtifactName,
  parseToolArtifact,
  type ToolArtifact,
} from './lib/artifact.js';

export type {
  ToolRisk,
  ToolStage,
  ToolOrigin,
  ToolContext,
} from './lib/tool-context.js';

export type {
  BrowserDialog,
  BrowserElement,
  BrowserFailure,
  BrowserPort,
  BrowserResult,
  BrowserToolName,
  BrowserView,
  PageContext,
} from './lib/browser.js';
export {
  BROWSER_ACT_TOOLS,
  BROWSER_TOOL_NAMES,
  isBrowserToolName,
} from './lib/browser.js';

export type {
  SubagentHeader,
  SubagentReport,
  SubagentResult,
  SubagentSpec,
  SubagentReportStatus,
  SubagentStatus,
  SubagentThoroughness,
} from './lib/subagent.js';
export {
  encodeSubagentHeader,
  parseSubagentHeader,
  subagentDigestBody,
} from './lib/subagent.js';

export type {
  ChoiceOption,
  ChoiceRequest,
  ChoiceResult,
} from './lib/choice.js';
export {
  MAX_CHOICE_OPTIONS,
  MAX_CHOICE_TEXT_CHARS,
  ChoiceSkipped,
} from './lib/choice.js';

export type {
  ApprovalAction,
  ApprovalKind,
  ApprovalOption,
  ApprovalRequest,
  ApprovalResult,
  ApprovalRule,
  ApprovalScope,
} from './lib/approval.js';

export type { TraceCallInput, TraceEvent, TraceMessageRef } from './lib/trace.js';
export { TRACE_SCHEMA_VERSION } from './lib/trace.js';

export type { FileChange, RevertResult, RunChanges } from './lib/checkpoint.js';
export {
  CHECKPOINT_EXCLUDES,
  CHECKPOINT_NOT_COVERED,
  parseFileChange,
  parseRunChanges,
  revertSummary,
} from './lib/checkpoint.js';
export type { ModelPrice } from './lib/pricing.js';
export {
  CALLS_LEFT_IN_RUN,
  callCostUsd,
  DEFAULT_RESHAPE_PAYBACK_SHARE,
  MODEL_PRICES,
  MODEL_PRICES_SOURCE,
  modelPrice,
  reshapePaybackShare,
} from './lib/pricing.js';
export type { HarnessFlags, HarnessVersion } from './lib/flags.js';
export { parseBuildStamp, type BuildStamp } from './lib/build.js';
export type { ChosenFolders, OpenedFolder } from './lib/protocol.js';
export { PRODUCT } from './lib/product.js';
export { DEFAULT_HARNESS_FLAGS, parseHarnessFlags } from './lib/flags.js';

export type {
  ModelSettingRole,
  SideCallThinking,
  ModelSettings,
  ModelSettingSource,
  ResolvedModelSetting,
  ResolvedModelSettings,
} from './lib/model-settings.js';
export {
  MODEL_SETTING_ROLES,
  SIDE_CALL_THINKING_LEVELS,
  emptyModelSettings,
  isModelSettingRole,
  isSideCallThinking,
} from './lib/model-settings.js';

export type {
  MemoryTarget,
  MemoryOp,
  MemoryFiles,
  MemoryCaps,
  ProposedMemoryOp,
  MemoryGateVerdict,
  MemoryGateResult,
} from './lib/memory.js';
export {
  DEFAULT_MEMORY_CAPS,
  parseMemoryOp,
  revertedOpId,
} from './lib/memory.js';

export type {
  RunOutcome,
  ThreadLastRun,
  ThreadLastRunStatus,
} from './lib/thread-last-run.js';
export { lastRunFrom, parseThreadLastRun } from './lib/thread-last-run.js';

export type {
  DiffOverview,
  GitState,
  PullRequestRef,
  SessionTrail,
  WorkspaceRef,
} from './lib/session.js';
export {
  diffOverview,
  parseDiffOverview,
  parseGitState,
  parsePullRequestRef,
  parseSessionTrail,
  parseWorkspaceRef,
  shortenGitRemote,
  workspaceNameFromRoot,
} from './lib/session.js';

export type { LimitCode } from './lib/limits.js';
export {
  RUN_CANCELLED_REASON,
  RUN_PAUSED_PREFIX,
  RUN_INTERRUPTED_REASON,
  limitMessage,
  limitCodeOf,
  isResumableStop,
  isPauseStop,
} from './lib/limits.js';

export type { ToolOutcome } from './lib/tool-outcome.js';
export { legacyToolOutcome } from './lib/tool-outcome.js';

export type {
  PlanAction,
  PlanDecision,
  PlanNote,
  PlanNoteKind,
  PlanScope,
  PlanTodo,
  PlanTodoCounts,
  PlanTodoStatus,
  ThreadPlan,
} from './lib/plan.js';
export {
  MAX_PLAN_DECISIONS,
  MAX_PLAN_FINAL_CHARS,
  MAX_PLAN_GOAL_CHARS,
  MAX_PLAN_NOTE_CHARS,
  MAX_PLAN_NOTES,
  MAX_PLAN_TODO_CHARS,
  MAX_PLAN_TODOS,
  MAX_PLAN_PROMPT_NOTES,
  MAX_PLAN_SCOPE_LABEL_CHARS,
  emptyThreadPlan,
  formatThreadPlanForPrompt,
  isPlanScoped,
  isThreadPlanEmpty,
  parseThreadPlan,
  planHasOpenWork,
  planScopedTodos,
  planTodoCounts,
  selectPlanForRewind,
} from './lib/plan.js';

export type {
  ContextBudget,
  ContextWindowSource,
  ContextReportLayer,
  ContextReport,
  Snapshot,
  SnapshotFile,
} from './lib/context.js';
export type { ContextWindowMode } from './lib/context.js';
export {
  DEFAULT_CONTEXT_BUDGET,
  DEFAULT_CONTEXT_WINDOW_TOKENS,
  MIN_CONTEXT_WINDOW_TOKENS,
  RUN_ROOM_TOKENS,
  RESTORE_FILES_MAX,
  restoreFilesTokens,
  compactionMarks,
  hardCapTokens,
  inputBudgetTokens,
  windowGuardTokens,
  contextBudgetForWindow,
  parseContextWindowMode,
  parseSnapshot,
  resolveContextWindow,
} from './lib/context.js';

export {
  BRIEF_USER_REQUEST_MAX_CHARS,
  CARD_MARKS,
  CLASS_PACE_TOKENS,
  CHILD_BUDGET_SHARE,
  CHILD_RUN,
  CHILD_TOKENS_PER_TOOL_CALL,
  DIFF_MAX_CHARS,
  EFFORT_IDLE_FLOOR_STEPS,
  FINDING_CLAIM_MAX_CHARS,
  FINDING_EVIDENCE_MAX_CHARS,
  FINDINGS_MAX,
  GLOB_MAX_RESULTS,
  GREP_WINDOW,
  BROWSER_LIMITS,
  GUARD_LIMITS,
  MAX_CONCURRENT_SUBAGENTS,
  PROGRESS_MARKS,
  READ_WINDOW,
  REPORT_MAX_CHARS,
  TASK_CLASS_MARKS,
  TERMINAL_WINDOW,
  THOROUGHNESS_TOOL_CALLS,
  WALK_MAX_FILES,
  childAllocation,
  liveResultCapChars,
} from './lib/harness-limits.js';
export type { ChildLimits } from './lib/harness-limits.js';

export { REVIEW_DIGEST_VERSION, REVIEW_DIMENSIONS, REVIEW_FINDING_KINDS } from './lib/review.js';
export type {
  ReviewAlignment,
  ReviewAlignmentVerdict,
  ReviewDigest,
  ReviewDimension,
  ReviewFinding,
  ReviewFindingKind,
  ReviewFingerprint,
  ReviewJudgment,
  ReviewNarrative,
  ReviewProvenance,
  ReviewNumbers,
  ReviewRunGlance,
  ReviewRunHealth,
  ThreadReview,
} from './lib/review.js';
export {
  parseReviewNarrative,
  parseThreadReview,
  reviewFingerprintKey,
  sameReviewedThread,
  sameReviewFingerprint,
} from './lib/review.js';
export { NO_LOCAL_FEATURES, type LocalFeatures } from './lib/features.js';

export { SERVER_FILE, parseServerInfo, serverOrigin, type ServerInfo } from './lib/server.js';
export {
  parseQueuedMessage,
  parseQueuedRunRequest,
  type QueuedMessage,
  type QueuedRunRequest,
} from './lib/queue.js';

export {
  API_MOUNTS,
  API_ROUTES,
  parseVersionInfo,
  PROTOCOL_VERSION,
  type VersionInfo,
  type ApiMount,
  type ApiRoute,
  type ApiRouteName,
  type HttpMethod,
  type WorkspaceFileEntry,
  type WorkspaceFiles,
} from './lib/protocol.js';
export {
  GLOSSARY,
  HEDGE_WORDS,
  FILLER_PHRASES,
  STYLE_MAX_SENTENCE_WORDS,
  answerStyleMetrics,
  checkStyle,
  proseOf,
  sentencesOf,
  type AnswerStyleMetrics,
  type StyleIssue,
} from './lib/style.js';

export { normalizeNewlines } from './lib/text.js';
