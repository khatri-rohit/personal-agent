/**
 * agent-service: the host's state and run logic. Create one `AgentService` per process with `createAgentService`;
 * transports (HTTP routes today) hold it and call the functions below with it.
 */

export { loadConfig } from './lib/config';
export {
  createAgentService,
  resolveHome,
  type AgentService,
} from './lib/service';
export { ServiceError, type ServiceErrorCode } from './lib/errors';
export { createJsonlTraceSink } from './lib/platform/trace-sink';

export {
  BrowserSetup,
  browserTokenFrom,
  type BrowserStatus,
} from './lib/browser/browser-setup';
export {
  EXTENSION_ID,
  EXTENSION_MIN_VERSION,
  findExtensionProfiles,
  type FoundProfile,
} from './lib/browser/browser-profiles';

export { buildSessionTrail } from './lib/runs/session-trail';
export {
  isQueueStarting,
  queueMessage,
  sendQueuedNow,
  startThreadRun,
  takeQueued,
} from './lib/runs/queue';
export { estimateContext } from './lib/runs/estimate-context';
export { readSettledLastRun } from './lib/runs/run-context';
export { resolveApproval } from './lib/approvals/resolve-approval';
export { system1AutoFor } from './lib/runs/system1-runtime';

export {
  chosenWorkspaces,
  rememberWorkspace,
  WORKSPACE_NOT_PICKED,
} from './lib/threads/workspace-allowlist';
export {
  resolveWorkspaceDir,
  threadRunIds,
  workspaceAllowed,
} from './lib/threads/workspace';
export { listWorkspacePickerFiles, workspaceFilePath } from './lib/threads/workspace-files';
export { InvalidThreadCursorError } from './lib/threads/thread-store';
export { revertRuns, runChanges, runFileDiff } from './lib/threads/checkpoints';
export { deleteThread } from './lib/threads/delete-thread';

export { BalanceError, getOllamaBalance } from './lib/models/capacity';
export { connectProviders } from './lib/models/connections';
export { OllamaConnection } from './lib/models/ollama-connection';
export { OpenCodeConnection } from './lib/models/opencode-connection';
export { createOpenCodeGate } from './lib/models/opencode-usage';
export { listProviderModels } from './lib/models/provider-models';
export { resolveCallOptions, resolveContextBudget } from './lib/models/model-runtime';
export {
  parseModelSettingsBody,
  readModelSettings,
  writeModelSettings,
} from './lib/models/model-settings-store';

export {
  SkillError,
  createUserSkill,
  deleteUserSkill,
  readSkillDocument,
} from './lib/skills/user-skills';

export {
  buildPrompt,
  gatedText,
  type VerboseTranscription,
} from './lib/voice/transcript-gate';
