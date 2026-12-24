/**
 * Tool scheduling classes and the host-injected context every tool `execute` receives.
 * Core does not open disk or network from this type alone.
 */
import type { ApprovalRequest, ApprovalResult, ApprovalRule } from './approval';
import type { ToolArtifact } from './artifact';
import type { BrowserPort, PageContext } from './browser';
import type { ChoiceRequest, ChoiceResult } from './choice';
import type { SubagentSpec, SubagentResult } from './subagent';
import type { TraceEvent } from './trace';

export type ToolRisk = 'read' | 'write' | 'exec' | 'network' | 'external';

export type ToolStage = 'skill' | 'read' | 'network' | 'subagent' | 'exec' | 'mutate';

export type ToolOrigin = 'chat' | 'cron' | 'channel' | 'eval';

export type ToolContext = {
  runId: string;
  threadId: string;
  origin: ToolOrigin;
  workspaceRoot?: string;
  signal: AbortSignal;
  readBlob?: (
    sha256: string,
    offset?: number,
    length?: number,
  ) => Promise<string>;
  putBlob?: (text: string) => Promise<string>;
  offerChoice?: (request: ChoiceRequest) => Promise<ChoiceResult>;
  requestApproval?: (request: ApprovalRequest) => Promise<ApprovalResult>;
  approvalRules?: () => readonly ApprovalRule[];
  noteTrustedWebUrls?: (urls: string[]) => void;
  noteWebSource?: (source: {
    sha256: string;
    url: string;
    title: string;
    content: string;
  }) => void;
  getWebSource?: (sha256: string) => Promise<
    | { sha256: string; url: string; title: string; content: string }
    | undefined
  >;
  getWebSourceByUrl?: (url: string) => string | undefined;
  trustsWebUrl?: (url: string) => boolean;
  trustsWebSha?: (sha256: string) => boolean;
  trace?: (event: TraceEvent) => void;
  spawnSubagent?: (spec: SubagentSpec) => Promise<SubagentResult>;
  browser?: BrowserPort;
  page?: PageContext;
  readBrowserPage?: () => boolean;
  /** Shows the model an image after this turn's results. `label` says which one it is. */
  showImage?: (dataUrl: string, label?: string) => void;
  saveImage?: (dataUrl: string) => Promise<ToolArtifact | null>;
  requestStop?: (content: string) => void;
};
