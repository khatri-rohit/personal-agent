import type { ApprovalRequest, ApprovalResult, ApprovalRule } from './approval.js';
import type { ToolArtifact } from './artifact.js';
import type { BrowserPort, PageContext } from './browser.js';
import type { ChoiceRequest, ChoiceResult } from './choice.js';
import type { SubagentSpec, SubagentResult } from './subagent.js';
import type { TraceEvent } from './trace.js';

/**
 * Risk class for a tool. Loop parallelization and host policy key off this.
 */
export type ToolRisk = 'read' | 'write' | 'exec' | 'network' | 'external';

/**
 * Loop scheduling class. skill/read/subagent batches run in parallel;
 * network/exec/mutate run one at a time. A tool without a stage (e.g. a
 * future MCP tool) is scheduled as `mutate`, the strictest class.
 */
export type ToolStage = 'skill' | 'read' | 'network' | 'subagent' | 'exec' | 'mutate';

/** Where the run originated — chat today; cron/channels later. */
export type ToolOrigin = 'chat' | 'cron' | 'channel' | 'eval';


/**
 * Injected into every tool `execute(args, ctx)`.
 * Core never opens disk/network from this type — host fills the hooks.
 */
export type ToolContext = {
  runId: string;
  threadId: string;
  origin: ToolOrigin;
  /** Bound project/workspace root for file tools; unset for unbound chat. */
  workspaceRoot?: string;
  /** Aborted when the run is cancelled. Tools should honor it for I/O. */
  signal: AbortSignal;
  /** JIT read of a large blob by content hash (host-injected). */
  readBlob?: (
    sha256: string,
    offset?: number,
    length?: number,
  ) => Promise<string>;
  /** Persist full text; returns sha256. Host optional — loop keeps an in-run cache. */
  putBlob?: (text: string) => Promise<string>;
  /**
   * Pause for a mid-turn direction (checkboxes + optional text).
   * Resolves on Continue; rejects with ChoiceSkipped on Skip, or cancel.
   */
  offerChoice?: (request: ChoiceRequest) => Promise<ChoiceResult>;
  /**
   * Harness-owned spawn approval (the decision table's ask tier). Separate
   * from offerChoice: the model can call offer_choice, so permission must
   * not ride that surface. Undefined where nobody can answer (isolated CLI
   * run) — the spawn is refused, fail closed.
   */
  requestApproval?: (request: ApprovalRequest) => Promise<ApprovalResult>;
  /**
   * Live allow rules for this workspace. Read at each evaluation, not
   * snapshotted: a session allow granted at the prompt must govern the next
   * spawn in the same run. The host is the one writer; core only matches.
   */
  approvalRules?: () => readonly ApprovalRule[];
  /**
   * Record http(s) URLs this run may web_fetch (user-pasted or search hits).
   * Page body links are not trusted.
   */
  noteTrustedWebUrls?: (urls: string[]) => void;
  /** Register a fetched page in the run source index (url → sha, body cache). */
  noteWebSource?: (source: {
    sha256: string;
    url: string;
    title: string;
    content: string;
  }) => void;
  /** Resolve a previously fetched page by sha (run cache, then host readBlob). */
  getWebSource?: (sha256: string) => Promise<
    | { sha256: string; url: string; title: string; content: string }
    | undefined
  >;
  /** Resolve sha for a URL already fetched this run. */
  getWebSourceByUrl?: (url: string) => string | undefined;
  /** The user pasted this URL or web_search returned it on this run. */
  trustsWebUrl?: (url: string) => boolean;
  /** This run stored a page under this (lower-case) sha256. */
  trustsWebSha?: (sha256: string) => boolean;
  /**
   * Loop trace sink. Tools that run a core gate (e.g. memory) emit a
   * TraceEvent here so eval/offline replay sees the gate verdict without
   * reading the tool result string. Undefined when the host passes no trace.
   */
  trace?: (event: TraceEvent) => void;
  /**
   * Spawn a sub-agent. The loop binds this to the parent run (signal, budget,
   * capabilities, depth). Undefined where delegation is off (Home, children).
   */
  spawnSubagent?: (spec: SubagentSpec) => Promise<SubagentResult>;
  /**
   * Talk to the user's already-open browser. The host injects this on the
   * parent run when the composer Browser flag is on. Undefined for children,
   * Home/Workspace runs with the flag off, and the isolated CLI run.
   */
  browser?: BrowserPort;
  /** Set with `browser`: what the model is shown of the page, and the sites refused in this run. */
  page?: PageContext;
  /**
   * The model has read a web page of the user's browser in this thread. What
   * it writes to memory can come from that page, so the user confirms it first.
   */
  readBrowserPage?: () => boolean;
  /**
   * Show an image to the model with this call's result (a screenshot). The
   * loop places it after the result and keeps a few in the prompt. Undefined
   * for a model that cannot see images: the tool then says where the image is saved.
   */
  showImage?: (dataUrl: string) => void;
  /**
   * Store an image for the user, as a file of the thread, and get its
   * reference. The reference rides this call's result to the chat. Undefined
   * where no thread stores files (the isolated CLI run).
   */
  saveImage?: (dataUrl: string) => Promise<ToolArtifact | null>;
  /**
   * End the run after this tool batch with `content` as the final answer.
   * Used by a sub-agent's `report` tool so the child does not pay for one
   * more model call just to say "done".
   */
  requestStop?: (content: string) => void;
};
