/**
 * Browser attach: the host talks to the user's already-open Chrome or Edge.
 * Core never sees MCP, CDP, or a process — only the port and what it returns.
 */

/** Every browser tool the harness ships. Host and core share this allowlist. */
export const BROWSER_TOOL_NAMES = [
  'browser_snapshot',
  'browser_find',
  'browser_navigate',
  'browser_navigate_back',
  'browser_click',
  'browser_type',
  'browser_press_key',
  'browser_select_option',
  'browser_handle_dialog',
  'browser_wait_for',
  'browser_tabs',
  'browser_console_messages',
  'browser_take_screenshot',
  'browser_network_requests',
  'browser_network_request',
  'browser_resize',
  'browser_hover',
  'browser_drag',
  'browser_drop',
  'browser_highlight',
  'browser_hide_highlight',
] as const;

export type BrowserToolName = (typeof BROWSER_TOOL_NAMES)[number];

/**
 * Tools that act on a page. Ask and Plan strip these the same way they strip
 * edit_file and run_terminal; opening and reading pages stays.
 */
export const BROWSER_ACT_TOOLS = [
  'browser_click',
  'browser_type',
  'browser_press_key',
  'browser_select_option',
  'browser_handle_dialog',
  'browser_resize',
  'browser_hover',
  'browser_drag',
  'browser_drop',
] as const satisfies readonly BrowserToolName[];

const BROWSER_TOOL_NAME_SET: ReadonlySet<string> = new Set(BROWSER_TOOL_NAMES);

export function isBrowserToolName(name: string): name is BrowserToolName {
  return BROWSER_TOOL_NAME_SET.has(name);
}

/** What a ref of the snapshot is, read from the page. */
export type BrowserElement = { role: string; name: string };

/** The page as the agent may see it: typed secrets are already hidden. */
export type BrowserView = {
  /** Same id = same page content. Refs are not part of it. */
  id: string;
  url: string;
  title: string;
  /** The accessibility snapshot, whole. Empty for a blank tab. */
  snapshot: string;
  elements: ReadonlyMap<string, BrowserElement>;
  /** Ref of the focused element. */
  focused: string | null;
};

/** An open confirm or prompt box. Nothing else works until it is answered. */
export type BrowserDialog = {
  kind: 'confirm' | 'prompt';
  /** Text from the site. */
  message: string;
  url: string;
};

export type BrowserFailure =
  | 'not_set_up'
  | 'not_connected'
  | 'stopped'
  | 'timeout'
  | 'own_page'
  | 'failed';

export type BrowserResult = {
  /** Null when the call did what was asked. */
  failure: BrowserFailure | null;
  /** The helper's own text: a search result, a tab list, the console, or the error. */
  text: string;
  /** A screenshot the helper returned, as a data URL. Only browser_take_screenshot sets it. */
  image: string | null;
  /** The page after the call. Null: there is none, or a dialog covers it. */
  view: BrowserView | null;
  dialog: BrowserDialog | null;
  /** The tab list, when more than one tab is open. */
  tabs: string | null;
  /** What else happened, in the harness's own words only. */
  notes: string[];
  /** What else happened, with text from the site: an alert, a downloaded file's name. */
  events: string[];
};

/** Host-injected handle to one thread's browser. Unset = this run has no browser. */
export type BrowserPort = {
  call(
    tool: BrowserToolName,
    args: Record<string, unknown>,
    signal: AbortSignal,
  ): Promise<BrowserResult>;
  /** The page now, without acting on it. */
  look(signal: AbortSignal): Promise<BrowserResult>;
  /** The field takes a password, a card number or a one-time code. True when the page cannot be asked. */
  isSecretField(ref: string, signal: AbortSignal): Promise<boolean>;
  /** The user let the agent act on this site in this chat. */
  siteAllowed(origin: string): boolean;
  allowSite(origin: string): void;
  /** The harness's own chat page: it answers approvals, so the agent never opens or uses it. */
  isOwnPage(url: string): boolean;
};

/**
 * What the loop tells a page tool about this run. The loop decides what the
 * model is shown, because only it knows what is still in the prompt.
 */
export type PageContext = {
  /**
   * `full`: put the view in the result. `unchanged`: the model still has this
   * view above. `none`: leave it out.
   */
  place(call: {
    /** When this tool's result carries the page: always, as the turn's last page call, or only on failure. */
    shows: 'always' | 'last' | 'never';
    failed: boolean;
    view: BrowserView | null;
  }): 'full' | 'unchanged' | 'none';
  /** The user said no to this site in this run. */
  refused(origin: string): boolean;
  refuse(origin: string): void;
};
